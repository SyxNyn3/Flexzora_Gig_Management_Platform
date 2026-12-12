import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";
import {
  applyOfferRules,
  ingestOfferCandidate,
} from "../_shared/offerIngest.ts";

/**
 * email-ingest — inbound forwarding path for gig offers.
 *
 * Why this exists: gmail.readonly is a RESTRICTED Google scope —
 * unverified apps can't request it, so neither native gmail-sync nor
 * any "sign in with Google and grant access" flow can read Gmail
 * until Google's restricted-scope verification completes. This
 * function is the no-OAuth alternative: the worker forwards
 * offer-looking mail to their private ingest address
 * (crew-<token>@inbound.flexzora.pro) via a normal Gmail filter.
 * Only matching mail ever leaves their inbox — no scope grant, no
 * Apps Script, ~3 minutes of Gmail settings.
 *
 * Flow: Resend inbound (MX on inbound.flexzora.pro — a subdomain on
 * purpose, so the root domain's MX stays free for real mail hosting)
 * → email.received
 * webhook → we verify the svix signature → pull the parsed body via
 * Resend's receiving API (webhooks carry metadata only) → extract the
 * worker token from the recipient address → same OFFER_RE → LLM parse
 * → dedup → auto-rules pipeline as every other ingest path.
 *
 * Auth model: the per-worker gmail_ingest_token uuid embedded in the
 * recipient address IS the credential — unguessable, revocable, and it
 * only authorizes writing gig_offers rows for that one worker.
 */

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const resendKey = Deno.env.get("RESEND_API_KEY") || "";
// Resend inbound webhook signing secret (whsec_...). Standard Webhooks
// spec — same verification send-email uses for Supabase's hook.
const HOOK_SECRET = (Deno.env.get("RESEND_WEBHOOK_SECRET") || "").replace(/^v1,/, "").replace(/^whsec_/, "");
const admin = createClient(supabaseUrl, serviceKey);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

/** Pull the worker token out of the recipient address.
 *  Accepts crew-<uuid>@…, ingest+<uuid>@…, or any local part containing
 *  a bare uuid — the token is the only thing that matters. */
function tokenFromRecipient(to: unknown): string | null {
  const addrs = Array.isArray(to) ? to.join(" ") : String(to ?? "");
  const m = addrs.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return m ? m[0].toLowerCase() : null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    const payload = await req.text();

    // Verify the Resend webhook signature — without it anyone could
    // POST fabricated email.received events. Fail CLOSED: an unset
    // secret means we cannot authenticate the payload at all, so
    // refuse to process rather than ingest unauthenticated events.
    if (!HOOK_SECRET) {
      console.error("email-ingest: RESEND_WEBHOOK_SECRET is not configured — refusing to process");
      return json({ error: "webhook secret not configured" }, 500);
    }
    const wh = new Webhook(HOOK_SECRET);
    const headers = {
      "webhook-id": req.headers.get("webhook-id") ?? "",
      "webhook-timestamp": req.headers.get("webhook-timestamp") ?? "",
      "webhook-signature": req.headers.get("webhook-signature") ?? "",
    };
    try {
      wh.verify(payload, headers);
    } catch {
      return json({ error: "invalid signature" }, 401);
    }

    const event = JSON.parse(payload);
    if (event?.type !== "email.received") return json({ ok: true, skipped: "not email.received" });

    const data = event.data ?? {};
    const token = tokenFromRecipient(data.to ?? data.to_ ?? "");
    if (!token) return json({ ok: true, skipped: "no token in recipient" });

    const { data: profile } = await admin
      .from("profiles").select("id")
      .eq("gmail_ingest_token", token).maybeSingle();
    if (!profile) return json({ ok: true, skipped: "unknown token" });

    // Webhooks carry metadata only — fetch the parsed body from Resend.
    const emailId = data.email_id ?? data.id;
    let from = String(data.from ?? "");
    let subject = String(data.subject ?? "");
    let snippet = "";
    if (emailId && resendKey) {
      const r = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
        headers: { Authorization: `Bearer ${resendKey}` },
      });
      if (r.ok) {
        const mail = await r.json();
        from = mail.from ?? from;
        subject = mail.subject ?? subject;
        // Plain-text body preferred; fall back to a tag-stripped html slice.
        const text = mail.text ?? (mail.html ? String(mail.html).replace(/<[^>]+>/g, " ") : "");
        snippet = text.slice(0, 4000);
      }
    }
    if (!snippet) snippet = String(data.text ?? data.preview ?? "").slice(0, 4000);

    // Gmail forwarding-confirmation mails: Gmail makes the worker prove
    // ownership of the ingest address by clicking a link Google emails
    // to it — which lands right back here. Auto-click it server-side so
    // setup stays "paste address → done" with no Resend-dashboard hunt.
    // (Fallback if this ever breaks: the mail is still stored in
    // Resend → Receiving tab, user clicks the link manually.)
    const fullBody = `${subject}\n${snippet}`;
    if (/forwarding confirmation|confirm.*forwarding/i.test(fullBody)) {
      const link = fullBody.match(/https:\/\/[^\s"'<>]+/);
      if (link && /google\.com/i.test(link[0])) {
        try {
          await fetch(link[0], { redirect: "follow" });
        } catch { /* confirmation is best-effort */ }
      }
      return json({ ok: true, skipped: "forwarding confirmation" });
    }

    // Gmail's forwarding-confirmation mails and bounces shouldn't become
    // offers — the OFFER_RE prefilter inside ingestOfferCandidate handles
    // the real filtering; here we just need a stable external_id.
    const externalId = `fwd-${emailId ?? data.message_id ?? Date.now()}`;
    const r = await ingestOfferCandidate(admin, profile.id, {
      id: externalId,
      from: from.slice(0, 500),
      subject: subject.slice(0, 500),
      snippet,
    });

    let auto = { evaluated: 0, acted: 0 };
    if (r.inserted && r.id) {
      auto = await applyOfferRules(admin, profile.id, [r.id]);
    }
    return json({ ok: true, inserted: r.inserted, reason: (r as { reason?: string }).reason, auto });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "internal error" }, 500);
  }
});

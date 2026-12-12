import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import { sendMail } from "../_shared/mail.ts";

/**
 * send-setup-test — EO-4/EO-5 guided-onboarding mailer.
 *
 * Contract (hard requirements from the work order):
 *  - POST only, caller's Supabase JWT required; recipient is derived from
 *    the token's CONFIRMED email — the body can never name a recipient,
 *    subject, or body. This function must never become a spam relay.
 *  - kind: "test_gig" (EO-4) | "setup_steps" (EO-5, needs provider enum).
 *  - provider for setup_steps is validated against a fixed enum, never
 *    free text.
 *  - The ingest address / forwarding token NEVER appears in either
 *    template — the steps email links back to the stepper instead.
 *  - Cooldown is in-memory per instance (v1 limitation: a fresh isolate
 *    resets it; a durable limit needs a table — PROPOSE FIRST, not built).
 *  - Logs presence/type only — never the address, token, or mail body.
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
const APP_URL = Deno.env.get("APP_BASE_URL") || "https://flexzora.pro";

const COOLDOWN_MS = 60_000;
// In-memory per-isolate cooldown. Limitation (documented in PR): serverless
// isolates are ephemeral, so this throttles bursts per instance, not a
// global per-user guarantee. Send-to-self-only bounds the blast radius.
const lastSent = new Map<string, number>();

const KINDS = ["test_gig", "setup_steps"] as const;
type Kind = (typeof KINDS)[number];
const PROVIDERS = ["gmail", "icloud", "outlook", "yahoo", "other"] as const;
type Provider = (typeof PROVIDERS)[number];

const PROVIDER_LABELS: Record<Provider, string> = {
  gmail: "Gmail",
  icloud: "iCloud Mail",
  outlook: "Outlook / Microsoft 365",
  yahoo: "Yahoo Mail",
  other: "your email provider",
};

const DESKTOP_REQUIRED: Provider[] = ["gmail", "icloud"];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** Test-gig email — must read like a real offer so the parser accepts it,
 *  and must contain the filter terms ("gig") so a correct Gmail filter
 *  auto-forwards it. Marker string lets the UI label the resulting row. */
function testGigEmail(): { subject: string; html: string; text: string } {
  const subject = "TEST gig offer — Flexzora setup check [Flexzora setup test]";
  const html = `
    <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto">
      <p><strong>Northline Staging — Festival load-in crew call</strong></p>
      <p>Hi — we're holding a call for the Northline Staging load-in this Friday.
      Call 6:00 AM, doors 8:00 AM, load-out Sunday. Rate $450/day plus per-diem.
      Venue: Pier 9, Baltimore. Reply or call the stage manager to lock your spot.</p>
      <hr style="border:none;border-top:1px solid #ddd;margin:16px 0" />
      <p style="color:#666;font-size:13px">This is your Flexzora setup test — if it lands
      on your board, forwarding works. If it doesn't arrive on its own, forward it to
      your Flexzora address by hand from your inbox. You can decline or dismiss this
      offer like any other.</p>
      <p style="color:#666;font-size:13px">[Flexzora setup test]</p>
    </div>`;
  const text = `Northline Staging — Festival load-in crew call\n\nCall 6:00 AM Friday, doors 8:00 AM, load-out Sunday. Rate $450/day plus per-diem. Venue: Pier 9, Baltimore.\n\n---\nThis is your Flexzora setup test — if it lands on your board, forwarding works. If it doesn't arrive on its own, forward it to your Flexzora address by hand. You can decline or dismiss this offer like any other.\n\n[Flexzora setup test]`;
  return { subject, html, text };
}

/** Steps email (EO-5) — text step list, deep links, desktop warning where
 *  applicable, link back to the stepper. NO ingest address: it's a
 *  credential and mailboxes get forwarded/searched/compromised. */
function stepsEmail(provider: Provider): { subject: string; html: string; text: string } {
  const label = PROVIDER_LABELS[provider];
  const subject = "Your Flexzora email setup steps";
  const desktopNote = DESKTOP_REQUIRED.includes(provider)
    ? `<p><strong>Do this on a desktop.</strong> ${provider === "gmail"
        ? "Gmail forwarding can't be set up in the Gmail mobile app — use Gmail in a desktop browser."
        : "iCloud rules need icloud.com in a browser, not the iPhone Mail app."}</p>`
    : "";
  const links: Record<Provider, string> = {
    gmail: `<p><a href="https://mail.google.com/mail/u/0/#settings/fwdandpop">Gmail forwarding settings</a> · <a href="https://mail.google.com/mail/u/0/#settings/filters">Gmail filters</a></p>`,
    icloud: `<p><a href="https://www.icloud.com/mail">iCloud Mail (browser)</a> — Settings → Rules</p>`,
    outlook: `<p>Outlook on the web — Settings → Mail → Rules → Add new rule</p>`,
    yahoo: `<p>Yahoo Mail — automatic forwarding needs Yahoo Mail Plus (paid). Free? Just forward any gig email to your Flexzora address by hand.</p>`,
    other: `<p>Find forwarding or filter rules in your provider's settings.</p>`,
  };
  const stepsText = provider === "gmail"
    ? "1. Open Gmail forwarding settings (link below).\n2. Add a forwarding address and paste your Flexzora address (shown inside Flexzora — sign in to copy it).\n3. Google emails a confirmation to Flexzora — we confirm it automatically; nothing for you to click.\n4. Create a filter: paste the suggested search string, Create filter, check 'Forward it to', choose your Flexzora address.\n5. Or skip the filter: Settings → Forwarding → 'Forward a copy of incoming mail to' your address."
    : provider === "icloud"
      ? "1. On icloud.com in a browser: Settings → Rules → Add a rule — forward mail with gig/call/crew in the subject to your Flexzora address.\n2. Rules can take ~15 minutes. No verification code is sent.\n3. Or Settings → Mail Forwarding to forward everything."
      : provider === "outlook"
        ? "1. Outlook on the web: Settings → Mail → Rules → Add new rule.\n2. Condition: subject/body contains gig, call, or crew. Action: Forward to your Flexzora address.\n3. Work/school Microsoft 365 accounts may block external forwarding by admin policy."
        : provider === "yahoo"
          ? "Automatic forwarding needs Yahoo Mail Plus. On free Yahoo, forward any gig email to your Flexzora address by hand — it lands on your board."
          : "Find forwarding or filter rules in your provider's settings and forward gig-looking mail to your Flexzora address (shown inside Flexzora).";
  const html = `
    <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto">
      <p>Here are your ${label} setup steps for Flexzora email forwarding:</p>
      ${desktopNote}
      <pre style="white-space:pre-wrap;font-family:inherit;background:#f5f5f5;padding:12px;border-radius:8px">${stepsText}</pre>
      ${links[provider]}
      <p><a href="${APP_URL}/offers/setup"><strong>Open the step-by-step setup in Flexzora</strong></a> — your private address and copy buttons are there (sign in first).</p>
      <p style="color:#666;font-size:13px">These steps restart from the beginning if you leave — nothing is saved. Already got an offer? You're set.</p>
    </div>`;
  return { subject, html, text: `${stepsText}\n\nOpen the step-by-step setup: ${APP_URL}/offers/setup` };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  try {
    // --- Auth: JWT → confirmed email only -------------------------------
    const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    if (!jwt) return json({ error: "unauthorized" }, 401);
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user?.email) return json({ error: "unauthorized" }, 401);
    if (!user.email_confirmed_at) return json({ error: "email not confirmed" }, 403);

    // --- Body: kind + provider enum ONLY — recipient is never accepted ---
    const body = await req.json().catch(() => ({}));
    const kind = body?.kind as Kind;
    if (!KINDS.includes(kind)) return json({ error: "invalid kind" }, 400);
    let provider: Provider = "other";
    if (kind === "setup_steps") {
      const p = body?.provider as Provider;
      if (!PROVIDERS.includes(p)) return json({ error: "invalid provider" }, 400);
      provider = p;
    }

    // --- Cooldown --------------------------------------------------------
    const now = Date.now();
    const last = lastSent.get(user.id) ?? 0;
    if (now - last < COOLDOWN_MS) {
      return json({ error: "slow down — try again in a minute", retry_after_s: Math.ceil((COOLDOWN_MS - (now - last)) / 1000) }, 429);
    }

    const mail = kind === "test_gig" ? testGigEmail() : stepsEmail(provider);
    const { sent } = await sendMail(
      { to: [user.email], subject: mail.subject, html: mail.html, text: mail.text },
      {
        RESEND_API_KEY: Deno.env.get("RESEND_API_KEY"),
        RESEND_FROM_EMAIL: Deno.env.get("RESEND_FROM_EMAIL"),
        AGENTMAIL_API_KEY: Deno.env.get("AGENTMAIL_API_KEY"),
        AGENTMAIL_INBOX: Deno.env.get("AGENTMAIL_INBOX"),
      },
    );
    if (!sent) {
      console.error("send-setup-test: mail provider failed", { kind });
      return json({ error: "send failed" }, 502);
    }
    lastSent.set(user.id, now);
    console.log("send-setup-test sent", { kind, provider: kind === "setup_steps" ? provider : null });
    return json({ ok: true });
  } catch (e) {
    console.error("send-setup-test error", e instanceof Error ? e.message : "unknown");
    return json({ error: "internal error" }, 500);
  }
});

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import {
  applyOfferRules,
  ingestOfferCandidate,
} from "../_shared/offerIngest.ts";

/**
 * gmail-ingest — webhook receiver for the Gmail Apps Script bridge.
 *
 * Why this exists: gmail.readonly is a RESTRICTED Google scope —
 * unverified apps can't request it, so the native google-connect
 * gmail-sync is dark until restricted-scope verification completes.
 * The bridge flips the direction: a small Apps Script inside the
 * worker's own Gmail watches for offer-looking mail and POSTs the
 * candidates here. Google treats that as the user's own automation,
 * no OAuth scope required on Flexzora's side.
 *
 * Auth: the per-worker `profiles.gmail_ingest_token` uuid is the
 * credential, accepted ONLY via the `X-Ingest-Token` header — never
 * in the request body, where it could leak into logs and proxies.
 * It is unguessable and revocable; it only authorizes writing
 * gig_offers rows for that one worker — no reads, no account access.
 *
 * Body: { messages: [{ id, from, subject, snippet, date }] }
 * Each message goes through the same OFFER_RE prefilter → LLM parse →
 * dedup upsert → auto-rules pipeline as native gmail-sync.
 */

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const admin = createClient(supabaseUrl, serviceKey);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-ingest-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

interface IngestMessage {
  id?: string;
  from?: string;
  subject?: string;
  snippet?: string;
  date?: string;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const token = req.headers.get("X-Ingest-Token") || "";
    const messages = Array.isArray(body?.messages) ? (body.messages as IngestMessage[]) : [];

    if (!token || typeof token !== "string") return json({ error: "missing token" }, 401);
    if (!messages.length) return json({ received: 0, inserted: 0 });
    if (messages.length > 50) return json({ error: "max 50 messages per call" }, 400);

    // Token → worker. maybeSingle on an unindexed uuid is fine at this
    // volume; the column is unique by construction (gen_random_uuid).
    const { data: profile } = await admin
      .from("profiles").select("id")
      .eq("gmail_ingest_token", token).maybeSingle();
    if (!profile) return json({ error: "invalid token" }, 401);

    let inserted = 0;
    const newIds: string[] = [];
    for (const m of messages) {
      const id = String(m.id ?? "").slice(0, 200);
      const from = String(m.from ?? "").slice(0, 500);
      const subject = String(m.subject ?? "").slice(0, 500);
      const snippet = String(m.snippet ?? "").slice(0, 4000);
      if (!id || !from) continue;
      const r = await ingestOfferCandidate(admin, profile.id, { id, from, subject, snippet });
      if (r.inserted && r.id) { inserted++; newIds.push(r.id); }
    }

    const auto = await applyOfferRules(admin, profile.id, newIds);
    return json({ received: messages.length, inserted, auto });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "internal error" }, 500);
  }
});

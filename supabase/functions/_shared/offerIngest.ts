import type { SupabaseClient } from "npm:@supabase/supabase-js@2.39.0";
import { mapRuleAction } from "./offerRules.ts";
import { validateExtraction } from "./offerSchema.ts";
import { offerCallWindow } from "./offerWindow.ts";
import { auditValidatedFields, convertOfferToWorkRecord, insertRuleAudit } from "./workRecords.ts";

/**
 * Shared gig-offer ingestion pipeline — used by both google-connect
 * (native Gmail API sync for verified-scope connections) and
 * gmail-ingest (Apps Script bridge webhook). One code path means
 * parsing, dedup and auto-rules behave identically regardless of how
 * the email arrived.
 */

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
// Reuses the llm-proxy secrets — same Gemini OpenAI-compatible endpoint.
const LLM_BASE = Deno.env.get("LLM_BASE_URL") || "";
const LLM_KEY = Deno.env.get("LLM_API_KEY") || "";
const LLM_MODEL = Deno.env.get("LLM_MODEL") || "";

const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const CAL_API = "https://www.googleapis.com/calendar/v3";

export interface GoogleConn {
  user_id: string;
  google_email: string | null;
  access_token: string;
  refresh_token: string | null;
  token_expiry: string | null;
  calendar_id: string;
  scopes?: string;
}

// Cheap prefilter before spending LLM tokens. Production crew offers
// almost always contain one of these in subject/snippet/sender.
export const OFFER_RE = /\b(gig|call\s?time|call ?sheet|load[- ]?in|strike|crew|shift|festival|concert|stage|backstage|tech(?:nician)?|rigging|a2|audio|lighting|video|forklift|security|talent|booked|rate ?sheet|on hold|wrangler|electrician|carpenter|production assistant|best boy|advance|badge|catering|hospitality|runner|driver)\b/i;

/** Returns a valid Google access token, refreshing via refresh_token when expired. */
export async function validGoogleToken(
  admin: SupabaseClient,
  conn: GoogleConn,
  clientId: string,
  clientSecret: string,
): Promise<string | null> {
  const expiry = conn.token_expiry ? new Date(conn.token_expiry).getTime() : 0;
  if (expiry > Date.now() + 60_000) return conn.access_token;
  if (!conn.refresh_token) return null;
  const res = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: conn.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  const tok = await res.json();
  if (!res.ok || !tok.access_token) return null;
  await admin.from("google_connections").update({
    access_token: tok.access_token,
    token_expiry: new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("user_id", conn.user_id);
  return tok.access_token;
}

/** Push one calendar_events row to Google Calendar (insert or patch). */
export async function pushGoogleEvent(
  admin: SupabaseClient,
  conn: GoogleConn,
  eventId: string,
  clientId: string,
  clientSecret: string,
) {
  const token = await validGoogleToken(admin, conn, clientId, clientSecret);
  if (!token) return { ok: false, reason: "token" };

  const { data: ev } = await admin
    .from("calendar_events").select("*").eq("id", eventId).maybeSingle();
  if (!ev) return { ok: false, reason: "missing" };

  // Echo guard: events imported FROM Google (metadata.source='google')
  // must never be pushed back — that would duplicate them remotely and
  // the pull/push pair would fight forever.
  if ((ev.metadata as Record<string, unknown> | null)?.source === "google") {
    return { ok: false, reason: "echo" };
  }

  const { data: link } = await admin
    .from("google_event_links").select("google_event_id")
    .eq("user_id", conn.user_id).eq("flexzora_event_id", eventId).maybeSingle();

  const meta = (ev.metadata ?? {}) as Record<string, unknown>;
  // Google requires an end time — synthesize start+1h when the event has
  // none (open-ended calls) instead of sending end: undefined, which
  // Google rejects or treats inconsistently.
  const endIso = ev.end_time
    ? ev.end_time
    : new Date(new Date(ev.start_time).getTime() + 3600_000).toISOString();
  const body = {
    summary: ev.title,
    description: ev.description ?? undefined,
    start: ev.all_day
      ? { date: ev.start_time.slice(0, 10) }
      : { dateTime: ev.start_time, timeZone: "UTC" },
    end: ev.all_day
      ? { date: new Date(new Date(endIso).getTime() + 86400000).toISOString().slice(0, 10) }
      : { dateTime: endIso, timeZone: "UTC" },
    extendedProperties: { private: { flexzora_event_id: ev.id, event_type: ev.event_type, gig_id: String(meta.gig_id ?? "") } },
  };

  const base = `${CAL_API}/calendars/${encodeURIComponent(conn.calendar_id)}/events`;
  const res = link?.google_event_id
    ? await fetch(`${base}/${encodeURIComponent(link.google_event_id)}`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    : await fetch(base, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

  if (res.status === 404 && link?.google_event_id) {
    // Remote event was deleted in Google — recreate and re-link.
    const retry = await fetch(base, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!retry.ok) return { ok: false, reason: `google ${retry.status}` };
    const gj = await retry.json();
    await admin.from("google_event_links").upsert({
      user_id: conn.user_id, flexzora_event_id: ev.id,
      google_event_id: gj.id, google_calendar_id: conn.calendar_id,
    }, { onConflict: "user_id,flexzora_event_id" });
    return { ok: true };
  }
  if (!res.ok) return { ok: false, reason: `google ${res.status}` };

  const gj = await res.json();
  await admin.from("google_event_links").upsert({
    user_id: conn.user_id, flexzora_event_id: ev.id,
    google_event_id: gj.id, google_calendar_id: conn.calendar_id,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,flexzora_event_id" });
  return { ok: true };
}

export async function deleteGoogleEvent(
  admin: SupabaseClient,
  conn: GoogleConn,
  eventId: string,
  clientId: string,
  clientSecret: string,
  knownGoogleEventId?: string,
) {
  const token = await validGoogleToken(admin, conn, clientId, clientSecret);
  if (!token) return;
  // The BEFORE DELETE trigger captures google_event_id in the webhook
  // payload because the FK cascade removes the link row before an
  // AFTER-triggered call could read it. When provided, skip the lookup.
  let googleEventId = knownGoogleEventId;
  if (!googleEventId) {
    const { data: link } = await admin
      .from("google_event_links").select("google_event_id")
      .eq("user_id", conn.user_id).eq("flexzora_event_id", eventId).maybeSingle();
    googleEventId = link?.google_event_id;
  }
  if (!googleEventId) return;
  await fetch(
    `${CAL_API}/calendars/${encodeURIComponent(conn.calendar_id)}/events/${encodeURIComponent(googleEventId)}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
  );
  await admin.from("google_event_links").delete()
    .eq("user_id", conn.user_id).eq("flexzora_event_id", eventId);
}

/** Extract structured offer fields from an email via the configured LLM.
 *  Falls back to empty object on any failure — a raw offer is still useful. */
export async function parseOfferWithLLM(subject: string, snippet: string, from: string) {
  if (!LLM_BASE || !LLM_KEY || !LLM_MODEL) return { parse_failed: true };
  try {
    const res = await fetch(`${LLM_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${LLM_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: LLM_MODEL,
        temperature: 0,
        max_tokens: 400,
        messages: [
          {
            role: "system",
            // Ground relative dates: without today's date the model can't
            // resolve "Friday" or "next week" into absolute ISO.
            content: `Today is ${new Date().toISOString().slice(0, 10)}. You extract gig/shift offer details from production crew emails. Reply with ONLY a JSON object, no prose: {"is_offer":bool,"role":string|null,"company":string|null,"call_date":"ISO8601"|null,"end_date":"ISO8601"|null,"location":string|null,"rate":number|null,"notes":string|null}. Dates must be absolute ISO; if only relative dates appear, resolve them against today. is_offer=false for marketing/newsletters/receipts.`,
          },
          { role: "user", content: `From: ${from}\nSubject: ${subject}\n\n${snippet}` },
        ],
      }),
    });
    if (!res.ok) return { parse_failed: true };
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { parse_failed: true };
    try {
      // Model output is untrusted — validate every field before it can
      // reach gig_offers.parsed or applyOfferRules (WO-2). Bad fields
      // null themselves into parse_issues; a non-boolean is_offer fails
      // the whole parse.
      return validateExtraction(JSON.parse(jsonMatch[0]));
    } catch {
      return { parse_failed: true };
    }
  } catch {
    return { parse_failed: true };
  }
}

// offerCallWindow lives in offerWindow.ts (shared with workRecords.ts
// without a circular import) — re-exported for existing callers.
export { offerCallWindow } from "./offerWindow.ts";

/** Write (or idempotently update) the calendar_events row for an accepted
 *  offer. One row per offer — keyed on metadata->>offer_id — so re-accept,
 *  double-fire and retries converge instead of duplicating. Always stores
 *  a concrete end_time (start+8h estimated when the offer had none), so
 *  conflict queries and the board never see end-less rows (WO-6). */
export async function upsertOfferCalendarEvent(
  admin: SupabaseClient,
  profileId: string,
  offer: { id: string; subject?: string | null; sender?: string | null; gig_id?: string | null },
  parsed: Record<string, unknown>,
  opts: { description?: string; metadata?: Record<string, unknown> } = {},
): Promise<{ ok: boolean; eventId?: string }> {
  const win = offerCallWindow(parsed);
  if (!win) return { ok: false };

  const title = `🎪 ${parsed.role ?? "Gig"} — ${parsed.company ?? offer.sender ?? "offer"}`;
  const description = opts.description ?? "";
  const baseMeta: Record<string, unknown> = {
    source: "offer", offer_id: offer.id, ...(opts.metadata ?? {}),
  };

  const { data: existing } = await admin
    .from("calendar_events").select("id, metadata")
    .eq("user_id", profileId).eq("metadata->>offer_id", offer.id)
    .maybeSingle();

  if (existing) {
    // Re-accept: refresh the row in place. Merge metadata so flags like
    // auto_rule/conflict_override survive, and keep end_estimated honest.
    const merged = {
      ...((existing.metadata as Record<string, unknown> | null) ?? {}),
      ...baseMeta,
    };
    if (win.endEstimated) merged.end_estimated = true;
    else delete merged.end_estimated;
    const { error } = await admin.from("calendar_events").update({
      title, description,
      start_time: win.start.toISOString(),
      end_time: win.end.toISOString(),
      metadata: merged,
    }).eq("id", existing.id);
    if (error) {
      console.error(`offer calendar update failed for offer ${offer.id}:`, error.message);
      return { ok: false };
    }
    return { ok: true, eventId: existing.id };
  }

  const { error } = await admin.from("calendar_events").insert({
    user_id: profileId,
    title,
    description,
    event_type: "gig",
    start_time: win.start.toISOString(),
    end_time: win.end.toISOString(),
    all_day: false,
    color: "#10B981",
    metadata: { ...baseMeta, ...(win.endEstimated ? { end_estimated: true } : {}) },
  });
  if (error) {
    console.error(`offer calendar insert failed for offer ${offer.id}:`, error.message);
    return { ok: false };
  }
  return { ok: true };
}

/** Conflict truth-set for a proposed offer window (WO-7): calendar
 *  overlaps on the worker's own events (self re-accept excluded via
 *  metadata->>offer_id) plus assignment/availability hard conflicts via
 *  the shared worker_travel_conflicts RPC. Returns display-ready rows —
 *  callers decide block vs override. Adjacency is not a conflict
 *  (strict inequalities, same as the auto-accept gate). */
export async function findOfferConflicts(
  admin: SupabaseClient,
  profileId: string,
  offerId: string,
  win: { start: Date; end: Date },
): Promise<{ id: string; title: string | null; start_time: string | null; end_time: string | null }[]> {
  const conflicts: { id: string; title: string | null; start_time: string | null; end_time: string | null }[] = [];

  const { data: evs } = await admin
    .from("calendar_events").select("id, title, start_time, end_time, metadata")
    .eq("user_id", profileId)
    .lt("start_time", win.end.toISOString())
    .or(`end_time.gt.${win.start.toISOString()},end_time.is.null`);
  for (const ev of evs ?? []) {
    // Re-accepting an offer must not conflict with its own event.
    if (((ev.metadata as Record<string, unknown> | null)?.offer_id) === offerId) continue;
    conflicts.push({
      id: ev.id,
      title: (ev.title as string | null) ?? null,
      start_time: (ev.start_time as string | null) ?? null,
      end_time: (ev.end_time as string | null) ?? null,
    });
  }

  // Marketplace-side truth: confirmed assignments + declared unavailable
  // blocks. Service-role call → the RPC's related-company guard emits
  // rows unfiltered. A failed RPC is logged and treated as no-conflict —
  // calendar overlaps are still enforced; blocking every accept on a
  // transient RPC error would be worse.
  const { data: tc, error: rpcErr } = await admin.rpc("worker_travel_conflicts", {
    p_worker_ids: [profileId],
    p_start: win.start.toISOString(),
    p_end: win.end.toISOString(),
    p_venue_lat: null,
    p_venue_lng: null,
  });
  if (rpcErr) {
    console.error(`worker_travel_conflicts failed for ${profileId}:`, rpcErr.message);
  } else if ((tc ?? []).some((r: { worker_id?: string; hard_conflict?: boolean }) =>
      r.worker_id === profileId && r.hard_conflict)) {
    conflicts.push({
      id: "assignment-or-availability",
      title: "Confirmed shift or declared unavailable time",
      start_time: win.start.toISOString(),
      end_time: win.end.toISOString(),
    });
  }

  return conflicts;
}

/** Evaluate a worker's enabled offer_rules against freshly ingested offers.
 *  Matching rules auto-accept / decline / counter; require_no_conflict rules
 *  flag overlapping calls as 'conflict' for manual review instead. */
export async function applyOfferRules(
  admin: SupabaseClient,
  profileId: string,
  offerIds: string[],
) {
  if (!offerIds.length) return { evaluated: 0, acted: 0 };
  const { data: rules } = await admin
    .from("offer_rules").select("*").eq("worker_id", profileId).eq("enabled", true);
  if (!rules?.length) return { evaluated: offerIds.length, acted: 0 };

  const { data: offers } = await admin
    .from("gig_offers").select("*").in("id", offerIds).eq("status", "new");
  let acted = 0;

  for (const offer of offers ?? []) {
    // WO-3 sender-scoped matching: match_sender tests ONLY the stored
    // From value — a company name typed in the email body must never
    // satisfy that company's sender rule (impersonation path). Keywords
    // test subject+body only, never the sender. Both set → both required.
    const sender = String(offer.sender ?? "").toLowerCase();
    const bodyText = `${offer.subject ?? ""} ${offer.body_excerpt ?? ""}`.toLowerCase();
    const rule = (rules as Record<string, unknown>[]).find((r) => {
      const senderMatch = !r.match_sender ||
        sender.includes(String(r.match_sender).toLowerCase());
      const kw = (r.match_keywords as string[] | null) ?? [];
      const kwMatch = kw.length === 0 || kw.some((k) => bodyText.includes(k.toLowerCase()));
      return senderMatch && kwMatch;
    });
    if (!rule) continue;

    const parsed = (offer.parsed ?? {}) as Record<string, unknown>;
    // offer_rules.action is a verb; gig_offers.status is a state — map or skip.
    const status = mapRuleAction(rule.action);
    if (!status) continue;

    // WO-2: parsed dates are model output (or legacy rows) — never trust
    // them raw. offerCallWindow validates and derives the +8h fallback;
    // an unparseable date yields null (absent) everywhere below, so a
    // malformed date can no longer throw RangeError mid-batch.
    const win = offerCallWindow(parsed);

    // WO-4: an accept with no usable call date can't be conflict-checked
    // or calendared — deciding it blind is how double-books happen.
    // Park it at 'new' and tell the worker instead. Decline/counter on
    // dateless offers still apply (this gates accepts only).
    if (status === "accepted" && !win) {
      await alertWorker(
        admin, profileId,
        "Offer needs review — no call date",
        `${offer.subject ?? "A gig offer"} matched rule "${rule.name}" but has no call date — review it on your Offers board.`,
        offer.id, `offer:nodate:${offer.id}`,
      );
      // WR-3: every preset firing leaves an audit row — including parks.
      await insertRuleAudit(admin, {
        worker_id: profileId, gig_offer_id: offer.id,
        offer_rule_id: (rule.id as string) ?? null, rule_name: (rule.name as string) ?? null,
        action: "needs_review", validated_fields: auditValidatedFields(offer),
      });
      continue;
    }

    // Conflict gate (WR-3): the window must not overlap the worker's
    // calendar events OR booked work_records — a preset accept that
    // double-books an earlier conversion is exactly what the gate exists
    // to prevent. Adjacency is not a conflict (strict inequalities).
    if (rule.require_no_conflict && win) {
      const { data: overlap } = await admin
        .from("calendar_events").select("id")
        .eq("user_id", profileId)
        .lt("start_time", win.end.toISOString())
        .or(`end_time.gt.${win.start.toISOString()},end_time.is.null`)
        .limit(1);
      const { data: recOverlap } = await admin
        .from("work_records").select("id")
        .eq("worker_id", profileId).eq("status", "booked")
        .lt("starts_at", win.end.toISOString())
        .gt("ends_at", win.start.toISOString())
        .limit(1);
      if ((overlap?.length ?? 0) > 0 || (recOverlap?.length ?? 0) > 0) {
        const { error: conflictErr } = await admin.from("gig_offers").update({
          status: "conflict", updated_at: new Date().toISOString(),
        }).eq("id", offer.id);
        if (conflictErr) {
          console.error(`offer-rules conflict update failed for ${offer.id}:`, conflictErr.message);
        } else {
          await alertWorker(
            admin, profileId,
            "Offer conflicts with your calendar",
            `${offer.subject ?? "A gig offer"} overlaps an existing event — review it on your Offers board.`,
            offer.id, `offer:conflict:${offer.id}`,
          );
        }
        await insertRuleAudit(admin, {
          worker_id: profileId, gig_offer_id: offer.id,
          offer_rule_id: (rule.id as string) ?? null, rule_name: (rule.name as string) ?? null,
          action: "conflict_block", validated_fields: auditValidatedFields(offer),
        });
        continue;
      }
    }

    const patch: Record<string, unknown> = {
      status, updated_at: new Date().toISOString(),
    };
    if (status === "countered" && rule.counter_rate) {
      patch.parsed = { ...parsed, counter_rate: rule.counter_rate };
    }
    const { error: updErr } = await admin.from("gig_offers").update(patch).eq("id", offer.id);
    if (updErr) {
      // Surface failures — a silently-failed rule write is how the enum
      // mismatch went unnoticed. Log and skip the side effects below.
      console.error(`offer-rules status update failed for offer ${offer.id} (rule "${rule.name}"):`, updErr.message);
      continue;
    }

    // WR-3: an accepted offer converts to a worker-owned work_records
    // row — the booking target per the Dec 11 decision (self-mode; NOT
    // shift_assignments or legacy gigs). The calendar projection
    // trigger on work_records maintains the calendar_events row and the
    // existing Google push trigger carries it to Google — this path
    // writes NO calendar rows directly. Conversion is idempotent on
    // gig_offer_id; 'converted' = a real work record exists.
    if (status === "accepted" && win) {
      const conv = await convertOfferToWorkRecord(admin, offer, {
        decidedBy: "preset",
        rule: { id: rule.id as string, name: rule.name as string },
      });
      if (conv.converted) {
        await admin.from("gig_offers").update({
          status: "converted", updated_at: new Date().toISOString(),
        }).eq("id", offer.id);
      }
      // Audit regardless of conversion outcome — the preset DID fire;
      // work_record_id is null when conversion failed.
      await insertRuleAudit(admin, {
        worker_id: profileId, gig_offer_id: offer.id,
        offer_rule_id: (rule.id as string) ?? null, rule_name: (rule.name as string) ?? null,
        action: "accept", validated_fields: auditValidatedFields(offer),
        work_record_id: conv.recordId ?? null,
      });
    } else {
      await insertRuleAudit(admin, {
        worker_id: profileId, gig_offer_id: offer.id,
        offer_rule_id: (rule.id as string) ?? null, rule_name: (rule.name as string) ?? null,
        action: status === "declined" ? "decline" : "counter",
        validated_fields: auditValidatedFields(offer),
      });
    }
    acted++;
  }
  return { evaluated: offers?.length ?? 0, acted };
}

/** Write a crew_alerts row — the crew_alert_push trigger turns it into
 *  a push notification. dedupe_key makes repeats idempotent. */
async function alertWorker(
  admin: SupabaseClient,
  workerId: string,
  title: string,
  body: string,
  refId: string | null,
  dedupeKey: string,
) {
  const { error } = await admin.from("crew_alerts").upsert({
    worker_id: workerId,
    kind: "custom",
    title,
    body,
    ref_id: refId,
    dedupe_key: dedupeKey,
  }, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) console.error(`crew_alert insert failed (${dedupeKey}):`, error.message);
}

/** Ingest one already-filtered candidate email into gig_offers.
 *  Returns the inserted row id (null on dedup hit or non-offer). */
export async function ingestOfferCandidate(
  admin: SupabaseClient,
  profileId: string,
  c: { id: string; from: string; subject: string; snippet: string },
) {
  const haystack = `${c.from} ${c.subject} ${c.snippet}`;
  if (!OFFER_RE.test(haystack)) return { inserted: false as const, reason: "not_offer" };

  // Dedup BEFORE the LLM call — bridges re-scan overlapping windows on
  // every run, and parsing an already-stored message would burn tokens
  // for a row the upsert was always going to ignore.
  const { data: existing } = await admin
    .from("gig_offers").select("id")
    .eq("worker_id", profileId).eq("source", "gmail").eq("external_id", c.id)
    .maybeSingle();
  if (existing) return { inserted: false as const, reason: "dup" };

  const parsed = await parseOfferWithLLM(c.subject, c.snippet, c.from);
  // Surface per-field validation failures with the message context —
  // never log email bodies.
  const issues = (parsed as { parse_issues?: string[] }).parse_issues;
  if (issues?.length) {
    console.error(`offer parse issues for ${c.id}:`, issues.join(", "));
  }
  // The LLM is the precision gate after the regex recall filter: an
  // explicit is_offer=false means marketing/noise — don't store it.
  // parse_failed rows still land so the worker can see the raw offer.
  if (parsed.is_offer === false && !parsed.parse_failed) {
    return { inserted: false as const, reason: "llm_not_offer" };
  }
  const { data: ins, error } = await admin.from("gig_offers").upsert({
    worker_id: profileId,
    source: "gmail",
    external_id: c.id,
    sender: c.from,
    subject: c.subject,
    body_excerpt: c.snippet.slice(0, 2000),
    parsed,
  }, { onConflict: "worker_id,source,external_id", ignoreDuplicates: true }).select("id");
  if (error) return { inserted: false as const, reason: error.message };
  const newId = ins?.[0]?.id ?? null;
  if (newId) {
    // Board completion: tell the worker a new offer landed. dedupe_key
    // keeps re-scans of the same message from re-notifying.
    const who = parsed.company ?? c.from;
    await alertWorker(
      admin, profileId,
      "New gig offer",
      `${who}: ${c.subject}`.slice(0, 300),
      newId, `offer:new:${newId}`,
    );
  }
  return { inserted: !!ins?.length, id: newId };
}

export { GMAIL_API };

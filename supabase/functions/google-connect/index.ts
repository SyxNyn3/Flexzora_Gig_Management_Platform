import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import {
  GMAIL_API,
  OFFER_RE,
  applyOfferRules,
  deleteGoogleEvent,
  ingestOfferCandidate,
  findOfferConflicts,
  offerCallWindow,
  pushGoogleEvent,
  validGoogleToken,
} from "../_shared/offerIngest.ts";
import { convertOfferToWorkRecord } from "../_shared/workRecords.ts";

/**
 * Native Google OAuth for Flexzora — replaces One Connect for Google apps.
 *
 * Actions (POST {action} or GET ?action=…):
 *  - start        (JWT)  → Google authorize URL; stores a single-use state row
 *  - callback     (GET, no JWT — state row is the credential) → exchanges the
 *                         code, stores tokens server-side, redirects back
 *  - status       (JWT)  → {connected, google_email}
 *  - disconnect   (JWT)  → revokes the grant, deletes tokens + event links
 *  - sync         (JWT)  → pushes all future calendar_events to Google Cal
 *  - pull         (JWT)  → imports Google events into calendar_events
 *  - sync-event   (X-Push-Secret) → DB trigger ping: upsert/delete one event
 *
 * Tokens live only in google_connections (RLS: service-role only). The
 * browser never sees them. Google OAuth clients are server-side secrets:
 * GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.
 */

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
const clientId = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const pushSecret = Deno.env.get("PUSH_INTERNAL_SECRET") || "";
const appUrl = Deno.env.get("APP_URL") || "https://flexzora.pro";

const admin = createClient(supabaseUrl, serviceKey);

// One Google consent grants every Google app Flexzora uses natively.
// Scope policy: only non-sensitive + calendar.events are requested.
// gmail.readonly / drive.readonly are RESTRICTED scopes — Google blocks
// unverified production apps from requesting them at all, which both
// breaks connect and fails brand verification's ToS compliance check.
// They stay out until restricted-scope verification is worth the cost;
// gmail-sync already guards on the granted scope string and returns
// "reconnect" if the scope is absent.
//   calendar.events  → push/pull shifts, reminders, notes
// openid/email/profile identify which Google account connected.
const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/calendar.events",
].join(" ");

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const CAL_API = "https://www.googleapis.com/calendar/v3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-push-secret",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const redirect = (params: Record<string, string>) => {
  const url = new URL("/integrations", appUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
};

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/** Resolve the caller's Supabase auth user → Flexzora profile id. */
async function callerProfile(req: Request) {
  const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
  const userClient = createClient(supabaseUrl, anonKey);
  const { data: { user }, error } = await userClient.auth.getUser(jwt);
  if (error || !user) return null;
  const { data: profile } = await admin
    .from("profiles").select("id").eq("user_id", user.id).single();
  return profile?.id ?? null;
}

interface GoogleConn {
  user_id: string;
  google_email: string | null;
  access_token: string;
  refresh_token: string | null;
  token_expiry: string | null;
  calendar_id: string;
  last_sync_at?: string | null;
  last_sync_error?: string | null;
}

async function loadConnection(profileId: string): Promise<GoogleConn | null> {
  const { data } = await admin
    .from("google_connections").select("*").eq("user_id", profileId).maybeSingle();
  return data as GoogleConn | null;
}

// Thin wrappers over _shared/offerIngest — same implementations now
// serve the gmail-ingest Apps Script bridge webhook.
const validToken = (conn: GoogleConn) => validGoogleToken(admin, conn, clientId, clientSecret);
const pushEvent = (conn: GoogleConn, eventId: string) =>
  pushGoogleEvent(admin, conn, eventId, clientId, clientSecret);
const deleteRemoteEvent = (conn: GoogleConn, eventId: string, googleEventId?: string) =>
  deleteGoogleEvent(admin, conn, eventId, clientId, clientSecret, googleEventId);

/** Push every future calendar_events row for a user (initial + manual sync).
 *  Returns per-event failure reasons so callers can surface partial
 *  failures instead of a blanket success. */
async function syncAll(profileId: string) {
  const conn = await loadConnection(profileId);
  if (!conn) return { synced: 0, failed: [] as { id: string; reason: string }[], skipped: true };
  const { data: events } = await admin
    .from("calendar_events").select("id")
    .eq("user_id", profileId).gte("start_time", new Date().toISOString())
    .order("start_time").limit(500);
  let synced = 0;
  const failed: { id: string; reason: string }[] = [];
  for (const e of events ?? []) {
    const r = await pushEvent(conn, e.id);
    if (r.ok) synced++;
    else {
      failed.push({ id: e.id, reason: r.reason ?? "unknown" });
      console.error(`google sync failed for event ${e.id}:`, r.reason);
    }
  }
  return { synced, failed, skipped: false };
}

/** Pull Google Calendar events into calendar_events AND mirror them into
 *  `availability` busy blocks (tagged to a synthetic calendar_imports row)
 *  so the matcher counts Google busy time as hard conflicts — same
 *  mechanism iCal feed imports use. Returns {error} instead of throwing
 *  so cron callers can record the reason. */
async function pullEvents(profileId: string) {
  const conn = await loadConnection(profileId);
  if (!conn) return { error: "Not connected" as const };
  const token = await validToken(conn);
  if (!token) return { error: "Google token expired — reconnect" as const };

  const timeMin = new Date().toISOString();
  const timeMax = new Date(Date.now() + 90 * 86400000).toISOString();
  const listRes = await fetch(
    `${CAL_API}/calendars/${encodeURIComponent(conn.calendar_id)}/events?timeMin=${timeMin}&timeMax=${timeMax}&singleEvents=true&maxResults=250`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!listRes.ok) return { error: `Google ${listRes.status}` as const, status: 502 };
  const list = await listRes.json();

  // Existing imports keyed by google event id → update path.
  const { data: existing } = await admin
    .from("calendar_events").select("id, metadata")
    .eq("user_id", profileId)
    .filter("metadata->>source", "eq", "google");
  const byGoogleId = new Map<string, string>();
  for (const row of existing ?? []) {
    const gid = (row.metadata as Record<string, unknown>)?.google_event_id;
    if (typeof gid === "string") byGoogleId.set(gid, row.id);
  }

  let imported = 0, updated = 0, skipped = 0;
  const busy: { start: string; end: string; summary: string }[] = [];
  for (const ge of list.items ?? []) {
    if (ge.extendedProperties?.private?.flexzora_event_id) { skipped++; continue; }
    if (ge.status === "cancelled") { skipped++; continue; }

    const start = ge.start?.dateTime ?? (ge.start?.date ? `${ge.start.date}T00:00:00Z` : null);
    if (!start) { skipped++; continue; }
    const end = ge.end?.dateTime ?? (ge.end?.date ? `${ge.end.date}T00:00:00Z` : null);
    const allDay = !!ge.start?.date && !ge.start?.dateTime;
    // transparency=transparent means "free" in Google — don't block.
    if (end && end > start && ge.transparency !== "transparent") {
      busy.push({ start, end, summary: (ge.summary || "Busy (Google)").slice(0, 200) });
    }
    const title = ge.summary || "(no title)";
    const description = ge.description ?? "";
    const row = {
      user_id: profileId,
      title: `📅 ${title}`,
      description,
      event_type: "note" as const,
      start_time: start,
      end_time: end,
      all_day: allDay,
      color: "#8B5CF6",
      metadata: {
        source: "google",
        google_event_id: ge.id,
        html_link: ge.htmlLink ?? null,
      },
    };

    const existingId = byGoogleId.get(ge.id);
    if (existingId) {
      const { error } = await admin.from("calendar_events")
        .update({ title: row.title, description: row.description, start_time: row.start_time, end_time: row.end_time, all_day: row.all_day })
        .eq("id", existingId);
      if (!error) updated++;
    } else {
      const { error } = await admin.from("calendar_events").insert(row);
      if (!error) imported++;
    }
  }

  // ── Google busy → availability ──
  // Mirror the pulled events into `availability` blocks tagged to a
  // synthetic calendar_imports row (feed_url google://<calendar_id>),
  // so worker_conflicts / worker_travel_conflicts treat them as hard
  // conflicts — identical mechanism to iCal feed imports. The whole set
  // is replaced each pull so deleted Google events unblock.
  const feed = `google://${conn.calendar_id}`;
  let { data: gimp } = await admin.from("calendar_imports")
    .select("id").eq("worker_id", profileId).eq("feed_url", feed).maybeSingle();
  if (!gimp) {
    const { data: created } = await admin.from("calendar_imports")
      .insert({ worker_id: profileId, name: "Google Calendar", feed_url: feed })
      .select("id").single();
    gimp = created;
  }
  if (gimp) {
    await admin.from("availability").delete().eq("import_id", gimp.id);
    const rows = busy.map((b) => ({
      worker_id: profileId,
      start_time: b.start,
      end_time: b.end,
      is_available: false,
      notes: b.summary,
      import_id: gimp.id,
    }));
    for (let i = 0; i < rows.length; i += 100) {
      const { error: avErr } = await admin.from("availability").insert(rows.slice(i, i + 100));
      if (avErr) console.error(`pull availability insert failed for ${profileId}:`, avErr.message);
    }
    await admin.from("calendar_imports")
      .update({ synced_at: new Date().toISOString(), block_count: rows.length, last_error: null })
      .eq("id", gimp.id);
  }

  return { imported, updated, skipped, busy_blocks: busy.length };
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  try {
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const action = url.searchParams.get("action") || body?.action || "start";

    // ── OAuth callback: no JWT, the single-use state row is the credential ──
    if (req.method === "GET" && action === "callback") {
      const code = url.searchParams.get("code") || "";
      const state = url.searchParams.get("state") || "";
      const fail = (r: string) => redirect({ google_connect: r });
      if (!code || !state) return fail("error");

      const { data: flow } = await admin
        .from("google_connect_flows").select("*").eq("state", state).maybeSingle();
      await admin.from("google_connect_flows").delete().eq("state", state);
      if (!flow) return fail("expired");

      const res = await fetch(GOOGLE_TOKEN, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: `${supabaseUrl}/functions/v1/google-connect?action=callback`,
          grant_type: "authorization_code",
        }),
      });
      const tok = await res.json();
      if (!res.ok || !tok.access_token) return fail("error");

      // Identify which Google account connected (best-effort).
      let googleEmail: string | null = null;
      try {
        const ui = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: { Authorization: `Bearer ${tok.access_token}` },
        }).then((r) => r.json());
        googleEmail = ui?.email ?? null;
      } catch { /* identity is cosmetic — don't fail the connect over it */ }

      await admin.from("google_connections").upsert({
        user_id: flow.user_id,
        google_email: googleEmail,
        access_token: tok.access_token,
        refresh_token: tok.refresh_token ?? null,
        token_expiry: new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString(),
        scopes: tok.scope ?? SCOPES,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });

      // Initial backfill so existing events appear in Google immediately.
      await syncAll(flow.user_id);

      const ret = typeof flow.return_to === "string" && flow.return_to.startsWith("/") && !flow.return_to.startsWith("//")
        ? flow.return_to : "/integrations";
      const dest = new URL(ret, appUrl);
      dest.searchParams.set("google_connect", "connected");
      return new Response(null, { status: 302, headers: { Location: dest.toString() } });
    }

    // ── DB trigger ping: keep the remote copy in step with calendar_events ──
    if (action === "sync-event") {
      const secret = req.headers.get("X-Push-Secret") || "";
      if (!pushSecret || secret !== pushSecret) return json({ error: "Forbidden" }, 403);
      const { user_id, event_id, op, google_event_id } = body ?? {};
      if (!user_id || !event_id) return json({ error: "bad request" }, 400);
      const conn = await loadConnection(user_id);
      if (!conn) return json({ ok: true, skipped: "no connection" });
      if (op === "delete") {
        await deleteRemoteEvent(conn, event_id, typeof google_event_id === "string" ? google_event_id : undefined);
      } else {
        await pushEvent(conn, event_id);
      }
      return json({ ok: true });
    }

    // ── Cron sweep: push upcoming events for every connected user ──
    // Called by pg_cron → google_sync_all_users() with X-Push-Secret.
    // Writes health columns back so the Integrations card can show
    // when each connection last synced and whether it failed.
    if (action === "sync-all") {
      const secret = req.headers.get("X-Push-Secret") || "";
      if (!pushSecret || secret !== pushSecret) return json({ error: "Forbidden" }, 403);
      const { data: conns } = await admin.from("google_connections").select("user_id");
      const results: { user_id: string; synced: number; failed: number; pulled?: number }[] = [];
      for (const c of conns ?? []) {
        // Pull first so busy→availability and imported events stay fresh
        // on the same cadence as the push; a pull failure is recorded in
        // last_sync_error alongside push failures.
        const p = await pullEvents(c.user_id);
        const r = await syncAll(c.user_id);
        const reasons: string[] = [];
        if ("error" in p && p.error) reasons.push(`pull: ${p.error}`);
        const failedCount = r.failed?.length ?? 0;
        if (failedCount) reasons.push(`${failedCount} push(es) failed`);
        await admin.from("google_connections").update({
          last_sync_at: new Date().toISOString(),
          last_sync_error: reasons.length ? reasons.join("; ") : null,
        }).eq("user_id", c.user_id);
        results.push({
          user_id: c.user_id, synced: r.synced, failed: failedCount,
          pulled: "error" in p ? undefined : p.imported + p.updated,
        });
      }
      return json({ users: results.length, results });
    }

    // Everything below requires a signed-in caller.
    const profileId = await callerProfile(req);
    if (!profileId) return json({ error: "Unauthorized" }, 401);

    if (action === "start") {
      if (!clientId || !clientSecret) return json({ error: "Google connect is not configured" }, 500);
      const returnTo = typeof body?.return_to === "string" && body.return_to.startsWith("/") && !body.return_to.startsWith("//")
        ? body.return_to : "/integrations";
      const state = random(24);
      const { error } = await admin.from("google_connect_flows").insert({
        state, user_id: profileId, return_to: returnTo,
      });
      if (error) return json({ error: "Could not start connect flow" }, 500);

      const auth = new URL(GOOGLE_AUTH);
      auth.searchParams.set("client_id", clientId);
      auth.searchParams.set("redirect_uri", `${supabaseUrl}/functions/v1/google-connect?action=callback`);
      auth.searchParams.set("response_type", "code");
      auth.searchParams.set("scope", SCOPES);
      auth.searchParams.set("state", state);
      auth.searchParams.set("access_type", "offline");
      auth.searchParams.set("prompt", "consent"); // forces a refresh_token every connect
      return json({ url: auth.toString() });
    }

    if (action === "status") {
      const conn = await loadConnection(profileId);
      return json({
        connected: !!conn,
        google_email: conn?.google_email ?? null,
        last_sync_at: conn?.last_sync_at ?? null,
        last_sync_error: conn?.last_sync_error ?? null,
      });
    }

    if (action === "disconnect") {
      const conn = await loadConnection(profileId);
      if (conn?.access_token) {
        await fetch(`${GOOGLE_REVOKE}?token=${encodeURIComponent(conn.access_token)}`, { method: "POST" });
      }
      await admin.from("google_event_links").delete().eq("user_id", profileId);
      await admin.from("google_connections").delete().eq("user_id", profileId);
      return json({ ok: true });
    }

    if (action === "sync") {
      return json(await syncAll(profileId));
    }

    // ── Pull: import Google Calendar events into calendar_events +
    // availability busy blocks (see pullEvents). Events Flexzora pushed
    // carry extendedProperties.private.flexzora_event_id — skipped so
    // they don't echo back as duplicates.
    if (action === "pull") {
      const r = await pullEvents(profileId);
      if ("error" in r) return json({ error: r.error }, ("status" in r ? r.status : 400) as number);
      return json(r);
    }

    // ── Offers: list the worker's ingested gig offers ──
    if (action === "offers") {
      const { data } = await admin
        .from("gig_offers").select("*")
        .eq("worker_id", profileId).order("created_at", { ascending: false })
        .limit(100);
      return json({ offers: data ?? [] });
    }

    // ── Offer action: worker accepts / declines / counters ──
    if (action === "offer-action") {
      const { offer_id, decision, counter_rate, override_conflict } = body ?? {};
      if (!offer_id || !["accepted", "declined", "countered"].includes(decision)) {
        return json({ error: "bad request" }, 400);
      }
      const { data: offer } = await admin
        .from("gig_offers").select("*")
        .eq("id", offer_id).eq("worker_id", profileId).maybeSingle();
      if (!offer) return json({ error: "not found" }, 404);

      const parsed = (offer.parsed ?? {}) as Record<string, unknown>;

      // WR-4: a manual accept converts to a worker-owned work_records
      // row through the same writer preset accepts use — the projection
      // trigger owns the calendar event (which then pushes to Google),
      // so nothing here writes calendar_events directly. Conversion is
      // idempotent on gig_offer_id: re-accepting a converted offer
      // returns the existing record.
      // WO-7: manual accept gets the same conflict evaluation —
      // calendar overlaps, booked work_records, marketplace
      // assignments/availability. A conflict blocks everything unless
      // the worker explicitly overrides; the override lands on the
      // record's conflict_override flag and is logged for audit.
      let recordId: string | null = null;
      let conflictOverride = false;
      if (decision === "accepted") {
        const win = offerCallWindow(parsed);
        const conflicts = win
          ? await findOfferConflicts(admin, profileId, offer_id, win)
          : [];
        if (conflicts.length && !override_conflict) {
          return json({ ok: false, conflict: { reason: "overlap", events: conflicts } });
        }
        if (conflicts.length) {
          console.error(
            `offer-action conflict override: offer ${offer_id} over ${conflicts.map((c) => c.id).join(", ")}`,
          );
          conflictOverride = true;
        }
        const conv = await convertOfferToWorkRecord(admin, offer, {
          decidedBy: "worker",
          conflictOverride,
        });
        if (conv.converted) {
          recordId = conv.recordId ?? null;
        } else {
          // Dateless offers can't become records — the decision still
          // stands ('accepted'), the worker just has nothing booked.
          console.error(`offer-action conversion failed for ${offer_id}: ${conv.reason}`);
        }
      }

      const finalStatus = decision === "accepted" && recordId ? "converted" : decision;
      const patch: Record<string, unknown> = {
        status: finalStatus, updated_at: new Date().toISOString(),
      };
      if (decision === "countered" && counter_rate) patch.parsed = { ...parsed, counter_rate };
      const { error: updErr } = await admin.from("gig_offers").update(patch).eq("id", offer_id);
      if (updErr) {
        console.error(`offer-action status update failed for ${offer_id}:`, updErr.message);
        return json({ error: "Could not update offer" }, 500);
      }
      return json({ ok: true, status: finalStatus, work_record_id: recordId });
    }

    // ── Gmail sync: pull recent inbox messages, filter for offers, parse,
    //    store, then run the worker's auto-rules over the new rows ──
    if (action === "gmail-sync") {
      const conn = await loadConnection(profileId);
      if (!conn) return json({ error: "Not connected" }, 400);
      const granted = (conn as unknown as { scopes?: string }).scopes ?? "";
      if (!granted.includes("gmail.readonly")) {
        return json({ error: "reconnect", message: "Reconnect Google to grant Gmail access" }, 400);
      }
      const token = await validToken(conn);
      if (!token) return json({ error: "Google token expired — reconnect" }, 400);

      const listRes = await fetch(
        `${GMAIL_API}/messages?q=${encodeURIComponent("is:inbox newer_than:14d")}&maxResults=50`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!listRes.ok) return json({ error: `Gmail ${listRes.status}` }, 502);
      const list = await listRes.json();
      const ids: string[] = (list.messages ?? []).map((m: { id: string }) => m.id);

      // OFFER_RE imported from _shared/offerIngest — same prefilter the
      // gmail-ingest bridge applies server-side.
      const candidates: { id: string; from: string; subject: string; snippet: string; date: string }[] = [];
      for (const id of ids.slice(0, 50)) {
        const mres = await fetch(
          `${GMAIL_API}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!mres.ok) continue;
        const msg = await mres.json();
        const headers = (msg.payload?.headers ?? []) as { name: string; value: string }[];
        const h = (n: string) => headers.find((x) => x.name.toLowerCase() === n)?.value ?? "";
        const from = h("from"), subject = h("subject"), snippet = msg.snippet ?? "";
        if (OFFER_RE.test(subject) || OFFER_RE.test(snippet) || OFFER_RE.test(from)) {
          candidates.push({ id, from, subject, snippet, date: h("date") });
        }
        if (candidates.length >= 10) break; // cap LLM spend per sync
      }

      // WO-5: route every candidate through the shared ingest pipeline —
      // the inline path used to skip the is_offer gate, dedup-before-LLM,
      // and the new-offer alert that email-ingest/gmail-ingest get.
      let parsed_count = 0, inserted = 0;
      const newOfferIds: string[] = [];
      for (const c of candidates) {
        parsed_count++;
        const r = await ingestOfferCandidate(admin, profileId, {
          id: c.id, from: c.from, subject: c.subject, snippet: c.snippet,
        });
        if (r.inserted && r.id) { inserted++; newOfferIds.push(r.id); }
      }

      // Auto-rules: evaluate only freshly inserted offers.
      const auto = await applyOfferRules(admin, profileId, newOfferIds);
      return json({ scanned: ids.length, candidates: candidates.length, parsed: parsed_count, inserted, auto });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "internal error" }, 500);
  }
});

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import {
  GMAIL_API,
  OFFER_RE,
  applyOfferRules,
  deleteGoogleEvent,
  parseOfferWithLLM,
  pushGoogleEvent,
  validGoogleToken,
} from "../_shared/offerIngest.ts";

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

/** Push every future calendar_events row for a user (initial + manual sync). */
async function syncAll(profileId: string) {
  const conn = await loadConnection(profileId);
  if (!conn) return { synced: 0, skipped: true };
  const { data: events } = await admin
    .from("calendar_events").select("id")
    .eq("user_id", profileId).gte("start_time", new Date().toISOString())
    .order("start_time").limit(500);
  let synced = 0;
  for (const e of events ?? []) {
    const r = await pushEvent(conn, e.id);
    if (r.ok) synced++;
  }
  return { synced, skipped: false };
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
      return json({ connected: !!conn, google_email: conn?.google_email ?? null });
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

    // ── Pull: import Google Calendar events into calendar_events ──
    // Events Flexzora pushed carry extendedProperties.private.flexzora_event_id
    // — skip those or they'd echo back as duplicates. Imported rows get
    // metadata.google_event_id so re-pulls update instead of duplicating.
    if (action === "pull") {
      const conn = await loadConnection(profileId);
      if (!conn) return json({ error: "Not connected" }, 400);
      const token = await validToken(conn);
      if (!token) return json({ error: "Google token expired — reconnect" }, 400);

      const timeMin = new Date().toISOString();
      const timeMax = new Date(Date.now() + 90 * 86400000).toISOString();
      const listRes = await fetch(
        `${CAL_API}/calendars/${encodeURIComponent(conn.calendar_id)}/events?timeMin=${timeMin}&timeMax=${timeMax}&singleEvents=true&maxResults=250`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!listRes.ok) return json({ error: `Google ${listRes.status}` }, 502);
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
      for (const ge of list.items ?? []) {
        if (ge.extendedProperties?.private?.flexzora_event_id) { skipped++; continue; }
        if (ge.status === "cancelled") { skipped++; continue; }

        const start = ge.start?.dateTime ?? (ge.start?.date ? `${ge.start.date}T00:00:00Z` : null);
        if (!start) { skipped++; continue; }
        const end = ge.end?.dateTime ?? (ge.end?.date ? `${ge.end.date}T00:00:00Z` : null);
        const allDay = !!ge.start?.date && !ge.start?.dateTime;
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
      return json({ imported, updated, skipped });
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
      const { offer_id, decision, counter_rate } = body ?? {};
      if (!offer_id || !["accepted", "declined", "countered"].includes(decision)) {
        return json({ error: "bad request" }, 400);
      }
      const { data: offer } = await admin
        .from("gig_offers").select("*")
        .eq("id", offer_id).eq("worker_id", profileId).maybeSingle();
      if (!offer) return json({ error: "not found" }, 404);

      const parsed = (offer.parsed ?? {}) as Record<string, unknown>;
      const patch: Record<string, unknown> = {
        status: decision, updated_at: new Date().toISOString(),
      };
      if (decision === "countered" && counter_rate) patch.parsed = { ...parsed, counter_rate };

      // Accepting logs the call to the worker's calendar immediately —
      // same table the Google push trigger watches, so it lands on their
      // Google Calendar too when connected.
      if (decision === "accepted" && parsed.call_date) {
        const start = String(parsed.call_date);
        const end = parsed.end_date ? String(parsed.end_date) : start;
        await admin.from("calendar_events").insert({
          user_id: profileId,
          title: `🎪 ${parsed.role ?? "Gig"} — ${parsed.company ?? offer.sender ?? "offer"}`,
          description: `Auto-logged from offer: ${offer.subject ?? ""}\n${parsed.location ?? ""}`,
          event_type: "gig",
          start_time: start,
          end_time: end === start ? undefined : end,
          all_day: false,
          color: "#10B981",
          metadata: { source: "offer", offer_id: offer.id, gig_id: offer.gig_id ?? null },
        });
      }
      await admin.from("gig_offers").update(patch).eq("id", offer_id);
      return json({ ok: true });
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

      let parsed_count = 0, inserted = 0;
      const newOfferIds: string[] = [];
      for (const c of candidates) {
        const parsed = await parseOfferWithLLM(c.subject, c.snippet, c.from);
        parsed_count++;
        const { data: ins, error } = await admin.from("gig_offers").upsert({
          worker_id: profileId,
          source: "gmail",
          external_id: c.id,
          sender: c.from,
          subject: c.subject,
          body_excerpt: c.snippet.slice(0, 2000),
          parsed,
        }, { onConflict: "worker_id,source,external_id", ignoreDuplicates: true }).select("id");
        if (!error && ins?.length) { inserted++; newOfferIds.push(ins[0].id); }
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

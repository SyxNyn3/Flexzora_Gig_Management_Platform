import { describe, expect, it, vi } from "vitest";
import { lastServedHandler } from "../_testkit/denoServe";
import { stubDenoEnv } from "../_testkit/load";

/**
 * WO-5 integration fixture: gmail-sync must go through the same shared
 * ingest pipeline as the webhook paths — is_offer gate, dedup-before-LLM,
 * new-offer alert. The whole handler runs against a URL-routed fetch
 * mock: Supabase REST/auth, Gmail API, and the LLM endpoint.
 */

const ENV = {
  SUPABASE_URL: "http://supabase.test",
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  SUPABASE_ANON_KEY: "anon-key",
  GOOGLE_CLIENT_ID: "gid",
  GOOGLE_CLIENT_SECRET: "gsecret",
  LLM_BASE_URL: "http://llm.test",
  LLM_API_KEY: "llm-key",
  LLM_MODEL: "llm-model",
};

const CONN = {
  user_id: "w1",
  google_email: "worker@gmail.com",
  access_token: "google-token",
  refresh_token: null,
  token_expiry: new Date(Date.now() + 3600_000).toISOString(),
  calendar_id: "primary",
  scopes: "openid email profile https://www.googleapis.com/auth/gmail.readonly",
};

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Route every outbound fetch the handler makes. `dedupHit` simulates an
 *  already-ingested external_id: the gig_offers maybeSingle returns the
 *  existing row instead of 406. */
function installFetchMock(opts: { dedupHit?: boolean; llmCalls?: { n: number } }) {
  const llm = opts.llmCalls ?? { n: 0 };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);

    if (url.includes("/auth/v1/user")) return jsonRes({ id: "auth-u1" });
    if (url.includes("/rest/v1/profiles")) return jsonRes({ id: "w1" });
    if (url.includes("/rest/v1/google_connections")) return jsonRes(CONN);
    if (url.includes("gmail.googleapis.com")) {
      if (url.includes("format=metadata")) {
        return jsonRes({
          snippet: "call time 6am, load-in at the dock",
          payload: { headers: [
            { name: "From", value: "bookings@rhino.com" },
            { name: "Subject", value: "gig call — load-in" },
            { name: "Date", value: "Wed, 10 Dec 2026 10:00:00 -0800" },
          ] },
        });
      }
      return jsonRes({ messages: [{ id: "m1" }] });
    }
    if (url.includes("llm.test")) {
      llm.n++;
      return jsonRes({ choices: [{ message: { content: JSON.stringify({
        is_offer: true, role: "A1", company: "Rhino", call_date: null, rate: 450,
      }) } }] });
    }
    if (url.includes("/rest/v1/gig_offers")) {
      // GET = dedup maybeSingle; POST = upsert
      const method = init?.method ?? "GET";
      if (method === "GET") {
        return opts.dedupHit ? jsonRes({ id: "offer-existing" }) : new Response("", { status: 406 });
      }
      return jsonRes([{ id: "offer-new" }]);
    }
    if (url.includes("/rest/v1/crew_alerts")) return jsonRes([]);
    if (url.includes("/rest/v1/offer_rules")) return jsonRes([]);
    if (url.includes("/rest/v1/calendar_events")) return jsonRes([]);
    return jsonRes({}, 404);
  }));
  return llm;
}

async function callGmailSync(opts: { dedupHit?: boolean } = {}) {
  const llm = installFetchMock(opts);
  stubDenoEnv(ENV);
  await import("./index.ts");
  const handler = lastServedHandler();
  const res = await handler(new Request("http://localhost/functions/v1/google-connect", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt" },
    body: JSON.stringify({ action: "gmail-sync" }),
  }));
  return { res, body: await res.json(), llm };
}

describe("gmail-sync shared pipeline (WO-5)", () => {
  it("inserts a new offer through ingestOfferCandidate and reports counts", async () => {
    const { res, body, llm } = await callGmailSync();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      scanned: 1, candidates: 1, parsed: 1, inserted: 1,
      auto: { evaluated: 1, acted: 0 },
    });
    expect(llm.n).toBe(1); // one LLM parse for the one candidate
  });

  it("dedupes an already-ingested message before any LLM call", async () => {
    const { res, body, llm } = await callGmailSync({ dedupHit: true });
    expect(res.status).toBe(200);
    expect(body.inserted).toBe(0);
    expect(llm.n).toBe(0); // dedup hit → no LLM spend
  });
});

/* ── WO-7: manual accept conflict check + override ──────────────────── */

const OFFER = {
  id: "o1", worker_id: "w1", subject: "gig call", sender: "bookings@rhino.com",
  status: "new", gig_id: null,
  parsed: { is_offer: true, role: "A1", call_date: "2026-12-20T18:00:00.000Z" },
};
// offerCallWindow: no end_date → start+8h → [18:00, 02:00+1d)
const WIN_START = "2026-12-20T18:00:00.000Z";

const OVERLAP = {
  id: "ev-overlap", title: "Existing gig", user_id: "w1",
  start_time: "2026-12-20T20:00:00.000Z", end_time: "2026-12-21T00:00:00.000Z",
  metadata: {},
};
const ADJACENT = {
  id: "ev-adjacent", title: "Back-to-back gig", user_id: "w1",
  start_time: "2026-12-20T10:00:00.000Z", end_time: WIN_START, // ends exactly at call start
  metadata: {},
};
const SELF_EVENT = {
  id: "ev-self", title: "This offer's event", user_id: "w1",
  start_time: "2026-12-20T19:00:00.000Z", end_time: "2026-12-20T23:00:00.000Z",
  metadata: { offer_id: "o1" },
};

/** Fetch mock for offer-action. The calendar_events conflict scan is
 *  filter-aware: it applies the same lt/or predicates PostgREST would,
 *  so adjacency and self-exclusion are tested for real. */
function installOfferActionFetch(opts: {
  events?: typeof OVERLAP[];
  rpcHard?: boolean;
  existingEvent?: { id: string; metadata: Record<string, unknown> } | null;
}) {
  const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
  const events = opts.events ?? [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let body: Record<string, unknown> | undefined;
    try { body = init?.body ? JSON.parse(String(init.body)) : undefined; } catch { /* not json */ }
    calls.push({ method, url, body });
    const u = new URL(url);

    if (url.includes("/auth/v1/user")) return jsonRes({ id: "auth-u1" });
    if (url.includes("/rest/v1/profiles")) return jsonRes({ id: "w1" });
    if (url.includes("/rest/v1/rpc/worker_travel_conflicts")) {
      return jsonRes([{ worker_id: "w1", hard_conflict: !!opts.rpcHard, travel_infeasible: false, travel_tight: false }]);
    }
    if (url.includes("/rest/v1/gig_offers")) {
      if (method === "GET") return jsonRes(OFFER); // maybeSingle → object
      return jsonRes({}); // PATCH status update
    }
    if (url.includes("/rest/v1/work_records")) {
      const method = init?.method ?? "GET";
      // GET = booked-record conflict scan → none in these fixtures.
      // POST = conversion upsert (Prefer: return=representation) → one row.
      if (method === "GET") return jsonRes([]);
      return jsonRes([{ id: "wr-1" }]);
    }
    if (url.includes("/rest/v1/offer_extractions")) return jsonRes({});
    if (url.includes("/rest/v1/calendar_events")) {
      const sel = u.searchParams.get("select") ?? "";
      if (method === "GET" && sel.includes("title")) {
        // Conflict scan: start_time=lt.<end> AND (end_time>start OR null)
        const lt = u.searchParams.get("start_time") ?? "";
        const or = u.searchParams.get("or") ?? "";
        const endBound = lt.replace(/^lt\./, "");
        const startBound = (or.match(/end_time\.gt\.([^,)&]+)/) ?? [])[1] ?? "";
        const rows = events.filter((ev) =>
          ev.start_time < endBound && (ev.end_time === null || ev.end_time > startBound));
        return jsonRes(rows);
      }
      if (method === "GET") {
        // upsert lookup maybeSingle
        return opts.existingEvent ? jsonRes(opts.existingEvent) : new Response("", { status: 406 });
      }
      return jsonRes({}); // insert / update
    }
    return jsonRes({}, 404);
  }));
  return calls;
}

async function callOfferAction(body: Record<string, unknown>) {
  stubDenoEnv(ENV);
  await import("./index.ts");
  const handler = lastServedHandler();
  const res = await handler(new Request("http://localhost/functions/v1/google-connect", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-jwt" },
    body: JSON.stringify({ action: "offer-action", ...body }),
  }));
  return { res, body: await res.json() };
}

describe("offer-action conflict check (WO-7)", () => {
  it("overlapping event → blocked, nothing written", async () => {
    const calls = installOfferActionFetch({ events: [OVERLAP] });
    const { res, body } = await callOfferAction({ offer_id: "o1", decision: "accepted" });
    expect(res.status).toBe(200);
    expect(body.ok).toBe(false);
    expect(body.conflict.reason).toBe("overlap");
    expect(body.conflict.events[0]).toMatchObject({ id: "ev-overlap", title: "Existing gig" });
    // No status write, no calendar write, no work record.
    expect(calls.filter((c) => c.url.includes("gig_offers") && c.method !== "GET")).toHaveLength(0);
    expect(calls.filter((c) => c.url.includes("calendar_events") && c.method === "POST")).toHaveLength(0);
    expect(calls.filter((c) => c.url.includes("work_records") && c.method === "POST")).toHaveLength(0);
  });

  it("adjacent event (ends exactly at call start) → accepts normally", async () => {
    installOfferActionFetch({ events: [ADJACENT] });
    const { body } = await callOfferAction({ offer_id: "o1", decision: "accepted" });
    expect(body.ok).toBe(true);
    expect(body.status).toBe("converted");
    expect(body.work_record_id).toBe("wr-1");
  });

  it("offer's own event does not self-conflict", async () => {
    installOfferActionFetch({ events: [SELF_EVENT] });
    const { body } = await callOfferAction({ offer_id: "o1", decision: "accepted" });
    expect(body.ok).toBe(true);
  });

  it("override_conflict → succeeds and stamps conflict_override on the record", async () => {
    const calls = installOfferActionFetch({ events: [OVERLAP] });
    const { body } = await callOfferAction({
      offer_id: "o1", decision: "accepted", override_conflict: true,
    });
    expect(body.ok).toBe(true);
    // WR-4: the conversion upsert carries conflict_override; the
    // projection trigger owns the calendar event, so no direct write.
    const post = calls.find((c) => c.url.includes("work_records") && c.method === "POST");
    expect(post).toBeDefined();
    expect((post!.body as Record<string, unknown>)?.conflict_override).toBe(true);
    expect((post!.body as Record<string, unknown>)?.decided_by).toBe("worker");
    expect(calls.filter((c) => c.url.includes("calendar_events") && c.method === "POST")).toHaveLength(0);
  });

  it("assignment/availability hard conflict → blocked the same way", async () => {
    installOfferActionFetch({ events: [], rpcHard: true });
    const { body } = await callOfferAction({ offer_id: "o1", decision: "accepted" });
    expect(body.ok).toBe(false);
    expect(body.conflict.events[0].id).toBe("assignment-or-availability");
  });

  it("decline is never conflict-checked", async () => {
    const calls = installOfferActionFetch({ events: [OVERLAP] });
    const { body } = await callOfferAction({ offer_id: "o1", decision: "declined" });
    expect(body.ok).toBe(true);
    expect(body.status).toBe("declined");
    // No calendar_events read for conflicts on a decline.
    expect(calls.filter((c) => c.url.includes("calendar_events"))).toHaveLength(0);
  });
});

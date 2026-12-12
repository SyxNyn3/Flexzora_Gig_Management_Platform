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

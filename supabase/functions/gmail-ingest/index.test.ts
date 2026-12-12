import { describe, expect, it, vi } from "vitest";
import { lastServedHandler } from "../_testkit/denoServe";
import { stubDenoEnv } from "../_testkit/load";

/**
 * WO-1 auth-branch tests for gmail-ingest: the ingest token is accepted
 * ONLY via the X-Ingest-Token header — a token in the request body must
 * not authenticate.
 */

const ENV = {
  SUPABASE_URL: "http://localhost:54321",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
};

async function load(env: Record<string, string> = {}) {
  stubDenoEnv({ ...ENV, ...env });
  await import("./index.ts");
  return lastServedHandler();
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/functions/v1/gmail-ingest", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const MSG = { id: "m1", from: "bookings@rhino.com", subject: "gig call", snippet: "call time 7am" };

describe("gmail-ingest token transport (WO-1)", () => {
  it("rejects a token supplied only in the body → 401 missing token", async () => {
    const handler = await load();
    const res = await handler(
      post({ token: "550e8400-e29b-41d4-a716-446655440000", messages: [MSG] }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "missing token" });
  });

  it("rejects a request with no token at all → 401", async () => {
    const handler = await load();
    const res = await handler(post({ messages: [MSG] }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "missing token" });
  });

  it("reads the header token and reaches profile lookup (unknown → 401 invalid token, not missing)", async () => {
    const handler = await load();
    // profiles lookup returns no row → "invalid token" proves the header
    // was read and used for the lookup (vs "missing token" above).
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 406 })));
    const res = await handler(
      post({ messages: [MSG] }, { "X-Ingest-Token": "550e8400-e29b-41d4-a716-446655440000" }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid token" });
  });
});

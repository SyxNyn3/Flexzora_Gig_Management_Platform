import { describe, expect, it, vi } from "vitest";
import { lastServedHandler } from "../_testkit/denoServe";
import { stubDenoEnv } from "../_testkit/load";

/**
 * WO-1 auth-branch tests for email-ingest. The module reads env at load
 * time, so each test stubs Deno.env then dynamically imports index.ts —
 * the aliased serve() stub captures the handler for direct invocation.
 */

const ENV = {
  SUPABASE_URL: "http://localhost:54321",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
  RESEND_API_KEY: "re_test",
};

async function load(env: Record<string, string>) {
  stubDenoEnv({ ...ENV, ...env });
  await import("./index.ts");
  return lastServedHandler();
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/functions/v1/email-ingest", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const SIG_HEADERS = {
  "webhook-id": "msg_1",
  "webhook-timestamp": "1700000000",
  "webhook-signature": "test-valid-signature",
};

describe("email-ingest webhook auth (WO-1)", () => {
  it("rejects a POST with no signature headers → 401", async () => {
    const handler = await load({ RESEND_WEBHOOK_SECRET: "whsec_test" });
    const res = await handler(post({ type: "email.received", data: {} }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid signature" });
  });

  it("rejects a POST with a bad signature → 401", async () => {
    const handler = await load({ RESEND_WEBHOOK_SECRET: "whsec_test" });
    const res = await handler(
      post({ type: "email.received", data: {} }, { ...SIG_HEADERS, "webhook-signature": "bad" }),
    );
    expect(res.status).toBe(401);
  });

  it("fails closed with 500 when RESEND_WEBHOOK_SECRET is unset", async () => {
    const handler = await load({}); // no RESEND_WEBHOOK_SECRET
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handler(
      post({ type: "email.received", data: {} }, SIG_HEADERS),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "webhook secret not configured" });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("accepts a valid signature and skips non-email.received events", async () => {
    const handler = await load({ RESEND_WEBHOOK_SECRET: "whsec_test" });
    const res = await handler(
      post({ type: "email.delivered", data: {} }, SIG_HEADERS),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: "not email.received" });
  });

  it("accepts a valid signature and reaches recipient parsing (no uuid → skipped, no DB)", async () => {
    const handler = await load({ RESEND_WEBHOOK_SECRET: "whsec_test" });
    const res = await handler(
      post(
        { type: "email.received", data: { to: "crew-notauuid@inbound.flexzora.pro" } },
        SIG_HEADERS,
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: "no token in recipient" });
  });
});

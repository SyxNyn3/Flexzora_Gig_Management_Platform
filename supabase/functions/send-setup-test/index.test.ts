import { describe, it, expect, vi, beforeEach } from "vitest";
import { stubDenoEnv } from "../_testkit/load.ts";
import { lastServedHandler } from "../_testkit/denoServe.ts";

/**
 * EO-4/EO-5 send-setup-test contract tests:
 *  - unauthenticated / unconfirmed callers rejected
 *  - recipient derived from token email only — body cannot redirect it
 *  - kind/provider enums validated; template contains no ingest address
 *  - per-user cooldown enforced
 */

const getUserMock = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: (...a: unknown[]) => getUserMock(...a) } }),
}));

const sendMailCalls: { to: string[]; subject: string; html: string; text?: string }[] = [];

function authedUser(email = "worker@example.com", confirmed = true) {
  getUserMock.mockResolvedValue({
    data: { user: { id: "u1", email, email_confirmed_at: confirmed ? "2026-01-01" : null } },
    error: null,
  });
}

async function call(body: unknown, headers: Record<string, string> = { Authorization: "Bearer jwt" }) {
  const handler = lastServedHandler();
  const req = new Request("https://fn.test/send-setup-test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return handler(req);
}

beforeEach(() => {
  vi.resetModules();
  sendMailCalls.length = 0;
  getUserMock.mockReset();
  vi.unstubAllGlobals();
  // sendMail -> Resend HTTP call; capture instead of sending.
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    sendMailCalls.push(payload);
    return new Response("{}", { status: 200 });
  }));
  stubDenoEnv({
    SUPABASE_URL: "https://x.supabase.co",
    SUPABASE_ANON_KEY: "anon",
    RESEND_API_KEY: "re_test",
    RESEND_FROM_EMAIL: "Flexzora <crew@flexzora.pro>",
    APP_BASE_URL: "https://flexzora.pro",
  });
});

async function load() {
  await import("./index.ts");
  return lastServedHandler();
}

describe("send-setup-test", () => {
  it("rejects missing JWT", async () => {
    await load();
    const res = await call({ kind: "test_gig" }, {});
    expect(res.status).toBe(401);
    expect(sendMailCalls).toHaveLength(0);
  });

  it("rejects unconfirmed email", async () => {
    await load();
    authedUser("w@x.com", false);
    const res = await call({ kind: "test_gig" });
    expect(res.status).toBe(403);
    expect(sendMailCalls).toHaveLength(0);
  });

  it("rejects invalid kind and invalid provider", async () => {
    await load();
    authedUser();
    expect((await call({ kind: "spam" })).status).toBe(400);
    expect((await call({ kind: "setup_steps", provider: "aol" })).status).toBe(400);
    expect(sendMailCalls).toHaveLength(0);
  });

  it("sends test_gig only to the caller's confirmed email — body cannot redirect", async () => {
    await load();
    authedUser("worker@example.com");
    const res = await call({ kind: "test_gig", to: "attacker@evil.com", subject: "hi" });
    expect(res.status).toBe(200);
    expect(sendMailCalls).toHaveLength(1);
    expect(sendMailCalls[0].to).toEqual(["worker@example.com"]);
    expect(sendMailCalls[0].subject).toContain("gig");
    expect(sendMailCalls[0].subject).toContain("[Flexzora setup test]");
    // no ingest address anywhere in the payload
    expect(sendMailCalls[0].html + sendMailCalls[0].subject).not.toContain("inbound.flexzora.pro");
  });

  it("setup_steps email contains steps + resume link, no ingest address", async () => {
    await load();
    authedUser();
    const res = await call({ kind: "setup_steps", provider: "gmail" });
    expect(res.status).toBe(200);
    const mail = sendMailCalls[0];
    expect(mail.html).toContain("/offers/setup");
    expect(mail.html).toContain("desktop");
    expect(mail.html + mail.text).not.toContain("inbound.flexzora.pro");
    expect(mail.html + mail.text).not.toContain("crew-");
  });

  it("enforces per-user cooldown", async () => {
    await load();
    authedUser();
    expect((await call({ kind: "test_gig" })).status).toBe(200);
    const res2 = await call({ kind: "test_gig" });
    expect(res2.status).toBe(429);
    expect(sendMailCalls).toHaveLength(1);
  });
});

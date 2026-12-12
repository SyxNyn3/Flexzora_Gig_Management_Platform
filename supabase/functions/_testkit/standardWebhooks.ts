// Test stub for https://esm.sh/standardwebhooks@1.0.0 (aliased in
// vite.config). The real Webhook.verify throws on a bad signature; tests
// drive the accept/reject branches with a fixed sentinel signature value
// instead of computing real svix signatures.

export class Webhook {
  constructor(private secret: string) {}

  verify(_payload: string, headers: Record<string, string>): void {
    if (headers["webhook-signature"] !== "test-valid-signature") {
      throw new Error("No matching signature found");
    }
  }
}

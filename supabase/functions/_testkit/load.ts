import { vi } from "vitest";
import { resetServedHandlers } from "./denoServe";

/**
 * Prepare vitest for importing an edge-function module:
 *  - stubs the Deno global (env vars are read at module top-level)
 *  - clears the module registry so env changes take effect per test
 *  - clears captured serve() handlers
 *
 * Call BEFORE `await import("./index.ts")` (or the function's path), then
 * grab the handler with lastServedHandler() from ./denoServe.
 */
export function stubDenoEnv(env: Record<string, string> = {}): void {
  vi.resetModules();
  resetServedHandlers();
  vi.stubGlobal("Deno", {
    env: { get: (key: string) => env[key] ?? "" },
  });
}

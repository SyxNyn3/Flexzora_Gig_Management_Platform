// Test stub for https://deno.land/std@0.192.0/http/server.ts (aliased in
// vite.config). Captures the handler passed to serve() instead of starting
// an HTTP listener, so tests can invoke edge-function handlers directly.
// State lives on globalThis so it survives vi.resetModules() — each test
// re-imports the function module fresh (env is read at module load) and the
// newest captured handler is the one that module registered.

type Handler = (req: Request) => Response | Promise<Response>;

const g = globalThis as { __servedHandlers?: Handler[] };
g.__servedHandlers = g.__servedHandlers ?? [];

export function serve(handler: Handler): Handler {
  g.__servedHandlers!.push(handler);
  return handler;
}

/** Handler registered by the most recent serve() call. */
export function lastServedHandler(): Handler {
  const h = g.__servedHandlers?.at(-1);
  if (!h) throw new Error("no serve() handler captured — did the module import?");
  return h;
}

/** Clear captured handlers before a fresh module import. */
export function resetServedHandlers(): void {
  g.__servedHandlers = [];
}

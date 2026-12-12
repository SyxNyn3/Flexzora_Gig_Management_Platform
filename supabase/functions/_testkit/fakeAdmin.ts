/**
 * Minimal thenable PostgREST stand-in for unit-testing the ingest /
 * work-record pipeline without a database. Every chain method returns the
 * builder; awaiting resolves { data, error } — selects return the fixture
 * rows for the table, writes return insertResults (or a generated id) and
 * record every op so tests can assert side effects.
 *
 * Limitations (by design): filters are NOT applied — fixtures must be
 * scoped so unfiltered rows are the right answer. maybeSingle returns
 * the first fixture row for the table.
 */
export function fakeAdmin(
  datasets: Record<string, unknown[]>,
  opts: {
    rpcResults?: Record<string, unknown[]>;
    insertResults?: Record<string, unknown[]>;
  } = {},
) {
  const ops: { table: string; op: string; payload?: unknown }[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];

  const from = (table: string) => {
    const q: Record<string, unknown> & { _op?: string } = { _op: "select" };
    const chain = () => q;
    for (const m of ["select", "eq", "in", "lt", "gt", "lte", "gte", "or", "limit", "order", "neq", "is", "not"]) {
      q[m] = chain;
    }
    q.insert = (p: unknown) => { q._op = "insert"; ops.push({ table, op: "insert", payload: p }); return q; };
    q.update = (p: unknown) => { q._op = "update"; ops.push({ table, op: "update", payload: p }); return q; };
    q.upsert = (p: unknown) => { q._op = "upsert"; ops.push({ table, op: "upsert", payload: p }); return q; };
    q.delete = () => { q._op = "delete"; ops.push({ table, op: "delete" }); return q; };
    q.maybeSingle = () =>
      Promise.resolve({ data: (datasets[table] ?? [])[0] ?? null, error: null });
    q.single = () =>
      Promise.resolve({ data: (datasets[table] ?? [])[0] ?? null, error: null });
    q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      if (q._op === "select") {
        return Promise.resolve({ data: datasets[table] ?? [], error: null }).then(res, rej);
      }
      // Writes: upserts/inserts that select("id") need row-shaped data;
      // everything else just needs error:null.
      const rows = opts.insertResults?.[table] ?? [{ id: `gen-${table}-${ops.length}` }];
      return Promise.resolve({ data: q._op === "delete" || q._op === "update" ? [] : rows, error: null }).then(res, rej);
    };
    return q;
  };

  const admin = {
    from,
    rpc: async (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return { data: opts.rpcResults?.[name] ?? [], error: null };
    },
  };
  return { admin: admin as never, ops, rpcCalls };
}

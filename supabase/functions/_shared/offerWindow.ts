/** Parsed call window for an offer — the single source of truth for
 *  "when is this call and how long": valid call_date → {start, end};
 *  end = valid end_date strictly after start, else start+8h with
 *  endEstimated=true. null when there is no usable call_date.
 *  Shared by calendar writes (WO-6), conflict checks (WO-7) and
 *  work-record conversion (WR-3). Lives in its own module so
 *  workRecords.ts and offerIngest.ts don't import each other. */
export function offerCallWindow(
  parsed: Record<string, unknown>,
): { start: Date; end: Date; endEstimated: boolean } | null {
  const rawStart = parsed.call_date ? new Date(String(parsed.call_date)) : null;
  if (!rawStart || Number.isNaN(rawStart.getTime())) return null;
  const rawEnd = parsed.end_date ? new Date(String(parsed.end_date)) : null;
  if (rawEnd && !Number.isNaN(rawEnd.getTime()) && rawEnd > rawStart) {
    return { start: rawStart, end: rawEnd, endEstimated: false };
  }
  return { start: rawStart, end: new Date(rawStart.getTime() + 8 * 3600_000), endEstimated: true };
}

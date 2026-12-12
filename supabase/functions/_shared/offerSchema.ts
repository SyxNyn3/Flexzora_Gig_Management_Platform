import { z } from "npm:zod@4.6.7";

/**
 * Validation gate for LLM-extracted offer fields (WO-2).
 *
 * Model output is untrusted: a malformed or injected response must never
 * crash the ingest pipeline or smuggle out-of-bounds values into
 * gig_offers.parsed / applyOfferRules. Each field is validated
 * independently — a bad field nulls itself and records its name in
 * parse_issues, while is_offer failing type-check fails the whole parse.
 *
 * Pure module (zod only) so vitest can exercise it — offerIngest.ts itself
 * reads Deno.env at load and can't be imported under Node.
 */

// Per-field schemas. .nullable() accepts null; undefined is normalized to
// null by the caller (an omitted optional key is normal model behavior,
// not an issue). Over-cap strings and wrong types fail safeParse → null.
const FIELD_SCHEMAS = {
  role: z.string().max(200).nullable(),
  company: z.string().max(200).nullable(),
  location: z.string().max(300).nullable(),
  notes: z.string().max(1000).nullable(),
  call_date: z.string().nullable(),
  end_date: z.string().nullable(),
  rate: z.number().nullable(),
} as const;

export interface ValidatedExtraction {
  is_offer: boolean;
  role: string | null;
  company: string | null;
  call_date: string | null;
  end_date: string | null;
  location: string | null;
  rate: number | null;
  notes: string | null;
  /** Names of fields that failed validation and were nulled. */
  parse_issues: string[];
}

export type ExtractionResult = ValidatedExtraction | { parse_failed: true };

const DAY_MS = 86_400_000;
// Sanity window for "is this a real near-term call date": rejects garbage
// like year-2099 and pre-2020 timestamps without judging plausibility.
const MIN_DATE_MS = 30 * DAY_MS;   // now - 30d
const MAX_DATE_MS = 365 * DAY_MS;  // now + 365d
// Rate sanity bound — a ceiling against garbage, not a pricing policy.
const MAX_RATE = 5000;

function inDateWindow(iso: string, now: number): boolean {
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t >= now - MIN_DATE_MS && t <= now + MAX_DATE_MS;
}

/** Validate raw JSON.parse output from the model. Never throws. */
export function validateExtraction(raw: unknown, now: number = Date.now()): ExtractionResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { parse_failed: true };
  }
  const o = raw as Record<string, unknown>;
  // is_offer is the precision gate — non-boolean means the model didn't
  // follow the contract at all, so the whole parse is failed.
  if (typeof o.is_offer !== "boolean") return { parse_failed: true };

  const issues: string[] = [];
  const out = { is_offer: o.is_offer } as Record<string, unknown>;

  for (const [field, schema] of Object.entries(FIELD_SCHEMAS)) {
    // Missing key → null silently; present-but-invalid → null + issue.
    const v = o[field] === undefined ? null : o[field];
    const r = schema.safeParse(v);
    if (r.success) {
      out[field] = r.data;
    } else {
      issues.push(field);
      out[field] = null;
    }
  }

  // rate: zod checked the type; bounds + finiteness are ours. "450" (string)
  // already failed safeParse → null above.
  if (typeof out.rate === "number" && (!Number.isFinite(out.rate) || out.rate <= 0 || out.rate > MAX_RATE)) {
    issues.push("rate");
    out.rate = null;
  }

  // Dates must parse AND land in the sanity window.
  for (const f of ["call_date", "end_date"] as const) {
    const v = out[f];
    if (typeof v === "string" && !inDateWindow(v, now)) {
      issues.push(f);
      out[f] = null;
    }
  }
  // end before call is meaningless — keep the call, drop the end.
  if (typeof out.call_date === "string" && typeof out.end_date === "string" &&
      new Date(out.end_date).getTime() < new Date(out.call_date).getTime()) {
    issues.push("end_date");
    out.end_date = null;
  }

  return { ...(out as Omit<ValidatedExtraction, "parse_issues">), parse_issues: issues };
}

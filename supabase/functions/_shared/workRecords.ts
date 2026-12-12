import type { SupabaseClient } from "npm:@supabase/supabase-js@2.39.0";
import { offerCallWindow } from "./offerWindow.ts";

/**
 * workRecords — the single writer that converts an accepted gig offer
 * into a worker-owned work_records row (WR-3, Dec 11 decision: self-mode
 * work records are the booking target; marketplace shift_assignments and
 * legacy gigs are NOT).
 *
 * Downstream attachment contracts (WR-6 — read before extending):
 *  1. Reminders sweep (consumer: map P3-2). The sweep reads
 *     work_records where status='booked' and starts_at within the
 *     reminder horizon — supported by work_records_sweep_idx
 *     (worker_id, status, starts_at). Reminder payload fields:
 *     starts_at, timezone, venue_name, venue_address, dress_code,
 *     requirements, company_name, title. Dedupe keys:
 *     `work_record:reminder:{id}:{offset}` (e.g. 24h, 3h) via
 *     crew_alerts.dedupe_key. Times render in record timezone when set,
 *     else worker timezone — never UTC. The sweep itself is P3-2.
 *  2. Clock attachment (consumer: WR-5, built). clock_in_at/out,
 *     break_minutes, completed_at, completion_source,
 *     hours_confirmed_at live on the record — never timesheets. Future
 *     break events (P4-1) add a child table keyed by work_record_id;
 *     do not pre-create it.
 *  3. Completion → invoice draft (consumer: catalog C3-1). When a
 *     self-mode record reaches status='completed' AND
 *     hours_confirmed_at is set, C3-1's invoice_draft_from_work_record
 *     (p_work_record_id) may create exactly one draft — idempotent per
 *     record; C3-1 owns the unique index on its side. Inputs it may
 *     rely on: clock window or scheduled window (end_estimated flags
 *     the latter), break_minutes, rate_amount/rate_unit,
 *     worker_company_id + company_name, field_sources. Nothing in
 *     worker_invoices; no trigger fires invoicing in Phase 1.
 *  4. Google Calendar sync (consumer: existing push trigger; built via
 *     WR-3 projection). calendar_events is the ONLY Google-facing
 *     surface; work records never write to Google directly. Record
 *     edits propagate record → projection → Google. Google-side edits
 *     do NOT write back to records in Phase 1 (one-way).
 *  5. Briefing (consumer: map P3-2). generate_shift_briefing is
 *     assignment-bound and stays so — do not modify it. A
 *     record-based briefing reads the reminder payload fields (item 1)
 *     plus notes.
 */

export interface ConvertibleOffer {
  id: string;
  worker_id: string;
  parsed?: unknown;
  subject?: string | null;
  sender?: string | null;
  gig_id?: string | null;
}

export interface ConversionResult {
  converted: boolean;
  reason?: string;
  recordId?: string;
  existing?: boolean;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** The WO-2-validated extraction fields, flattened for audit/provenance. */
function validatedFields(parsed: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["is_offer", "role", "company", "call_date", "end_date", "location", "rate", "notes", "parse_issues"]) {
    if (parsed[k] !== undefined) out[k] = parsed[k];
  }
  return out;
}

/** Convert one offer into a work_records row. Idempotent on
 *  gig_offer_id — re-accept, double-fire and retries converge on one
 *  record (depends on WR-1's plain UNIQUE constraint; a partial index
 *  cannot serve as the PostgREST upsert arbiter). */
export async function convertOfferToWorkRecord(
  admin: SupabaseClient,
  offer: ConvertibleOffer,
  opts: {
    decidedBy: "worker" | "preset";
    rule?: { id?: string; name?: string } | null;
    conflictOverride?: boolean;
  },
): Promise<ConversionResult> {
  const parsed = (offer.parsed ?? {}) as Record<string, unknown>;
  const win = offerCallWindow(parsed);
  // Dateless guard — preset path never reaches here (WO-4 parks dateless
  // accepts); this covers the manual path and any future caller.
  if (!win) return { converted: false, reason: "no_call_date" };

  // Extraction-derived fields → field_sources 'extraction'. venue_*,
  // timezone, dress_code, requirements stay null — no source provides
  // them yet; never invent.
  const mapped: Record<string, unknown> = {
    title: str(parsed.role),
    company_name: str(parsed.company),
    location_text: str(parsed.location),
    rate_amount: num(parsed.rate),
    rate_unit: null, // parsed.rate carries no unit — do not assume hour
    notes: str(parsed.notes),
  };
  const fieldSources: Record<string, string> = {};
  for (const [k, v] of Object.entries(mapped)) {
    if (v !== null) fieldSources[k] = "extraction";
  }
  fieldSources.starts_at = "extraction";
  fieldSources.ends_at = "extraction";

  const record = {
    worker_id: offer.worker_id,
    mode: "self",
    source: "email_offer",
    status: "booked",
    gig_offer_id: offer.id,
    // Catalog seam (WR-3 spec): link worker_company_id only when
    // worker_companies exists AND exactly one company normalized_name
    // matches. It does not exist yet (catalog C1-2 pending) — the lookup
    // lands with that migration; conversion never blocks on the catalog
    // and never creates catalog rows from unvalidated email text.
    worker_company_id: null,
    ...mapped,
    starts_at: win.start.toISOString(),
    ends_at: win.end.toISOString(),
    end_estimated: win.endEstimated,
    decided_by: opts.decidedBy,
    matched_rule_id: opts.rule?.id ?? null,
    conflict_override: opts.conflictOverride ?? false,
    field_sources: fieldSources,
    extraction_snapshot: parsed,
  };

  const { data: ins, error } = await admin
    .from("work_records")
    .upsert(record, { onConflict: "gig_offer_id", ignoreDuplicates: true })
    .select("id");
  if (error) {
    console.error(`work_records conversion failed for offer ${offer.id}:`, error.message);
    return { converted: false, reason: error.message };
  }

  const recordId = ins?.[0]?.id ?? null;
  if (!recordId) {
    // Conflict → the record already exists; fetch and report it.
    const { data: existing } = await admin
      .from("work_records").select("id")
      .eq("gig_offer_id", offer.id).maybeSingle();
    if (existing?.id) {
      return { converted: true, existing: true, recordId: existing.id };
    }
    return { converted: false, reason: "upsert_returned_no_row" };
  }

  // Extraction provenance (WR-2): one row per conversion, extractor 'llm'
  // for the Phase 1 pipeline. confidence/evidence stay null until Phase 2.
  const { parse_issues, ...fields } = parsed;
  const { error: exErr } = await admin.from("offer_extractions").insert({
    worker_id: offer.worker_id,
    gig_offer_id: offer.id,
    extractor: "llm",
    fields,
    parse_issues: Array.isArray(parse_issues) ? parse_issues : [],
  });
  if (exErr) console.error(`offer_extractions insert failed for offer ${offer.id}:`, exErr.message);

  return { converted: true, recordId };
}

/** One audit row per preset firing. validated_fields carries only
 *  WO-2-validated extraction fields plus the sender — never raw body
 *  text. Fire-and-log: audit failure must not break the pipeline. */
export async function insertRuleAudit(
  admin: SupabaseClient,
  a: {
    worker_id: string;
    gig_offer_id?: string | null;
    offer_rule_id?: string | null;
    rule_name?: string | null;
    action: "accept" | "decline" | "counter" | "conflict_block" | "needs_review";
    validated_fields: Record<string, unknown>;
    work_record_id?: string | null;
  },
): Promise<void> {
  const { error } = await admin.from("offer_rule_audit").insert({
    worker_id: a.worker_id,
    gig_offer_id: a.gig_offer_id ?? null,
    offer_rule_id: a.offer_rule_id ?? null,
    rule_name: a.rule_name ?? null,
    action: a.action,
    validated_fields: a.validated_fields,
    work_record_id: a.work_record_id ?? null,
  });
  if (error) console.error(`offer_rule_audit insert failed (${a.action}):`, error.message);
}

/** validated_fields payload for audit rows: sender + the validated
 *  extraction object (which already excludes anything WO-2 rejected). */
export function auditValidatedFields(
  offer: { sender?: string | null; subject?: string | null; parsed?: unknown },
): Record<string, unknown> {
  const parsed = (offer.parsed ?? {}) as Record<string, unknown>;
  return {
    sender: offer.sender ?? null,
    subject: offer.subject ?? null,
    ...validatedFields(parsed),
  };
}

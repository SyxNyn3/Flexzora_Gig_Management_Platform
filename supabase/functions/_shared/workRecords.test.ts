import { describe, expect, it } from "vitest";
import { stubDenoEnv } from "../_testkit/load";
import { fakeAdmin } from "../_testkit/fakeAdmin";

/**
 * WR-3 fixtures: offer → work_records conversion is the single accept
 * path. Preset accepts must produce a work_records upsert, ZERO direct
 * calendar_events writes (the projection trigger owns that), an
 * offer_extractions provenance row, and an offer_rule_audit row.
 */

async function loadModules() {
  stubDenoEnv({
    LLM_BASE_URL: "http://llm.test",
    LLM_API_KEY: "k",
    LLM_MODEL: "m",
  });
  const ingest = await import("./offerIngest.ts");
  const wr = await import("./workRecords.ts");
  return { ...ingest, ...wr };
}

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const OFFER = {
  id: "offer-1",
  worker_id: "worker-1",
  subject: "Rhino staging — A1",
  sender: "bookings@rhinostaging.com",
  body_excerpt: "call 7am",
  gig_id: null,
};

const DATED_PARSED = {
  is_offer: true,
  role: "A1",
  company: "Rhino",
  call_date: future(10),
  end_date: null,
  location: "Pier 27",
  rate: 450,
  notes: "bring harness",
  parse_issues: [],
};

describe("convertOfferToWorkRecord", () => {
  it("maps validated fields into a self-mode booked record", async () => {
    const { convertOfferToWorkRecord } = await loadModules();
    const { admin, ops } = fakeAdmin({}, { insertResults: { work_records: [{ id: "wr-1" }] } });
    const res = await convertOfferToWorkRecord(admin as never, { ...OFFER, parsed: DATED_PARSED }, {
      decidedBy: "preset",
      rule: { id: "rule-1", name: "Rhino auto" },
    });

    expect(res).toEqual({ converted: true, recordId: "wr-1" });
    const up = ops.find((o) => o.table === "work_records" && o.op === "upsert");
    expect(up).toBeTruthy();
    const rec = up!.payload as Record<string, unknown>;
    expect(rec.mode).toBe("self");
    expect(rec.source).toBe("email_offer");
    expect(rec.status).toBe("booked");
    expect(rec.gig_offer_id).toBe("offer-1");
    expect(rec.decided_by).toBe("preset");
    expect(rec.matched_rule_id).toBe("rule-1");
    expect(rec.title).toBe("A1");
    expect(rec.company_name).toBe("Rhino");
    expect(rec.location_text).toBe("Pier 27");
    expect(rec.rate_amount).toBe(450);
    expect(rec.rate_unit).toBeNull();
    // +8h estimated end when no end_date — same rule as WO-6.
    const start = new Date(String(rec.starts_at)).getTime();
    const end = new Date(String(rec.ends_at)).getTime();
    expect(end - start).toBe(8 * 3600_000);
    expect(rec.end_estimated).toBe(true);
    const fs = rec.field_sources as Record<string, string>;
    expect(fs.starts_at).toBe("extraction");
    expect(fs.company_name).toBe("extraction");
    expect((rec.extraction_snapshot as Record<string, unknown>).role).toBe("A1");

    // Provenance: one offer_extractions row, extractor 'llm'.
    const ex = ops.find((o) => o.table === "offer_extractions" && o.op === "insert");
    expect(ex).toBeTruthy();
    expect((ex!.payload as Record<string, unknown>).extractor).toBe("llm");
    // No calendar writes — the projection trigger owns that surface.
    expect(ops.filter((o) => o.table === "calendar_events")).toHaveLength(0);
  });

  it("uses a real end_date without the estimated flag", async () => {
    const { convertOfferToWorkRecord } = await loadModules();
    // Same clock base for both ends — two Date.now() calls drift by ms.
    const startMs = Date.now() + 10 * 86_400_000;
    const parsed = {
      ...DATED_PARSED,
      call_date: new Date(startMs).toISOString(),
      end_date: new Date(startMs + 5 * 3600_000).toISOString(),
    };
    const { admin, ops } = fakeAdmin({}, { insertResults: { work_records: [{ id: "wr-2" }] } });
    await convertOfferToWorkRecord(admin as never, { ...OFFER, parsed }, { decidedBy: "worker" });
    const rec = ops.find((o) => o.op === "upsert")!.payload as Record<string, unknown>;
    expect(rec.end_estimated).toBe(false);
    expect(new Date(String(rec.ends_at)).getTime() - new Date(String(rec.starts_at)).getTime())
      .toBe(5 * 3600_000);
  });

  it("refuses dateless offers without writing anything", async () => {
    const { convertOfferToWorkRecord } = await loadModules();
    const { admin, ops } = fakeAdmin({});
    const res = await convertOfferToWorkRecord(admin as never,
      { ...OFFER, parsed: { ...DATED_PARSED, call_date: null } }, { decidedBy: "preset" });
    expect(res).toEqual({ converted: false, reason: "no_call_date" });
    expect(ops).toHaveLength(0);
  });

  it("converges on the existing record for a duplicate offer", async () => {
    const { convertOfferToWorkRecord } = await loadModules();
    // upsert conflict → empty insert result; maybeSingle finds the row.
    const { admin } = fakeAdmin(
      { work_records: [{ id: "wr-existing", gig_offer_id: "offer-1" }] },
      { insertResults: { work_records: [] } },
    );
    const res = await convertOfferToWorkRecord(admin as never, { ...OFFER, parsed: DATED_PARSED },
      { decidedBy: "preset" });
    expect(res).toEqual({ converted: true, existing: true, recordId: "wr-existing" });
  });
});

describe("applyOfferRules → work_records conversion (WR-3)", () => {
  const RULE = {
    id: "rule-1", worker_id: "worker-1", name: "Rhino auto", enabled: true,
    action: "accept", match_sender: "rhinostaging", match_keywords: null,
    require_no_conflict: true, counter_rate: null,
  };

  function fixture(overrides: Record<string, unknown> = {}) {
    return fakeAdmin({
      offer_rules: [RULE],
      gig_offers: [{ ...OFFER, status: "new", parsed: DATED_PARSED, ...overrides }],
      calendar_events: [],
      work_records: [],
    }, { insertResults: { work_records: [{ id: "wr-1" }] } });
  }

  it("preset accept converts to a work record — no direct calendar write", async () => {
    const { applyOfferRules } = await loadModules();
    const { admin, ops } = fixture();
    const res = await applyOfferRules(admin as never, "worker-1", ["offer-1"]);
    expect(res).toEqual({ evaluated: 1, acted: 1 });

    const wrUp = ops.find((o) => o.table === "work_records" && o.op === "upsert");
    expect((wrUp!.payload as Record<string, unknown>).gig_offer_id).toBe("offer-1");
    expect(ops.filter((o) => o.table === "calendar_events")).toHaveLength(0);

    const statusUpd = ops.find((o) => o.table === "gig_offers" && o.op === "update"
      && (o.payload as Record<string, unknown>).status === "converted");
    expect(statusUpd).toBeTruthy();

    const audit = ops.find((o) => o.table === "offer_rule_audit" && o.op === "insert");
    expect(audit).toBeTruthy();
    const a = audit!.payload as Record<string, unknown>;
    expect(a.action).toBe("accept");
    expect(a.work_record_id).toBe("wr-1");
    expect(a.rule_name).toBe("Rhino auto");
    expect((a.validated_fields as Record<string, unknown>).sender).toBe(OFFER.sender);

    const ex = ops.find((o) => o.table === "offer_extractions" && o.op === "insert");
    expect(ex).toBeTruthy();
  });

  it("a booked work_record blocks a conflicting preset accept", async () => {
    const { applyOfferRules } = await loadModules();
    const { admin, ops } = fakeAdmin({
      offer_rules: [RULE],
      gig_offers: [{ ...OFFER, status: "new", parsed: DATED_PARSED }],
      calendar_events: [],
      work_records: [{ id: "wr-busy", status: "booked" }],
    });
    const res = await applyOfferRules(admin as never, "worker-1", ["offer-1"]);
    expect(res.acted).toBe(0);

    const conflictUpd = ops.find((o) => o.table === "gig_offers" && o.op === "update"
      && (o.payload as Record<string, unknown>).status === "conflict");
    expect(conflictUpd).toBeTruthy();
    expect(ops.filter((o) => o.table === "work_records" && o.op === "upsert")).toHaveLength(0);
    const audit = ops.find((o) => o.table === "offer_rule_audit" && o.op === "insert");
    expect((audit!.payload as Record<string, unknown>).action).toBe("conflict_block");
  });

  it("dateless accept parks with a needs_review audit row", async () => {
    const { applyOfferRules } = await loadModules();
    const { admin, ops } = fixture({ parsed: { ...DATED_PARSED, call_date: null } });
    const res = await applyOfferRules(admin as never, "worker-1", ["offer-1"]);
    expect(res.acted).toBe(0);
    const audit = ops.find((o) => o.table === "offer_rule_audit" && o.op === "insert");
    expect((audit!.payload as Record<string, unknown>).action).toBe("needs_review");
    expect(ops.filter((o) => o.table === "work_records")).toHaveLength(0);
  });

  it("decline writes a decline audit row and no work record", async () => {
    const { applyOfferRules } = await loadModules();
    const declineRule = { ...RULE, action: "decline", require_no_conflict: false };
    const { admin, ops } = fakeAdmin({
      offer_rules: [declineRule],
      gig_offers: [{ ...OFFER, status: "new", parsed: DATED_PARSED }],
      calendar_events: [],
      work_records: [],
    });
    const res = await applyOfferRules(admin as never, "worker-1", ["offer-1"]);
    expect(res.acted).toBe(1);
    const audit = ops.find((o) => o.table === "offer_rule_audit" && o.op === "insert");
    expect((audit!.payload as Record<string, unknown>).action).toBe("decline");
    expect(ops.filter((o) => o.table === "work_records" && o.op === "upsert")).toHaveLength(0);
  });
});

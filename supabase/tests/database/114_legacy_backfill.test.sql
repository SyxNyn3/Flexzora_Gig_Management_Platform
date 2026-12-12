-- Regression: backfill_work_records_from_offers (WR-7) — fixture set:
-- accepted+dated, converted+dated with calendar row, accepted+dateless,
-- already-had-record. Verifies mapping, calendar reuse (no duplicate),
-- status flip, skip reporting, and idempotent re-run.
BEGIN;
SELECT plan(18);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'bf-worker@test.local', 'x', '{"full_name":"BF Worker","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f601') AS pid;
GRANT SELECT ON ids TO authenticated;

-- o1: accepted + dated, no calendar event → record + trigger projection.
INSERT INTO gig_offers (id, worker_id, source, external_id, subject, status, parsed)
SELECT '00000000-0000-0000-0000-00000000a501', pid, 'gmail', 'ext-bf1', 'call A', 'accepted',
       '{"is_offer":true,"role":"A1","company":"Rhino","call_date":"2027-01-10T08:00:00Z","rate":450}'::jsonb FROM ids;

-- o2: converted + dated WITH a calendar event carrying auto_rule → reuse.
INSERT INTO gig_offers (id, worker_id, source, external_id, subject, status, parsed)
SELECT '00000000-0000-0000-0000-00000000a502', pid, 'gmail', 'ext-bf2', 'call B', 'converted',
       '{"is_offer":true,"role":"A2","company":"Acme","call_date":"2027-01-12T08:00:00Z","end_date":"2027-01-12T18:00:00Z"}'::jsonb FROM ids;
INSERT INTO calendar_events (id, user_id, title, event_type, start_time, end_time, metadata)
SELECT '00000000-0000-0000-0000-00000000d501', pid, 'old event', 'gig',
       '2027-01-12T08:00:00Z', '2027-01-12T18:00:00Z',
       '{"offer_id":"00000000-0000-0000-0000-00000000a502","auto_rule":"Rhino auto","source":"offer"}'::jsonb FROM ids;

-- o3: accepted + dateless → skipped and reported.
INSERT INTO gig_offers (id, worker_id, source, external_id, subject, status, parsed)
SELECT '00000000-0000-0000-0000-00000000a503', pid, 'gmail', 'ext-bf3', 'call C', 'accepted',
       '{"is_offer":true,"role":"A3"}'::jsonb FROM ids;

-- o4: already has a work record → counted, untouched.
INSERT INTO gig_offers (id, worker_id, source, external_id, subject, status, parsed)
SELECT '00000000-0000-0000-0000-00000000a504', pid, 'gmail', 'ext-bf4', 'call D', 'converted',
       '{"is_offer":true,"call_date":"2027-01-15T08:00:00Z"}'::jsonb FROM ids;
INSERT INTO work_records (worker_id, mode, source, status, gig_offer_id, starts_at, ends_at)
SELECT pid, 'self', 'email_offer', 'booked', '00000000-0000-0000-0000-00000000a504',
       '2027-01-15T08:00:00Z', '2027-01-15T16:00:00Z' FROM ids;

-- Run the backfill.
CREATE TEMP TABLE report ON COMMIT DROP AS
SELECT public.backfill_work_records_from_offers() AS r;

SELECT is((SELECT (r->>'created')::int FROM report), 2, 'two records created');
SELECT is((SELECT (r->>'from_accepted')::int FROM report), 1, 'one from accepted');
SELECT is((SELECT (r->>'from_converted')::int FROM report), 1, 'one from converted');
SELECT is((SELECT (r->>'skipped_dateless')::int FROM report), 1, 'dateless skipped');
SELECT is((SELECT (r->'skipped_ids'->>0)::uuid FROM report), '00000000-0000-0000-0000-00000000a503'::uuid, 'skipped id reported');
SELECT is((SELECT (r->>'already_had_record')::int FROM report), 1, 'already-had-record counted');

-- o1 → record created, offer flipped accepted→converted, trigger projected.
SELECT is(
  (SELECT wr.source FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a501'),
  'legacy_backfill', 'o1 record source is legacy_backfill');
SELECT is(
  (SELECT status FROM gig_offers WHERE id = '00000000-0000-0000-0000-00000000a501'),
  'converted', 'o1 offer flipped to converted');
SELECT is(
  (SELECT wr.decided_by FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a501'),
  'worker', 'o1 decided_by worker (no auto_rule)');
SELECT ok(
  (SELECT wr.calendar_event_id IS NOT NULL FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a501'),
  'o1 got a trigger-projected event');
SELECT is(
  (SELECT wr.end_estimated FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a501'),
  true, 'o1 end_estimated (+8h, no end_date)');

-- o2 → reused the existing event, decided_by preset, no second event.
SELECT is(
  (SELECT wr.calendar_event_id FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a502'),
  '00000000-0000-0000-0000-00000000d501'::uuid, 'o2 reuses existing calendar row');
SELECT is(
  (SELECT wr.decided_by FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a502'),
  'preset', 'o2 decided_by preset (auto_rule present)');
SELECT is(
  (SELECT ce.metadata->>'source' FROM calendar_events ce WHERE ce.id = '00000000-0000-0000-0000-00000000d501'),
  'work_record', 'o2 event metadata stamped');
SELECT is(
  (SELECT count(*)::int FROM calendar_events ce
   JOIN work_records wr ON wr.calendar_event_id = ce.id
   WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a502'),
  1, 'o2 has exactly one calendar event');
SELECT is(
  (SELECT wr.end_estimated FROM work_records wr WHERE wr.gig_offer_id = '00000000-0000-0000-0000-00000000a502'),
  false, 'o2 real end_date → not estimated');

-- o3 dateless → no record.
SELECT is(
  (SELECT count(*)::int FROM work_records WHERE gig_offer_id = '00000000-0000-0000-0000-00000000a503'),
  0, 'dateless offer got no record');

-- Re-run → zero new records.
SELECT is(
  (SELECT (public.backfill_work_records_from_offers()->>'created')::int),
  0, 're-run is a no-op');

SELECT * FROM finish();
ROLLBACK;

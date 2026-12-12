-- Regression: work_records → calendar_events projection trigger +
-- undo_preset_accept RPC (WR-3).
BEGIN;
SELECT plan(16);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f301', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'wr-owner@test.local', 'x', '{"full_name":"WR Owner","role":"worker"}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-00000000f302', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'wr-other@test.local', 'x', '{"full_name":"WR Other","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f301') AS owner_pid,
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f302') AS other_pid;
GRANT SELECT ON ids TO authenticated;

-- Fixture offer (status will flip to 'converted' for the undo path).
INSERT INTO gig_offers (id, worker_id, source, external_id, subject, status)
SELECT '00000000-0000-0000-0000-00000000b301', owner_pid, 'manual', 'ext-wr1', 'projection fixture', 'converted' FROM ids;

-- === Projection trigger ===
-- 1. Insert projects exactly one event and links back.
INSERT INTO work_records (id, worker_id, mode, source, gig_offer_id, decided_by,
                          starts_at, ends_at, title, company_name)
SELECT '00000000-0000-0000-0000-00000000c301', owner_pid, 'self', 'email_offer',
       '00000000-0000-0000-0000-00000000b301', 'preset',
       now() + interval '3 days', now() + interval '3 days 8 hours', 'A1', 'Rhino' FROM ids;

SELECT is(
  (SELECT calendar_event_id IS NOT NULL FROM work_records WHERE id = '00000000-0000-0000-0000-00000000c301'),
  true, 'insert links calendar_event_id');
SELECT is(
  (SELECT count(*)::int FROM calendar_events ce
   JOIN work_records wr ON wr.calendar_event_id = ce.id
   WHERE wr.id = '00000000-0000-0000-0000-00000000c301'),
  1, 'exactly one projection event');
SELECT is(
  (SELECT ce.metadata->>'work_record_id' FROM calendar_events ce
   JOIN work_records wr ON wr.calendar_event_id = ce.id
   WHERE wr.id = '00000000-0000-0000-0000-00000000c301'),
  '00000000-0000-0000-0000-00000000c301', 'event metadata carries work_record_id');

-- 2. Projected-column update syncs the event.
UPDATE work_records SET title = 'A2' WHERE id = '00000000-0000-0000-0000-00000000c301';
SELECT is(
  (SELECT ce.title FROM calendar_events ce
   JOIN work_records wr ON wr.calendar_event_id = ce.id
   WHERE wr.id = '00000000-0000-0000-0000-00000000c301'),
  '🎪 A2 — Rhino', 'title update propagates to event');

-- 3. Non-projected write (clock stamp) does not duplicate/touch.
UPDATE work_records SET clock_in_at = now() WHERE id = '00000000-0000-0000-0000-00000000c301';
SELECT is(
  (SELECT count(*)::int FROM calendar_events ce
   JOIN work_records wr ON wr.calendar_event_id = ce.id
   WHERE wr.id = '00000000-0000-0000-0000-00000000c301'),
  1, 'non-projected update leaves single event');

-- 4. Cancel deletes the projection; FK clears the link.
UPDATE work_records SET status = 'cancelled' WHERE id = '00000000-0000-0000-0000-00000000c301';
SELECT is(
  (SELECT calendar_event_id FROM work_records WHERE id = '00000000-0000-0000-0000-00000000c301'),
  NULL, 'cancel clears calendar_event_id');
SELECT is(
  (SELECT count(*)::int FROM calendar_events WHERE metadata->>'work_record_id' = '00000000-0000-0000-0000-00000000c301'),
  0, 'cancel deletes projection event');

-- 5. Pre-linked insert (WR-7 backfill shape) does NOT grow a second event.
INSERT INTO calendar_events (id, user_id, title, event_type, start_time, end_time)
SELECT '00000000-0000-0000-0000-00000000d301', owner_pid, 'legacy', 'gig',
       now() + interval '5 days', now() + interval '5 days 4 hours' FROM ids;
INSERT INTO work_records (id, worker_id, mode, source, starts_at, ends_at, calendar_event_id)
SELECT '00000000-0000-0000-0000-00000000c302', owner_pid, 'self', 'legacy_backfill',
       now() + interval '5 days', now() + interval '5 days 4 hours',
       '00000000-0000-0000-0000-00000000d301' FROM ids;
SELECT is(
  (SELECT count(*)::int FROM calendar_events WHERE user_id = (SELECT owner_pid FROM ids)
   AND (metadata->>'work_record_id' = '00000000-0000-0000-0000-00000000c302'
        OR id = '00000000-0000-0000-0000-00000000d301')),
  1, 'pre-linked record keeps its single event');

-- 6. Record delete removes the projection.
DELETE FROM work_records WHERE id = '00000000-0000-0000-0000-00000000c302';
SELECT is(
  (SELECT count(*)::int FROM calendar_events WHERE id = '00000000-0000-0000-0000-00000000d301'),
  0, 'record delete removes projection event');

-- === undo_preset_accept ===
-- Fixture: preset-decided future record + audit row + converted offer.
-- Needs its own offer row — gig_offer_id is plain UNIQUE on
-- work_records, and b301 is already linked to the (cancelled) c301.
INSERT INTO gig_offers (id, worker_id, source, external_id, subject, status)
SELECT '00000000-0000-0000-0000-00000000b302', owner_pid, 'manual', 'ext-wr2', 'undo fixture', 'converted' FROM ids;
INSERT INTO work_records (id, worker_id, mode, source, gig_offer_id, decided_by,
                          starts_at, ends_at)
SELECT '00000000-0000-0000-0000-00000000c303', owner_pid, 'self', 'email_offer',
       '00000000-0000-0000-0000-00000000b302', 'preset',
       now() + interval '4 days', now() + interval '4 days 8 hours' FROM ids;
INSERT INTO offer_rule_audit (worker_id, gig_offer_id, rule_name, action, validated_fields, work_record_id)
SELECT owner_pid, '00000000-0000-0000-0000-00000000b302', 'Rhino auto', 'accept', '{}'::jsonb,
       '00000000-0000-0000-0000-00000000c303' FROM ids;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f301","role":"authenticated"}', true);

-- 7. Owner undoes a preset record.
SELECT lives_ok(
  $$SELECT undo_preset_accept('00000000-0000-0000-0000-00000000c303')$$,
  'owner undo succeeds');

RESET ROLE;
SELECT is(
  (SELECT status FROM work_records WHERE id = '00000000-0000-0000-0000-00000000c303'),
  'cancelled', 'undo cancels the record');
SELECT is(
  (SELECT status FROM gig_offers WHERE id = '00000000-0000-0000-0000-00000000b302'),
  'new', 'undo returns offer to new');
SELECT isnt(
  (SELECT undone_at FROM offer_rule_audit WHERE work_record_id = '00000000-0000-0000-0000-00000000c303'),
  NULL, 'undo stamps audit undone_at');

-- 8. Worker-decided record cannot be undone via this RPC.
INSERT INTO work_records (id, worker_id, mode, source, decided_by, starts_at, ends_at)
SELECT '00000000-0000-0000-0000-00000000c304', owner_pid, 'self', 'manual', 'worker',
       now() + interval '6 days', now() + interval '6 days 4 hours' FROM ids;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f301","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT undo_preset_accept('00000000-0000-0000-0000-00000000c304')$$,
  '22023', NULL, 'worker-decided record rejected');

-- 9. Past-start record cannot be undone.
RESET ROLE;
INSERT INTO work_records (id, worker_id, mode, source, decided_by, starts_at, ends_at)
SELECT '00000000-0000-0000-0000-00000000c305', owner_pid, 'self', 'email_offer', 'preset',
       now() - interval '1 day', now() - interval '1 day' + interval '8 hours' FROM ids;
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  $$SELECT undo_preset_accept('00000000-0000-0000-0000-00000000c305')$$,
  '22023', NULL, 'past-start record rejected');

-- 10. Non-owner cannot undo.
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f302","role":"authenticated"}', true);
SELECT throws_ok(
  $$SELECT undo_preset_accept('00000000-0000-0000-0000-00000000c304')$$,
  '42501', NULL, 'non-owner rejected');

SELECT * FROM finish();
ROLLBACK;

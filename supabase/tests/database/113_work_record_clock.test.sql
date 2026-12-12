-- Regression: self-mode clock + completion RPCs on work_records (WR-5).
-- Owner-only, self-mode only, negative-hours rejection at RPC + CHECK.
BEGIN;
SELECT plan(23);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f501', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'clk-owner@test.local', 'x', '{"full_name":"Clk Owner","role":"worker"}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-00000000f502', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'clk-other@test.local', 'x', '{"full_name":"Clk Other","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f501') AS owner_pid,
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f502') AS other_pid;
GRANT SELECT ON ids TO authenticated;

-- Fixture records (all starts in the future except where noted).
INSERT INTO work_records (id, worker_id, mode, source, status, starts_at, ends_at) VALUES
  ('00000000-0000-0000-0000-00000000e501', (SELECT owner_pid FROM ids), 'self', 'email_offer', 'booked', now() + interval '2 days', now() + interval '2 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e502', (SELECT owner_pid FROM ids), 'self', 'email_offer', 'booked', now() + interval '3 days', now() + interval '3 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e503', (SELECT owner_pid FROM ids), 'self', 'email_offer', 'cancelled', now() + interval '4 days', now() + interval '4 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e504', (SELECT owner_pid FROM ids), 'self', 'email_offer', 'booked', now() + interval '5 days', now() + interval '5 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e505', (SELECT owner_pid FROM ids), 'company', 'platform', 'booked', now() + interval '6 days', now() + interval '6 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e506', (SELECT other_pid FROM ids), 'self', 'email_offer', 'booked', now() + interval '7 days', now() + interval '7 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e507', (SELECT owner_pid FROM ids), 'self', 'email_offer', 'booked', now() + interval '8 days', now() + interval '8 days 8 hours'),
  ('00000000-0000-0000-0000-00000000e508', (SELECT owner_pid FROM ids), 'self', 'manual', 'booked', now() + interval '9 days', now() + interval '9 days 8 hours');

-- e507 gets a future clock_in for the negative-hours fixture.
UPDATE work_records SET clock_in_at = now() + interval '1 day'
  WHERE id = '00000000-0000-0000-0000-00000000e507';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f501","role":"authenticated"}', true);

-- === Happy path: clock in → out → completed ===
SELECT lives_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e501','in')$$, 'clock in succeeds');

-- now() is the transaction timestamp, so clock_in_at and the clock-out's
-- now() would be identical and the RPC's negative-hours guard would
-- reject the happy path. Backdate clock_in as the table owner.
RESET ROLE;
UPDATE work_records SET clock_in_at = now() - interval '1 hour'
  WHERE id = '00000000-0000-0000-0000-00000000e501';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f501","role":"authenticated"}', true);

SELECT lives_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e501','out')$$, 'clock out succeeds');

RESET ROLE;
SELECT is(
  (SELECT status FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e501'),
  'completed', 'clock-out completes the record');
SELECT is(
  (SELECT completion_source FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e501'),
  'clock_out', 'completion_source is clock_out');
SELECT ok(
  (SELECT clock_out_at > clock_in_at FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e501'),
  'clock_out_at > clock_in_at');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f501","role":"authenticated"}', true);

-- === Rejections (all 22023 except ownership) ===
SELECT lives_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e502','in')$$, 'first clock-in on e502');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e502','in')$$, '22023', NULL, 'double clock-in rejected');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e504','out')$$, '22023', NULL, 'clock-out without clock-in rejected');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e503','in')$$, '22023', NULL, 'cancelled record rejected');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e501','in')$$, '22023', NULL, 'completed record rejected');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e505','in')$$, '22023', NULL, 'company-mode record rejected');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e507','out')$$, '22023', NULL, 'future clock-in → clock-out rejected (negative hours)');
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e501','sideways')$$, '22023', NULL, 'bad kind rejected');

-- Non-owner: switch claims to the other worker, try the owner's record.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f502","role":"authenticated"}', true);
SELECT throws_ok($$SELECT clock_work_record('00000000-0000-0000-0000-00000000e502','out')$$, '42501', NULL, 'non-owner clock rejected');

RESET ROLE;
-- Table CHECK backstop: direct write bypassing the RPC still can't
-- produce clock_out_at <= clock_in_at.
SELECT throws_ok(
  $$UPDATE work_records SET clock_out_at = clock_in_at
    WHERE id = '00000000-0000-0000-0000-00000000e502'$$,
  '23514', NULL, 'table CHECK rejects clock_out_at = clock_in_at');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f501","role":"authenticated"}', true);

-- === Mark-complete without clock events ===
SELECT lives_ok($$SELECT complete_work_record('00000000-0000-0000-0000-00000000e508', 30)$$, 'mark-complete succeeds');
RESET ROLE;
SELECT is(
  (SELECT completion_source FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e508'),
  'worker_marked', 'completion_source is worker_marked');
SELECT is(
  (SELECT break_minutes FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e508'),
  30, 'break minutes recorded');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f501","role":"authenticated"}', true);

-- === Confirm hours ===
SELECT lives_ok($$SELECT confirm_work_record_hours('00000000-0000-0000-0000-00000000e508')$$, 'confirm hours succeeds');
SELECT throws_ok($$SELECT confirm_work_record_hours('00000000-0000-0000-0000-00000000e502')$$, '22023', NULL, 'confirm on booked (not completed) rejected');

RESET ROLE;
SELECT isnt(
  (SELECT hours_confirmed_at FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e508'),
  NULL, 'hours_confirmed_at stamped');

SET LOCAL ROLE authenticated;
SELECT lives_ok($$SELECT confirm_work_record_hours('00000000-0000-0000-0000-00000000e508', 45)$$, 're-confirm idempotent, updates break');

RESET ROLE;
SELECT is(
  (SELECT break_minutes FROM work_records WHERE id = '00000000-0000-0000-0000-00000000e508'),
  45, 're-confirm updates break minutes');

SELECT * FROM finish();
ROLLBACK;

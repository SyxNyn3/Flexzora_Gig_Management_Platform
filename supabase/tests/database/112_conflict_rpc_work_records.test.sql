-- Regression: worker_conflicts / worker_travel_conflicts see booked
-- work_records (WR-3b) — a booked self-mode gig blocks marketplace
-- matching just like a confirmed shift does.
BEGIN;
SELECT plan(6);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f401', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'cf-worker@test.local', 'x', '{"full_name":"CF Worker","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f401') AS pid;
GRANT SELECT ON ids TO authenticated;

-- Booked record overlapping the probe window.
INSERT INTO work_records (worker_id, mode, source, status, starts_at, ends_at)
SELECT pid, 'self', 'email_offer', 'booked',
       now() + interval '10 days', now() + interval '10 days 8 hours' FROM ids;

-- Probe window sits inside the booked window.
CREATE TEMP TABLE win ON COMMIT DROP AS
SELECT now() + interval '10 days 2 hours' AS s,
       now() + interval '10 days 6 hours' AS e;

-- 1. worker_conflicts: hard conflict from the booked record.
SELECT is(
  (SELECT hard_conflict FROM worker_conflicts(
     (SELECT array_agg(pid) FROM ids), (SELECT s FROM win), (SELECT e FROM win))),
  true, 'booked work_record → hard_conflict');

-- 2. worker_travel_conflicts agrees.
SELECT is(
  (SELECT hard_conflict FROM worker_travel_conflicts(
     (SELECT array_agg(pid) FROM ids), (SELECT s FROM win), (SELECT e FROM win))),
  true, 'booked work_record → travel hard_conflict');

-- 3. Non-overlapping window → no conflict.
SELECT is(
  (SELECT hard_conflict FROM worker_conflicts(
     (SELECT array_agg(pid) FROM ids),
     now() + interval '20 days', now() + interval '20 days 4 hours')),
  false, 'non-overlapping window → no conflict');

-- 4. Cancelled record frees the window.
UPDATE work_records SET status = 'cancelled'
  WHERE worker_id = (SELECT pid FROM ids);
SELECT is(
  (SELECT hard_conflict FROM worker_conflicts(
     (SELECT array_agg(pid) FROM ids), (SELECT s FROM win), (SELECT e FROM win))),
  false, 'cancelled record → no conflict');

-- 5. Buffer conflict: window just outside the record still trips the
--    default 60-minute buffer.
UPDATE work_records SET status = 'booked'
  WHERE worker_id = (SELECT pid FROM ids);
SELECT is(
  (SELECT buffer_conflict FROM worker_conflicts(
     (SELECT array_agg(pid) FROM ids),
     now() + interval '10 days 8 hours 30 minutes',
     now() + interval '10 days 12 hours')),
  true, 'booked record inside buffer window → buffer_conflict');

-- 6. Adjacency is NOT a conflict (strict inequalities, same as shifts).
SELECT is(
  (SELECT hard_conflict FROM worker_conflicts(
     (SELECT array_agg(pid) FROM ids),
     now() + interval '10 days 8 hours',
     now() + interval '10 days 12 hours', 0)),
  false, 'back-to-back window → no hard conflict');

SELECT * FROM finish();
ROLLBACK;

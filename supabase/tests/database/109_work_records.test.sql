-- Regression: work_records (WR-1) — owner-only RLS, mode/approval CHECK,
-- plain-UNIQUE NULL semantics on gig_offer_id, clock-window CHECK, and the
-- USD-only schema comment.
BEGIN;
SELECT plan(14);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f101', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'wr-owner@test.local', 'x', '{"full_name":"WR Owner","role":"worker"}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-00000000f102', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'wr-other@test.local', 'x', '{"full_name":"WR Other","role":"worker"}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-00000000f103', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'wr-member@test.local', 'x', '{"full_name":"WR Member","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f101') AS owner_pid,
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f102') AS other_pid,
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f103') AS member_pid;
GRANT SELECT ON ids TO authenticated;

-- Fixtures as postgres (RLS bypassed): a company the member belongs to,
-- and a gig_offers row for the conversion-idempotency tests.
INSERT INTO companies (id, name, created_by)
SELECT '00000000-0000-0000-0000-00000000c109', 'WR Records Co', owner_pid FROM ids;
INSERT INTO company_members (company_id, profile_id, member_role)
SELECT '00000000-0000-0000-0000-00000000c109', member_pid, 'staff' FROM ids;
INSERT INTO gig_offers (id, worker_id, source, external_id, subject)
SELECT '00000000-0000-0000-0000-00000000a109', owner_pid, 'manual', 'ext-wr1', 'fixture offer' FROM ids;

-- USD-only schema comment is part of the spec.
SELECT ok(
  obj_description('public.work_records'::regclass) LIKE '%USD only for beta%',
  'work_records comment states USD-only / no currency field');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f101","role":"authenticated"}', true);

-- Owner CRUD.
SELECT lives_ok(
  $$INSERT INTO work_records (worker_id, source, title, starts_at, ends_at)
    SELECT owner_pid, 'email_offer', 'A1 — Rhino', '2027-03-01 08:00+00', '2027-03-01 16:00+00' FROM ids$$,
  'owner can insert a self-mode record');
SELECT is(
  (SELECT count(*)::int FROM work_records WHERE worker_id = (SELECT owner_pid FROM ids)),
  1, 'owner reads own record');
SELECT lives_ok(
  $$UPDATE work_records SET notes = 'call sheet in email'
    WHERE worker_id = (SELECT owner_pid FROM ids)$$,
  'owner can update own record');

-- Self mode must not carry approval states.
SELECT throws_ok(
  $$INSERT INTO work_records (worker_id, mode, source, approval_status, starts_at, ends_at)
    SELECT owner_pid, 'self', 'manual', 'pending', '2027-03-02 08:00+00', '2027-03-02 16:00+00' FROM ids$$,
  '23514', NULL, 'self-mode record with approval_status is rejected');

-- ends_at must be strictly after starts_at.
SELECT throws_ok(
  $$INSERT INTO work_records (worker_id, source, starts_at, ends_at)
    SELECT owner_pid, 'manual', '2027-03-03 16:00+00', '2027-03-03 08:00+00' FROM ids$$,
  '23514', NULL, 'ends_at <= starts_at is rejected');

-- gig_offer_id uniqueness: first link ok, second rejected.
SELECT lives_ok(
  $$INSERT INTO work_records (worker_id, source, gig_offer_id, starts_at, ends_at)
    SELECT owner_pid, 'email_offer', '00000000-0000-0000-0000-00000000a109',
           '2027-03-04 08:00+00', '2027-03-04 16:00+00' FROM ids$$,
  'record linked to a gig offer inserts');
SELECT throws_ok(
  $$INSERT INTO work_records (worker_id, source, gig_offer_id, starts_at, ends_at)
    SELECT owner_pid, 'email_offer', '00000000-0000-0000-0000-00000000a109',
           '2027-03-05 08:00+00', '2027-03-05 16:00+00' FROM ids$$,
  '23505', NULL, 'second record with same gig_offer_id is rejected');

-- Plain UNIQUE NULL semantics: multiple NULL gig_offer_id rows coexist.
SELECT lives_ok(
  $$INSERT INTO work_records (worker_id, source, starts_at, ends_at)
    SELECT owner_pid, 'manual', '2027-03-06 08:00+00', '2027-03-06 16:00+00' FROM ids$$,
  'second NULL gig_offer_id record inserts cleanly');

-- Clock window CHECK: clock_out_at <= clock_in_at impossible even direct.
SELECT lives_ok(
  $$INSERT INTO work_records (worker_id, source, starts_at, ends_at)
    SELECT owner_pid, 'manual', '2027-03-07 08:00+00', '2027-03-07 16:00+00' FROM ids$$,
  'record for clock CHECK fixture inserts');
SELECT throws_ok(
  $$UPDATE work_records SET clock_in_at = now() + interval '1 hour', clock_out_at = now()
    WHERE worker_id = (SELECT owner_pid FROM ids) AND title IS NULL
      AND starts_at = '2027-03-07 08:00+00'$$,
  '23514', NULL, 'clock_out_at <= clock_in_at rejected by table CHECK');

-- Company-mode record may carry approval_status (WR-8 territory, schema-ready).
SELECT lives_ok(
  $$INSERT INTO work_records (worker_id, mode, source, approval_status, starts_at, ends_at)
    SELECT owner_pid, 'company', 'platform', 'pending', '2027-03-08 08:00+00', '2027-03-08 16:00+00' FROM ids$$,
  'company-mode record with approval_status inserts');

-- Bystander worker reads zero rows.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f102","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM work_records),
  0, 'unrelated worker reads zero rows');

-- Company member (same company as owner) also reads zero — including the
-- mode='company' fixture row; company visibility is WR-8 territory.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f103","role":"authenticated"}', true);
SELECT is(
  (SELECT count(*)::int FROM work_records),
  0, 'company member reads zero rows (company-mode included)');

SELECT * FROM finish();
ROLLBACK;

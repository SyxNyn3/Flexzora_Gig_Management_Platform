-- Regression: offer_rule_audit + offer_extractions (WR-2) — owner-only
-- reads, no authenticated writes, validated_fields round-trips.
BEGIN;
SELECT plan(8);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f201', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'audit-owner@test.local', 'x', '{"full_name":"Audit Owner","role":"worker"}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-00000000f202', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'audit-other@test.local', 'x', '{"full_name":"Audit Other","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f201') AS owner_pid,
  (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f202') AS other_pid;
GRANT SELECT ON ids TO authenticated;

-- Fixture rows as postgres (service-role equivalent).
INSERT INTO gig_offers (id, worker_id, source, external_id, subject)
SELECT '00000000-0000-0000-0000-00000000a201', owner_pid, 'manual', 'ext-a1', 'audit fixture' FROM ids;
INSERT INTO offer_rule_audit (worker_id, gig_offer_id, rule_name, action, validated_fields)
SELECT owner_pid, '00000000-0000-0000-0000-00000000a201', 'Rhino auto-accept', 'accept',
       '{"role":"A1","company":"Rhino","call_date":"2027-03-01T08:00:00Z","rate":450}'::jsonb FROM ids;
INSERT INTO offer_extractions (worker_id, gig_offer_id, extractor, fields, parse_issues)
SELECT owner_pid, '00000000-0000-0000-0000-00000000a201', 'llm',
       '{"role":"A1","rate":450}'::jsonb, '{rate_unit}' FROM ids;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f201","role":"authenticated"}', true);

-- Owner reads own rows; validated_fields round-trips unchanged.
SELECT is(
  (SELECT count(*)::int FROM offer_rule_audit WHERE worker_id = (SELECT owner_pid FROM ids)),
  1, 'owner reads own audit row');
SELECT is(
  (SELECT validated_fields->>'rate' FROM offer_rule_audit WHERE worker_id = (SELECT owner_pid FROM ids)),
  '450', 'validated_fields round-trips unchanged');
SELECT is(
  (SELECT count(*)::int FROM offer_extractions WHERE worker_id = (SELECT owner_pid FROM ids)),
  1, 'owner reads own extraction row');
SELECT is(
  (SELECT parse_issues[1] FROM offer_extractions WHERE worker_id = (SELECT owner_pid FROM ids)),
  'rate_unit', 'parse_issues stored');

-- No authenticated writes: RLS has no INSERT policy on either table.
SELECT throws_ok(
  $$INSERT INTO offer_rule_audit (worker_id, action, validated_fields)
    SELECT owner_pid, 'accept', '{}'::jsonb FROM ids$$,
  '42501', NULL, 'authenticated insert into offer_rule_audit rejected');
SELECT throws_ok(
  $$INSERT INTO offer_extractions (worker_id, gig_offer_id, extractor, fields)
    SELECT owner_pid, '00000000-0000-0000-0000-00000000a201', 'llm', '{}'::jsonb FROM ids$$,
  '42501', NULL, 'authenticated insert into offer_extractions rejected');

-- Bystander reads zero.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f202","role":"authenticated"}', true);
SELECT is((SELECT count(*)::int FROM offer_rule_audit), 0, 'bystander reads zero audit rows');
SELECT is((SELECT count(*)::int FROM offer_extractions), 0, 'bystander reads zero extraction rows');

SELECT * FROM finish();
ROLLBACK;

-- Regression: offer_rules catch-all CHECK (WO-3). A rule with empty
-- match_sender AND empty match_keywords matched every offer — the CHECK
-- makes that impossible at the DB layer (the UI blocks it earlier).
BEGIN;
SELECT plan(5);

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
VALUES
  ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'rules-worker@test.local', 'x', '{"full_name":"Rules Worker","role":"worker"}'::jsonb, now(), now());

CREATE TEMP TABLE ids ON COMMIT DROP AS
SELECT (SELECT id FROM profiles WHERE user_id = '00000000-0000-0000-0000-00000000f001') AS worker_pid;
GRANT SELECT ON ids TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f001","role":"authenticated"}', true);

-- Catch-all: no sender, no keywords → rejected.
SELECT throws_ok(
  $$INSERT INTO offer_rules (worker_id, name, action)
    SELECT worker_pid, 'match everything', 'accept' FROM ids$$,
  '23514', NULL,
  'rule with empty sender and empty keywords is rejected');

-- Whitespace-only sender is still empty after btrim → rejected.
SELECT throws_ok(
  $$INSERT INTO offer_rules (worker_id, name, match_sender, action)
    SELECT worker_pid, 'blank sender', '   ', 'accept' FROM ids$$,
  '23514', NULL,
  'whitespace-only sender counts as empty');

-- Sender-only rule → allowed.
SELECT lives_ok(
  $$INSERT INTO offer_rules (worker_id, name, match_sender, action)
    SELECT worker_pid, 'rhino only', 'rhino', 'accept' FROM ids$$,
  'sender-only rule is allowed');

-- Keyword-only rule → allowed.
SELECT lives_ok(
  $$INSERT INTO offer_rules (worker_id, name, match_keywords, action)
    SELECT worker_pid, 'load-in keyword', '{load-in,call time}', 'decline' FROM ids$$,
  'keyword-only rule is allowed');

-- Both set → allowed.
SELECT lives_ok(
  $$INSERT INTO offer_rules (worker_id, name, match_sender, match_keywords, action)
    SELECT worker_pid, 'rhino load-in', 'rhino', '{load-in}', 'counter' FROM ids$$,
  'sender+keyword rule is allowed');

SELECT * FROM finish();
ROLLBACK;

-- Per-worker token for the gmail-ingest bridge (Apps Script → edge fn).
-- The token IS the credential: unguessable uuid, shown only to the
-- worker on their own Offers page (RLS scopes profiles reads to self).
-- Regenerating it revokes a leaked bridge without touching the account.

alter table public.profiles
  add column if not exists gmail_ingest_token uuid not null default gen_random_uuid();

-- Background Google Calendar sync: pg_cron sweep that asks the
-- google-connect edge function to push upcoming events for every
-- connected user, plus per-connection health columns the function
-- writes back so the Integrations UI can show sync freshness.
--
-- Follows the send_alert_sms_digests pattern: a SECURITY DEFINER
-- dispatcher reads internal_config + Vault and fires pg_net; the
-- edge function does the real work.

alter table public.google_connections
  add column if not exists last_sync_at timestamptz,
  add column if not exists last_sync_error text;

create or replace function public.google_sync_all_users()
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  fn_url text := internal_config_get('google_fn_url');
  secret text := internal_secret_get('push_internal_secret');
begin
  if fn_url is null or fn_url = '' or secret is null or secret = '' then
    return;
  end if;

  perform net.http_post(
    url := fn_url,
    body := jsonb_build_object('action', 'sync-all'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Push-Secret', secret
    )
  );
end;
$$;

revoke all on function public.google_sync_all_users() from public, anon, authenticated;

-- Every 30 minutes — same cadence family as alert-sms-digest.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed — google-sync-all schedule skipped';
    return;
  end if;
  begin
    perform cron.unschedule('google-sync-all');
  exception when others then
    null; -- job doesn't exist yet
  end;
  perform cron.schedule('google-sync-all', '*/30 * * * *', 'select public.google_sync_all_users()');
end $$;

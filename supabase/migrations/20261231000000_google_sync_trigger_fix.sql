-- Fix the calendar_events → Google sync trigger in two ways:
--
-- 1. The webhook payload never included `action`, so google-connect
--    defaulted to 'start' and rejected every ping. Add
--    'action'='sync-event' to the body.
--
-- 2. Deletes never propagated: google_event_links.flexzora_event_id is
--    ON DELETE CASCADE, and Postgres fires internal RI triggers before
--    user AFTER DELETE triggers — so by the time the edge function ran,
--    the link row (and its google_event_id) was already gone and
--    deleteGoogleEvent found nothing to delete remotely.
--
--    Fix: split deletes into a BEFORE DELETE trigger. BEFORE triggers
--    run before the cascade, so the function can still read the link
--    row and ships google_event_id in the payload; the edge function
--    then deletes the remote event directly without needing the link.

create or replace function public.notify_google_event_sync()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  fn_url text := internal_config_get('google_fn_url');
  secret text := internal_secret_get('push_internal_secret');
  uid uuid;
  eid uuid;
  op text;
begin
  if fn_url is null or fn_url = '' or secret is null or secret = '' then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    uid := old.user_id; eid := old.id; op := 'delete';
  else
    uid := new.user_id; eid := new.id; op := 'upsert';
  end if;

  -- Only users with a Google connection have anything to push to; the
  -- function re-checks anyway, this just avoids noise.
  if not exists (select 1 from public.google_connections gc where gc.user_id = uid) then
    return coalesce(new, old);
  end if;

  perform net.http_post(
    url := fn_url,
    body := jsonb_build_object('action', 'sync-event', 'user_id', uid, 'event_id', eid, 'op', op),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Push-Secret', secret
    )
  );
  return coalesce(new, old);
end;
$$;

revoke all on function public.notify_google_event_sync() from public, anon, authenticated;

-- Upserts only — deletes get their own BEFORE trigger below.
drop trigger if exists calendar_events_google_sync on public.calendar_events;
create trigger calendar_events_google_sync
  after insert or update on public.calendar_events
  for each row execute function public.notify_google_event_sync();

-- BEFORE DELETE so the google_event_links row still exists when we read
-- it (the FK cascade fires after BEFORE triggers). The edge function
-- uses the supplied google_event_id directly.
create or replace function public.notify_google_event_sync_delete()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  fn_url text := internal_config_get('google_fn_url');
  secret text := internal_secret_get('push_internal_secret');
  gid text;
begin
  if fn_url is null or fn_url = '' or secret is null or secret = '' then
    return old;
  end if;

  if not exists (select 1 from public.google_connections gc where gc.user_id = old.user_id) then
    return old;
  end if;

  select l.google_event_id into gid
    from public.google_event_links l
   where l.user_id = old.user_id and l.flexzora_event_id = old.id;

  perform net.http_post(
    url := fn_url,
    body := jsonb_build_object(
      'action', 'sync-event',
      'user_id', old.user_id,
      'event_id', old.id,
      'op', 'delete',
      'google_event_id', gid
    ),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Push-Secret', secret
    )
  );
  return old;
end;
$$;

revoke all on function public.notify_google_event_sync_delete() from public, anon, authenticated;

drop trigger if exists calendar_events_google_sync_delete on public.calendar_events;
create trigger calendar_events_google_sync_delete
  before delete on public.calendar_events
  for each row execute function public.notify_google_event_sync_delete();

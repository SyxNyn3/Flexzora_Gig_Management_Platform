-- Offer board expiry sweep: 'new' offers whose call date has passed (or
-- that have sat undecided for 30 days) flip to 'expired' so the board
-- only shows actionable work. Runs daily via pg_cron.

create or replace function public.expire_stale_gig_offers()
returns integer
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  n integer;
begin
  -- Regex-guard the cast: a malformed call_date string must not throw
  -- and kill the whole sweep — it falls back to the 30-day age rule.
  update public.gig_offers
     set status = 'expired', updated_at = now()
   where status = 'new'
     and coalesce(
           case when parsed ->> 'call_date' ~ '^\d{4}-\d{2}-\d{2}'
                then (parsed ->> 'call_date')::timestamptz end,
           created_at + interval '30 days'
         ) < now();
  get diagnostics n = row_count;
  return n;
exception when others then
  -- A malformed call_date in parsed must not kill the sweep.
  update public.gig_offers
     set status = 'expired', updated_at = now()
   where status = 'new'
     and created_at + interval '30 days' < now();
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.expire_stale_gig_offers() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed — offer-expiry schedule skipped';
    return;
  end if;
  begin
    perform cron.unschedule('offer-expiry');
  exception when others then
    null;
  end;
  perform cron.schedule('offer-expiry', '15 6 * * *', 'select public.expire_stale_gig_offers()');
end $$;

-- WR-5: self-mode clock + completion on work_records.
--
-- The marketplace clock (validate_clock_event + timesheets) is
-- assignment-bound with venue geofences and company approval — wrong
-- shape for a solo crew member's own booking. Self-mode clock lives on
-- the record instead. All three RPCs are SECURITY DEFINER, owner-checked,
-- self-mode only (mode='company' records clock on timesheets when WR-8
-- lands). No geofence, no time window — the worker's own record.
--
-- lat/lng params are accepted and DISCARDED: GPS evidence is a later,
-- consent-gated decision (open decision 3). Nothing stores location.
--
-- Defense in depth: clock-out rejects now() <= clock_in_at here AND
-- WR-1's table CHECK (clock_out_at > clock_in_at) backstops direct
-- writes. Neither substitutes for the other.

create or replace function public.clock_work_record(
  p_id uuid,
  p_kind text,
  p_lat double precision default null,
  p_lng double precision default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_rec public.work_records%rowtype;
begin
  -- lat/lng intentionally unused — accepted for forward compatibility,
  -- discarded per WR-5 (no location storage).
  select * into v_rec from public.work_records where id = p_id;
  if not found then
    raise exception 'work record not found' using errcode = 'P0002';
  end if;
  if v_rec.worker_id is distinct from public.current_profile_id() then
    raise exception 'not your work record' using errcode = '42501';
  end if;
  if v_rec.mode is distinct from 'self' then
    raise exception 'company-mode records clock on timesheets' using errcode = '22023';
  end if;
  if v_rec.status is distinct from 'booked' then
    raise exception 'record is not booked' using errcode = '22023';
  end if;

  if p_kind = 'in' then
    if v_rec.clock_in_at is not null then
      raise exception 'already clocked in' using errcode = '22023';
    end if;
    update public.work_records set clock_in_at = now(), updated_at = now()
      where id = p_id;
    return jsonb_build_object('ok', true, 'kind', 'in', 'clock_in_at', now());
  elsif p_kind = 'out' then
    if v_rec.clock_in_at is null then
      raise exception 'clock out requires a clock-in first' using errcode = '22023';
    end if;
    if v_rec.clock_out_at is not null then
      raise exception 'already clocked out' using errcode = '22023';
    end if;
    -- Reject zero/negative-duration windows: clock skew, double-tap, or
    -- a future-stamped clock-in must not produce negative hours.
    if now() <= v_rec.clock_in_at then
      raise exception 'clock-out must be after clock-in' using errcode = '22023';
    end if;
    update public.work_records set
      clock_out_at = now(),
      status = 'completed',
      completed_at = now(),
      completion_source = 'clock_out',
      updated_at = now()
    where id = p_id;
    return jsonb_build_object('ok', true, 'kind', 'out', 'clock_out_at', now());
  else
    raise exception 'kind must be in or out' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.clock_work_record(uuid, text, double precision, double precision) from public, anon;
grant execute on function public.clock_work_record(uuid, text, double precision, double precision) to authenticated;

-- Worker marks the record complete without clock events. Optional
-- break_minutes recorded here; break events/lunch policy are P4-1/P4-2.
create or replace function public.complete_work_record(
  p_id uuid,
  p_break_minutes integer default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_rec public.work_records%rowtype;
begin
  select * into v_rec from public.work_records where id = p_id;
  if not found then
    raise exception 'work record not found' using errcode = 'P0002';
  end if;
  if v_rec.worker_id is distinct from public.current_profile_id() then
    raise exception 'not your work record' using errcode = '42501';
  end if;
  if v_rec.mode is distinct from 'self' then
    raise exception 'company-mode records complete on timesheets' using errcode = '22023';
  end if;
  if v_rec.status is distinct from 'booked' then
    raise exception 'record is not booked' using errcode = '22023';
  end if;
  update public.work_records set
    status = 'completed',
    completed_at = now(),
    completion_source = 'worker_marked',
    break_minutes = coalesce(p_break_minutes, break_minutes),
    updated_at = now()
  where id = p_id;
  return jsonb_build_object('ok', true, 'status', 'completed');
end;
$$;

revoke all on function public.complete_work_record(uuid, integer) from public, anon;
grant execute on function public.complete_work_record(uuid, integer) to authenticated;

-- Self-mode analogue of timesheet approval: stamps hours_confirmed_at,
-- the C3-1 invoicing trigger input (WR-6 contract: completed AND
-- hours_confirmed_at set → invoice draft may fire). Re-confirm is
-- idempotent — re-stamps and may update break minutes, never errors.
create or replace function public.confirm_work_record_hours(
  p_id uuid,
  p_break_minutes integer default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_rec public.work_records%rowtype;
begin
  select * into v_rec from public.work_records where id = p_id;
  if not found then
    raise exception 'work record not found' using errcode = 'P0002';
  end if;
  if v_rec.worker_id is distinct from public.current_profile_id() then
    raise exception 'not your work record' using errcode = '42501';
  end if;
  if v_rec.mode is distinct from 'self' then
    raise exception 'company-mode records confirm on timesheets' using errcode = '22023';
  end if;
  if v_rec.status is distinct from 'completed' then
    raise exception 'only completed records can confirm hours' using errcode = '22023';
  end if;
  update public.work_records set
    hours_confirmed_at = now(),
    break_minutes = coalesce(p_break_minutes, break_minutes),
    updated_at = now()
  where id = p_id;
  return jsonb_build_object('ok', true, 'hours_confirmed_at', now());
end;
$$;

revoke all on function public.confirm_work_record_hours(uuid, integer) from public, anon;
grant execute on function public.confirm_work_record_hours(uuid, integer) to authenticated;

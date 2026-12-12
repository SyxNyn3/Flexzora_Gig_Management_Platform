-- WR-3: undo_preset_accept — the escape hatch for a bad auto-decision.
--
-- A preset-accepted offer that turned out wrong (wrong date, duplicate,
-- worker changed their mind) gets a one-call undo: the work record is
-- cancelled (projection trigger removes the calendar event and Google
-- propagates the delete), the offer returns to 'new' so it can be
-- re-decided, and the firing audit row is stamped undone_at.
--
-- Guards (all required): caller owns the record, the record was
-- preset-decided (worker-decided records are the worker's own call —
-- they cancel the record directly), status is still 'booked' (no
-- undoing completed/cancelled work), and the call hasn't started yet.

create or replace function public.undo_preset_accept(p_work_record_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_rec public.work_records%rowtype;
begin
  select * into v_rec from public.work_records where id = p_work_record_id;
  if not found then
    raise exception 'work record not found' using errcode = 'P0002';
  end if;
  if v_rec.worker_id is distinct from public.current_profile_id() then
    raise exception 'not your work record' using errcode = '42501';
  end if;
  if v_rec.decided_by is distinct from 'preset' then
    raise exception 'only preset-created records can be undone here' using errcode = '22023';
  end if;
  if v_rec.status is distinct from 'booked' then
    raise exception 'record is not booked' using errcode = '22023';
  end if;
  if v_rec.starts_at <= now() then
    raise exception 'call already started' using errcode = '22023';
  end if;

  -- Cancel the record; the projection trigger deletes the calendar
  -- event and the existing Google delete propagation follows.
  update public.work_records set status = 'cancelled', updated_at = now()
    where id = p_work_record_id;

  -- Offer goes back to the board — only from 'converted' so a later
  -- manual re-decision is never clobbered.
  if v_rec.gig_offer_id is not null then
    update public.gig_offers set status = 'new', updated_at = now()
      where id = v_rec.gig_offer_id and status = 'converted';
  end if;

  -- Stamp every un-undone audit row linked to this record.
  update public.offer_rule_audit set undone_at = now()
    where work_record_id = p_work_record_id and undone_at is null;

  return jsonb_build_object('ok', true, 'work_record_id', p_work_record_id);
end;
$$;

revoke all on function public.undo_preset_accept(uuid) from public, anon;
grant execute on function public.undo_preset_accept(uuid) to authenticated;

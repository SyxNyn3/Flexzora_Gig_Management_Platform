-- WR-3: work_records → calendar_events projection trigger.
--
-- calendar_events remains the ONLY Google-facing surface: the existing
-- notify_google_event_sync triggers push/patch/delete the projected row
-- to Google exactly as they do for manually created events. Nothing in
-- the conversion path writes calendar_events directly.
--
-- Invariants:
--  * Exactly one projection per record, keyed by
--    work_records.calendar_event_id.
--  * INSERT only projects when calendar_event_id IS NULL — WR-7
--    backfill rows arrive with a pre-linked event and must not grow a
--    second one (hard WHEN guard, not a code-path convention).
--  * UPDATE fires only on projected columns (UPDATE OF list); the
--    write-back that links calendar_event_id cannot re-enter, and
--    value-unchanged writes exit early on IS DISTINCT FROM.
--  * status='cancelled' deletes the projection (the calendar_events FK
--    ON DELETE SET NULL then clears work_records.calendar_event_id).
--    'completed' keeps it — a finished call stays on the calendar.
--  * DELETE removes the projection; Google delete propagates via the
--    existing BEFORE DELETE notify trigger.

create or replace function public.work_record_calendar_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_event_id uuid;
  v_title text;
  v_meta jsonb;
begin
  if TG_OP = 'DELETE' then
    if OLD.calendar_event_id is not null then
      delete from public.calendar_events where id = OLD.calendar_event_id;
    end if;
    return OLD;
  end if;

  if TG_OP = 'UPDATE' then
    -- UPDATE OF already limits firing to projected columns; this guard
    -- additionally ignores writes that didn't change any projected
    -- value (e.g. clock_in_at stamps, touched updated_at).
    if not (OLD.starts_at is distinct from NEW.starts_at
         or OLD.ends_at is distinct from NEW.ends_at
         or OLD.title is distinct from NEW.title
         or OLD.company_name is distinct from NEW.company_name
         or OLD.location_text is distinct from NEW.location_text
         or OLD.status is distinct from NEW.status) then
      return NEW;
    end if;
  end if;

  -- Cancelled records carry no calendar presence.
  if NEW.status = 'cancelled' then
    if NEW.calendar_event_id is not null then
      delete from public.calendar_events where id = NEW.calendar_event_id;
    end if;
    return NEW;
  end if;

  v_title := '🎪 ' || coalesce(NEW.title, 'Gig')
             || ' — ' || coalesce(NEW.company_name, 'offer');
  v_meta := jsonb_build_object(
    'source', 'work_record',
    'work_record_id', NEW.id,
    'offer_id', NEW.gig_offer_id,
    'end_estimated', NEW.end_estimated
  );

  if NEW.calendar_event_id is not null then
    update public.calendar_events set
      title = v_title,
      description = coalesce(NEW.notes, ''),
      start_time = NEW.starts_at,
      end_time = NEW.ends_at,
      metadata = v_meta,
      updated_at = now()
    where id = NEW.calendar_event_id;
  else
    insert into public.calendar_events
      (user_id, title, description, event_type, start_time, end_time,
       all_day, color, metadata)
    values
      (NEW.worker_id, v_title, coalesce(NEW.notes, ''), 'gig',
       NEW.starts_at, NEW.ends_at, false, '#10B981', v_meta)
    returning id into v_event_id;
    -- Link back only if still unset — a concurrent writer may have
    -- linked first; never overwrite their event.
    update public.work_records set calendar_event_id = v_event_id
    where id = NEW.id and calendar_event_id is null;
  end if;
  return NEW;
end;
$$;

revoke all on function public.work_record_calendar_sync() from public, anon, authenticated;

drop trigger if exists work_records_calendar_insert on public.work_records;
create trigger work_records_calendar_insert
  after insert on public.work_records
  for each row
  when (NEW.calendar_event_id is null)
  execute function public.work_record_calendar_sync();

drop trigger if exists work_records_calendar_update on public.work_records;
create trigger work_records_calendar_update
  after update of starts_at, ends_at, title, company_name, location_text, status
  on public.work_records
  for each row
  execute function public.work_record_calendar_sync();

drop trigger if exists work_records_calendar_delete on public.work_records;
create trigger work_records_calendar_delete
  after delete on public.work_records
  for each row
  when (OLD.calendar_event_id is not null)
  execute function public.work_record_calendar_sync();

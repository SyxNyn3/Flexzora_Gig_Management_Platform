-- WR-7: legacy backfill — existing accepted/converted offers become
-- work_records. Insert-only and reversible by design.
--
-- Implements the WR-3 field mapping in SQL (title/company/location/
-- rate/notes from the validated parsed object, +8h estimated end when
-- end_date is missing or not strictly after call_date). source =
-- 'legacy_backfill'; decided_by = 'preset' only when the offer's linked
-- calendar event carries metadata.auto_rule (proof a preset fired),
-- else 'worker'; matched_rule_id stays null — never guessed.
--
-- Calendar reuse (hard requirement): offers whose calendar_events row
-- exists (metadata->>offer_id = offer.id) get calendar_event_id
-- PRE-SET on insert, which relies on the WR-3 projection trigger's
-- WHEN (NEW.calendar_event_id IS NULL) guard to skip creating a second
-- event; the event's metadata then gains source:'work_record' +
-- work_record_id. Offers with no event let the trigger project one.
--
-- Dateless/unparseable-call_date offers are skipped and reported —
-- never fabricate dates. The one write to existing rows: offers that
-- gain a record flip 'accepted' → 'converted' (converted stays).
-- Idempotent: gig_offer_id UNIQUE means a re-run creates zero rows.
--
-- The function stays after the migration so the run is re-runnable and
-- the report re-printable; execute is service-role/SQL only.

create or replace function public.backfill_work_records_from_offers()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  o record;
  v_start timestamptz;
  v_end timestamptz;
  v_end_est boolean;
  v_rate numeric;
  v_fs jsonb;
  v_event_id uuid;
  v_auto_rule boolean;
  v_rec_id uuid;
  v_created int := 0;
  v_from_accepted int := 0;
  v_from_converted int := 0;
  v_skipped_dateless int := 0;
  v_skipped_ids uuid[] := '{}';
  v_already int := 0;
begin
  for o in
    select g.id, g.worker_id, g.status, g.parsed
    from public.gig_offers g
    where g.status in ('accepted', 'converted')
      and not exists (
        select 1 from public.work_records wr where wr.gig_offer_id = g.id
      )
    order by g.created_at
  loop
    -- Safe parse: legacy rows predate WO-2 validation, so a garbage
    -- date must skip the offer, not abort the batch.
    begin
      v_start := nullif(o.parsed->>'call_date', '')::timestamptz;
    exception when others then
      v_start := null;
    end;
    if v_start is null then
      v_skipped_dateless := v_skipped_dateless + 1;
      v_skipped_ids := v_skipped_ids || o.id;
      continue;
    end if;

    begin
      v_end := nullif(o.parsed->>'end_date', '')::timestamptz;
    exception when others then
      v_end := null;
    end;
    if v_end is not null and v_end > v_start then
      v_end_est := false;
    else
      v_end := v_start + interval '8 hours';
      v_end_est := true;
    end if;

    begin
      v_rate := nullif(o.parsed->>'rate', '')::numeric;
      if v_rate is not null and (v_rate <= 0 or v_rate > 5000) then
        v_rate := null;
      end if;
    exception when others then
      v_rate := null;
    end;

    -- Reuse the offer's existing calendar row when present.
    select ce.id, (ce.metadata ? 'auto_rule')
      into v_event_id, v_auto_rule
    from public.calendar_events ce
    where ce.user_id = o.worker_id
      and ce.metadata->>'offer_id' = o.id::text
    order by ce.created_at
    limit 1;

    -- field_sources: 'extraction' for every mapped non-null field,
    -- matching WR-3's convention exactly.
    v_fs := jsonb_build_object('starts_at', 'extraction', 'ends_at', 'extraction');
    if nullif(o.parsed->>'role', '') is not null then
      v_fs := v_fs || jsonb_build_object('title', 'extraction');
    end if;
    if nullif(o.parsed->>'company', '') is not null then
      v_fs := v_fs || jsonb_build_object('company_name', 'extraction');
    end if;
    if nullif(o.parsed->>'location', '') is not null then
      v_fs := v_fs || jsonb_build_object('location_text', 'extraction');
    end if;
    if v_rate is not null then
      v_fs := v_fs || jsonb_build_object('rate_amount', 'extraction');
    end if;
    if nullif(o.parsed->>'notes', '') is not null then
      v_fs := v_fs || jsonb_build_object('notes', 'extraction');
    end if;

    insert into public.work_records (
      worker_id, mode, source, status, gig_offer_id,
      company_name, title, location_text, notes,
      starts_at, ends_at, end_estimated,
      rate_amount, rate_unit,
      decided_by, matched_rule_id, conflict_override,
      field_sources, extraction_snapshot, calendar_event_id
    ) values (
      o.worker_id, 'self', 'legacy_backfill', 'booked', o.id,
      nullif(o.parsed->>'company', ''),
      nullif(o.parsed->>'role', ''),
      nullif(o.parsed->>'location', ''),
      nullif(o.parsed->>'notes', ''),
      v_start, v_end, v_end_est,
      v_rate, null,
      case when v_auto_rule then 'preset' else 'worker' end,
      null, false,
      v_fs, o.parsed, v_event_id
    )
    returning id into v_rec_id;

    v_created := v_created + 1;
    if o.status = 'accepted' then
      v_from_accepted := v_from_accepted + 1;
    else
      v_from_converted := v_from_converted + 1;
    end if;

    if v_event_id is not null then
      update public.calendar_events
        set metadata = coalesce(metadata, '{}'::jsonb)
          || jsonb_build_object('source', 'work_record', 'work_record_id', v_rec_id)
        where id = v_event_id;
    end if;

    if o.status = 'accepted' then
      update public.gig_offers set status = 'converted', updated_at = now()
        where id = o.id;
    end if;
  end loop;

  select count(*) into v_already
  from public.gig_offers g
  where g.status in ('accepted', 'converted')
    and exists (select 1 from public.work_records wr where wr.gig_offer_id = g.id);

  return jsonb_build_object(
    'created', v_created,
    'from_accepted', v_from_accepted,
    'from_converted', v_from_converted,
    'skipped_dateless', v_skipped_dateless,
    'skipped_ids', to_jsonb(v_skipped_ids),
    'already_had_record', v_already
  );
end;
$$;

revoke all on function public.backfill_work_records_from_offers() from public, anon, authenticated;

-- Run it once now; the report prints in the migration output.
select public.backfill_work_records_from_offers();

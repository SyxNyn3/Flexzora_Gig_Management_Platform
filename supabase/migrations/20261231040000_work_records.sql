-- WR-1: work_records — the booking record for self-managed (and later
-- company-represented) work. Email offers convert here; it is the typed
-- store downstream features attach to (clock WR-5, invoicing C3-1,
-- reminders P3-2). calendar_events stays the only Google-facing surface
-- via the WR-3 projection trigger.
--
-- money note: rate_amount is USD only for beta — there is deliberately
-- no currency field and no multi-currency assumption anywhere downstream
-- (invoicing included) until a later, explicit schema change.

create table if not exists public.work_records (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.profiles(id) on delete cascade,
  mode text not null default 'self' check (mode in ('self', 'company')),
  source text not null check (source in ('email_offer', 'manual', 'backfill', 'platform', 'legacy_backfill')),
  status text not null default 'booked' check (status in ('booked', 'completed', 'cancelled')),

  -- Conversion idempotency keys. Plain UNIQUE (not partial indexes):
  -- Postgres UNIQUE already allows unlimited NULLs, and PostgREST
  -- onConflict cannot use a partial index as its arbiter.
  gig_offer_id uuid references public.gig_offers(id) on delete set null unique,
  shift_assignment_id uuid references public.shift_assignments(id) on delete set null unique,
  -- Catalog seam: FK to worker_companies(id) is added by the C1-2
  -- migration if the catalog lands first; plain uuid until then.
  worker_company_id uuid,
  company_name text,
  title text,

  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  end_estimated boolean not null default false,
  timezone text,
  venue_name text,
  venue_address text,
  location_text text,

  rate_amount numeric(10,2),
  rate_unit text check (rate_unit in ('hour', 'day', 'flat')),
  dress_code text,
  requirements text,
  notes text,

  decided_by text check (decided_by in ('worker', 'preset', 'company', 'backfill')),
  matched_rule_id uuid references public.offer_rules(id) on delete set null,
  conflict_override boolean not null default false,
  -- Company-mode approval tracking only; self-mode records never carry
  -- approval states (solo crew has no approver).
  approval_status text check (approval_status in ('pending', 'approved', 'disputed')),
  check (mode = 'company' or approval_status is null),

  -- Self-mode clock (WR-5) — not timesheets: no assignment, no venue
  -- geofence, no company approval. The CHECK makes negative/zero
  -- duration windows impossible even on direct writes.
  clock_in_at timestamptz,
  clock_out_at timestamptz,
  check (clock_out_at is null or clock_in_at is null or clock_out_at > clock_in_at),
  break_minutes integer not null default 0 check (break_minutes >= 0),
  completed_at timestamptz,
  completion_source text check (completion_source in ('clock_out', 'worker_marked')),
  hours_confirmed_at timestamptz,

  calendar_event_id uuid references public.calendar_events(id) on delete set null,
  field_sources jsonb not null default '{}',
  extraction_snapshot jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.work_records is
  'Worker-owned booking records (self-mode primary; company-mode gated). rate_amount is USD only for beta — no currency field, no multi-currency assumption downstream until an explicit schema change.';
comment on column public.work_records.rate_amount is
  'USD only for beta; no currency field exists by design.';
comment on column public.work_records.worker_company_id is
  'Catalog link (worker_companies) — FK added by the C1-2 migration when it lands; plain uuid until then.';

create index if not exists work_records_worker_start_idx on public.work_records (worker_id, starts_at);
create index if not exists work_records_sweep_idx on public.work_records (worker_id, status, starts_at);

alter table public.work_records enable row level security;

-- Self mode is owner-only with no exceptions in Phase 1 — company-mode
-- visibility arrives only via WR-8 (PROPOSE FIRST). Service role writes
-- bypass RLS as everywhere else in the pipeline.
create policy "work_records owner all" on public.work_records
  for all to authenticated
  using (worker_id = current_profile_id())
  with check (worker_id = current_profile_id());

revoke all on public.work_records from anon;

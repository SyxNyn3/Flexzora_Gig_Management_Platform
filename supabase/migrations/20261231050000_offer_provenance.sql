-- WR-2: preset-action audit + extraction provenance.
--
-- offer_rule_audit: one row per preset firing (accept/decline/counter/
-- conflict-block/dateless-park) so a bad auto-decision is reviewable and
-- undoable (WR-3's undo_preset_accept stamps undone_at). validated_fields
-- holds ONLY the WO-2-validated extraction fields — never raw body text.
--
-- offer_extractions: per-offer extraction provenance (which extractor,
-- the validated field set, parse issues). confidence/evidence columns
-- exist now so map Phase 2 (L4 scoring, verbatim spans) needs no
-- migration; they stay null until then.
--
-- Both tables: owner-only READ for authenticated users. Writes are
-- service-role only (edge functions / RPCs) — there are deliberately no
-- authenticated INSERT/UPDATE/DELETE policies, so RLS denies them.

create table if not exists public.offer_rule_audit (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.profiles(id) on delete cascade,
  gig_offer_id uuid references public.gig_offers(id) on delete set null,
  offer_rule_id uuid references public.offer_rules(id) on delete set null,
  rule_name text, -- snapshot: rules get renamed/deleted
  action text not null check (action in ('accept', 'decline', 'counter', 'conflict_block', 'needs_review')),
  validated_fields jsonb not null,
  work_record_id uuid references public.work_records(id) on delete set null,
  fired_at timestamptz not null default now(),
  undone_at timestamptz
);

create index if not exists offer_rule_audit_worker_idx on public.offer_rule_audit (worker_id, fired_at desc);
create index if not exists offer_rule_audit_offer_idx on public.offer_rule_audit (gig_offer_id);

alter table public.offer_rule_audit enable row level security;

create policy "offer_rule_audit owner read" on public.offer_rule_audit
  for select to authenticated
  using (worker_id = current_profile_id());

revoke all on public.offer_rule_audit from anon;

create table if not exists public.offer_extractions (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.profiles(id) on delete cascade,
  gig_offer_id uuid not null references public.gig_offers(id) on delete cascade,
  extractor text not null check (extractor in ('llm', 'parser', 'manual')),
  fields jsonb not null,
  confidence jsonb,
  evidence jsonb,
  parse_issues text[] not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists offer_extractions_worker_idx on public.offer_extractions (worker_id);
create index if not exists offer_extractions_offer_idx on public.offer_extractions (gig_offer_id);

alter table public.offer_extractions enable row level security;

create policy "offer_extractions owner read" on public.offer_extractions
  for select to authenticated
  using (worker_id = current_profile_id());

revoke all on public.offer_extractions from anon;

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { supabase } from '@/lib/supabase';
import { fetchOnboardingCompanies } from '@/lib/ledger';
import { useAuth } from '@/contexts/AuthContext';
import { useCompanyMemberships } from '@/hooks/useMarketplace';

/**
 * First-run setup checklist. Shown on the dashboard until every step is
 * done — a tour gets skipped, a checklist gets completed. Each step checks
 * a real signal (a row that exists), never a flag the user set themselves.
 */

interface Step { label: string; to: string; done: boolean; hint?: string; optional?: boolean }

export default function SetupChecklist() {
  const { profile, user } = useAuth();
  const { memberships } = useCompanyMemberships();
  const [steps, setSteps] = useState<Step[] | null>(null);

  useEffect(() => {
    if (!user || !profile) return;
    let cancelled = false;
    setSteps(null);
    (async () => {
      // Company-side checklist shows for company-role profiles AND for any
      // profile holding a company membership (dual-role workers).
      const companyId = memberships[0]?.company_id ?? null;
      const isCompanySide = profile.role === 'company' || companyId !== null;
      if (isCompanySide) {
        // Membership is the source of truth; fall back to the legacy
        // created_by lookup only for company-role profiles with no member row
        // (pre-membership data that somehow escaped the backfill).
        let resolvedCompanyId = companyId;
        if (!resolvedCompanyId && profile.role === 'company') {
          const { data: legacy } = await supabase
            .from('companies').select('id')
            .eq('created_by', profile.id).maybeSingle();
          resolvedCompanyId = legacy?.id ?? null;
        }
        let events = 0, shifts = 0, escrowed = 0, rostered = 0;
        if (resolvedCompanyId) {
          const { data: evs } = await supabase
            .from('events').select('id').eq('company_id', resolvedCompanyId);
          events = evs?.length ?? 0;
          const ids = (evs ?? []).map((x) => x.id);
          if (ids.length) {
            const { count: s } = await supabase
              .from('shifts').select('id', { count: 'exact', head: true })
              .in('event_id', ids).eq('status', 'open');
            shifts = s ?? 0;
          }
          // escrow_deposits is company-readable via owns_company (membership-
          // aware); any funded/partially_released deposit means money is
          // actually staged for payroll, not just a Stripe account existing.
          const { count: e } = await supabase
            .from('escrow_deposits').select('id', { count: 'exact', head: true })
            .eq('company_id', resolvedCompanyId)
            .in('status', ['funded', 'partially_released']);
          escrowed = e ?? 0;
          // UX-8: roster step reads the same table MarketplaceService.getRoster
          // queries (preferred_rosters) — company members can read their own.
          const { count: r } = await supabase
            .from('preferred_rosters').select('id', { count: 'exact', head: true })
            .eq('company_id', resolvedCompanyId);
          rostered = r ?? 0;
        }
        if (cancelled) return;
        setSteps([
          { label: 'Create your company profile', to: '/profile', done: resolvedCompanyId !== null },
          { label: 'Post your first event', to: '/events', done: events > 0 },
          { label: 'Open your first call for crew', to: '/broadcast', done: shifts > 0 },
          {
            // No invite UI exists on RosterPage today — people are added from
            // a shift's Smart match tab, so the copy says that, not "invite".
            label: 'Build your trusted roster',
            to: '/roster',
            done: rostered > 0,
            hint: 'Add the crew you already trust — they see your calls first. Add people from any shift\'s Smart match tab.',
          },
          {
            label: 'Fund your first event escrow',
            to: '/events',
            done: escrowed > 0,
            hint: 'Fund escrow once crew respond — payroll releases from escrow, and an unfunded call pays nobody.',
          },
        ]);
      } else {
        // UX-3 worker checklist — self-management first. Signals are real
        // rows only: gig_offers proves an offer actually arrived (the ingest
        // token is auto-generated at signup, so its presence proves nothing),
        // offer_rules proves rules exist, worker_skills+phone is the crew card.
        const { count: offers } = await supabase
          .from('gig_offers').select('id', { count: 'exact', head: true })
          .eq('worker_id', profile.id);
        const { count: rules } = await supabase
          .from('offer_rules').select('id', { count: 'exact', head: true })
          .eq('worker_id', profile.id).eq('enabled', true);
        const { count: skills } = await supabase
          .from('worker_skills').select('id', { count: 'exact', head: true })
          .eq('worker_id', profile.id);
        const companies = await fetchOnboardingCompanies();
        if (cancelled) return;
        const hasSkills = (skills ?? 0) > 0;
        const hasPhone = !!profile.phone;
        const crewHint = !hasSkills && !hasPhone
          ? 'Add your skills, markets, and a phone number for call texts.'
          : !hasSkills
            ? 'Add your skills and markets.'
            : 'Add a phone number for call texts.';
        setSteps([
          {
            // Optional seam: when the catalog thin slice (C2-1) ships, this
            // step's link becomes the company picker and its done-signal a
            // worker_companies row. Until then it links to the existing
            // per-company surface and never gates checklist retirement.
            label: 'Add your companies',
            to: '/start-pack',
            done: (companies.data?.length ?? 0) > 0,
            optional: true,
            hint: 'Who do you work for? Your companies, rates, and start packs live here.',
          },
          {
            label: 'Forward your gig email',
            to: '/offers',
            done: (offers ?? 0) > 0,
            hint: 'Forward offer emails to your private Flexzora address — calls land here automatically.',
          },
          {
            label: 'Set your AI rules',
            to: '/offers',
            done: (rules ?? 0) > 0,
            hint: 'Tell Flexzora your minimum rate, travel limit, and which calls to accept or decline — your AI answers by your rules.',
          },
          {
            label: 'Fill out your crew card',
            to: '/profile',
            done: hasSkills && hasPhone,
            hint: crewHint,
          },
        ]);
      }
    })();
    return () => { cancelled = true; };
    // memberships is a stable reference (NO_MEMBERSHIPS until loaded) so this
    // re-runs exactly when the RPC resolves, not on every render.
  }, [user, profile, memberships]);

  // Optional steps (companies, pre-catalog) render but never count toward
  // the denominator or block retirement — the checklist retires when every
  // gating step is done.
  if (!steps) return null;
  const gating = steps.filter((s) => !s.optional);
  if (!gating.length || gating.every((s) => s.done)) return null;
  const doneCount = gating.filter((s) => s.done).length;

  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">
          Get set up — {doneCount}/{gating.length} done
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {steps.map((s) => (
          <Link
            key={s.label}
            to={s.to}
            className={`flex items-center gap-2 text-sm ${s.done ? 'text-muted-foreground line-through' : 'text-foreground hover:text-primary'}`}
          >
            <span className={`inline-block h-4 w-4 rounded-full border text-center text-xs leading-4 ${s.done ? 'border-emerald-500 text-emerald-500' : 'border-muted-foreground'}`}>
              {s.done ? '✓' : ''}
            </span>
            <span>
              {s.label}
              {s.optional && <span className="text-xs text-muted-foreground"> (optional)</span>}
              {s.hint && <span className="block text-xs text-muted-foreground">{s.hint}</span>}
            </span>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}

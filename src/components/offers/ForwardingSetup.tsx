import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';

import {
  ArrowLeft, ArrowRight, CheckCheck, Copy, Download, ExternalLink,
  ImageOff, Loader2, Mail, MonitorSmartphone, PartyPopper,
} from 'lucide-react';
import {
  FILTER_QUERY, PROVIDER_LABELS, detectProvider, ingestAddressFor,
  type MailProvider,
} from '@/lib/forwarding';

/**
 * Guided email-forwarding setup (EO-1..EO-6). One action per screen,
 * provider-detected steps, deep links, copy chips, screenshot slots,
 * resume-later, and an already-done state keyed on the first gig_offers
 * row — same head-count signal as the checklist (token presence proves
 * nothing; gmail_ingest_token is auto-generated at signup).
 *
 * Stateless by design: re-entering restarts at provider selection. No
 * provider persistence, no saved progress — copy must never imply either.
 */

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

/** One-tap copy chip — used for the ingest address and filter strings. */
const CopyChip: React.FC<{ value: string; label?: string }> = ({ value, label }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="flex-1 min-w-0 text-xs bg-muted rounded px-3 py-2 truncate">{value}</code>
      <Button size="sm" variant="outline" className="min-h-[44px] sm:min-h-0"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}>
        {copied ? <CheckCheck className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        <span className="ml-1 hidden sm:inline">{label ?? 'Copy'}</span>
      </Button>
    </div>
  );
};

/** Deep-link button that opens the provider's settings in a new tab. */
const DeepLink: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <Button asChild variant="outline" className="min-h-[44px]">
    <a href={href} target="_blank" rel="noreferrer">
      {children} <ExternalLink className="ml-2 h-4 w-4" />
    </a>
  </Button>
);

/**
 * Screenshot slot. Final captures need a dedicated test inbox + Sixnyn's
 * approval; until then these are clearly-labeled placeholders with the
 * correct aspect ratio and a caption describing the intended shot. The
 * stepper is fully usable with placeholders — alt text carries the
 * instruction for screen readers and image-failed cases.
 */
const Shot: React.FC<{ src: string; alt: string; caption: string }> = ({ alt, caption }) => (
  <figure className="rounded-lg border border-dashed border-border bg-muted/40 p-2">
    <div className="flex aspect-[16/10] items-center justify-center rounded bg-muted/60 text-center text-xs text-muted-foreground px-4">
      <span>
        <ImageOff className="mx-auto mb-1 h-5 w-5" />
        Screenshot: {caption}
        <span className="block mt-1 text-[10px] uppercase tracking-wide">placeholder — final pending approval</span>
      </span>
    </div>
    {/* Real asset slot: swap the placeholder div for <img src={src} alt={alt} className="w-full rounded" /> when approved */}
    <figcaption className="mt-1 text-[11px] text-muted-foreground">{alt}</figcaption>
  </figure>
);

// ---------------------------------------------------------------------------
// Step content per provider (EO-2 Gmail, EO-3 others)
// ---------------------------------------------------------------------------

interface StepCtx {
  ingestAddress: string | null;
  filterMode: 'filtered' | 'all';
  setFilterMode: (m: 'filtered' | 'all') => void;
}

interface StepDef {
  title: string;
  body: (ctx: StepCtx) => React.ReactNode;
}

const gmailSteps = (): StepDef[] => [
  {
    title: 'Open Gmail forwarding settings',
    body: () => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          In Gmail on your <strong className="text-foreground">desktop browser</strong>, open forwarding settings.
          If you have more than one Google account, make sure Gmail is showing the inbox where
          gig offers actually arrive — the link opens your first account.
        </p>
        <DeepLink href="https://mail.google.com/mail/u/0/#settings/fwdandpop">
          Open Gmail forwarding settings
        </DeepLink>
        <Shot
          src="/onboarding/gmail-step-1.webp"
          alt="Gmail Settings page, Forwarding and POP/IMAP tab selected"
          caption="Settings → See all settings → Forwarding and POP/IMAP"
        />
      </div>
    ),
  },
  {
    title: 'Add your Flexzora address',
    body: (c) => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Click <strong className="text-foreground">Add a forwarding address</strong>, paste your private
          Flexzora address, click Next, then Proceed.
        </p>
        {c.ingestAddress ? <CopyChip value={c.ingestAddress} label="Copy address" /> : <p className="text-sm text-muted-foreground">Loading your address…</p>}
        <p className="text-sm text-muted-foreground">
          Google emails a confirmation to Flexzora — <strong className="text-foreground">we confirm it
          automatically. You don't need to open or click anything.</strong>
        </p>
        <Shot
          src="/onboarding/gmail-step-2.webp"
          alt="Add a forwarding address dialog with a fake crew-…@inbound.flexzora.pro address pasted"
          caption="Add forwarding address dialog"
        />
      </div>
    ),
  },
  {
    title: 'Create the filter',
    body: (c) => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Open Gmail filters, click <strong className="text-foreground">Create a new filter</strong>,
          paste the search string below into the search box, then Create filter → check
          {' '}<strong className="text-foreground">Forward it to</strong> → choose your Flexzora
          address → Create filter.
        </p>
        <DeepLink href="https://mail.google.com/mail/u/0/#settings/filters">
          Open Gmail filters
        </DeepLink>
        <CopyChip value={FILTER_QUERY} label="Copy filter" />
        <div className="rounded-lg border border-border p-3 space-y-2">
          <p className="text-xs font-medium">How much should leave your inbox?</p>
          <div className="flex gap-2">
            <Button size="sm" variant={c.filterMode === 'filtered' ? 'default' : 'outline'} onClick={() => c.setFilterMode('filtered')}>
              Filtered (recommended)
            </Button>
            <Button size="sm" variant={c.filterMode === 'all' ? 'default' : 'outline'} onClick={() => c.setFilterMode('all')}>
              Forward everything
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {c.filterMode === 'filtered'
              ? 'Only gig-looking mail leaves your inbox — a weirdly-worded offer could slip past the filter. Non-offer mail never reaches Flexzora.'
              : 'Nothing is missed — every email forwards. Flexzora only keeps gig offers; the rest is parsed and dropped, not stored.'}
          </p>
        </div>
        {c.filterMode === 'all' && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Skip the filter: in Gmail Settings → Forwarding, choose
              {' '}<strong className="text-foreground">"Forward a copy of incoming mail to"</strong> your
              Flexzora address instead.
            </p>
            {c.ingestAddress && <CopyChip value={c.ingestAddress} label="Copy address" />}
          </div>
        )}
        <Shot src="/onboarding/gmail-step-3.webp" alt="Create filter dialog with the search string pasted" caption="Filter criteria dialog" />
        <Shot src="/onboarding/gmail-step-4.webp" alt="Filter actions dialog with Forward it to checked and the Flexzora address selected" caption="Filter actions — Forward it to" />
      </div>
    ),
  },
];

const icloudSteps = (): StepDef[] => [
  {
    title: 'Open iCloud Mail rules in a browser',
    body: (c) => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          On <strong className="text-foreground">icloud.com</strong> in a browser (not the iPhone Mail
          app), go to Settings → Rules → Add a rule. Rules can take ~15 minutes to take effect,
          and iCloud sends no verification code.
        </p>
        <DeepLink href="https://www.icloud.com/mail">Open iCloud Mail</DeepLink>
        <p className="text-sm text-muted-foreground">
          Set the rule to forward messages whose subject contains gig, call, or crew terms to your
          Flexzora address. Or use Settings → Mail Forwarding to forward everything.
        </p>
        {c.ingestAddress && <CopyChip value={c.ingestAddress} label="Copy address" />}
        <CopyChip value="gig OR call OR crew" label="Copy terms" />
      </div>
    ),
  },
];

const outlookSteps = (): StepDef[] => [
  {
    title: 'Create a forwarding rule in Outlook',
    body: (c) => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          In Outlook on the web: Settings → Mail → Rules → Add new rule. Condition: subject or body
          contains gig / call / crew terms. Action: <strong className="text-foreground">Forward to</strong>{' '}
          your Flexzora address.
        </p>
        <CopyChip value="gig OR call OR crew" label="Copy terms" />
        {c.ingestAddress && <CopyChip value={c.ingestAddress} label="Copy address" />}
        <p className="text-sm text-muted-foreground">
          Work or school Microsoft 365 accounts may block external forwarding by admin policy —
          if the rule saves but nothing arrives, that's the likely cause. Manual forward still works.
        </p>
      </div>
    ),
  },
];

const yahooSteps = (): StepDef[] => [
  {
    title: 'Yahoo forwarding needs Mail Plus — or skip ahead',
    body: (c) => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Automatic forwarding on Yahoo requires <strong className="text-foreground">Yahoo Mail
          Plus</strong> (paid, web-only setup, all-or-nothing). On a free Yahoo account, the fastest
          path is manual forward: send any gig email to your Flexzora address and it lands on your
          board — no setup at all.
        </p>
        {c.ingestAddress && <CopyChip value={c.ingestAddress} label="Copy address" />}
        <p className="text-sm text-muted-foreground">
          Have Mail Plus? Yahoo Mail → Settings → More Settings → Mailboxes → your address →
          "Forward a copy of all incoming emails to" your Flexzora address.
        </p>
      </div>
    ),
  },
];

const otherSteps = (): StepDef[] => [
  {
    title: 'Set up forwarding in your provider',
    body: (c) => (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Find forwarding or filter rules in your email provider's settings and forward
          gig-looking mail (subject contains gig, call, or crew) to your Flexzora address.
          If your provider sends a confirmation to the address, Flexzora confirms it automatically.
        </p>
        {c.ingestAddress && <CopyChip value={c.ingestAddress} label="Copy address" />}
        <p className="text-sm text-muted-foreground">
          On Google Workspace, your admin may have disabled external forwarding — if the option is
          missing, that's why. Manual forward works regardless.
        </p>
      </div>
    ),
  },
];

const STEPS: Record<MailProvider, (ctx: StepCtx) => StepDef[]> = {
  gmail: () => gmailSteps(),
  icloud: () => icloudSteps(),
  outlook: () => outlookSteps(),
  yahoo: () => yahooSteps(),
  other: () => otherSteps(),
};

/** Providers whose setup can't happen in a mobile app (EO-1 warning). */
const DESKTOP_REQUIRED: MailProvider[] = ['gmail', 'icloud'];

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

const ForwardingSetup: React.FC = () => {
  const navigate = useNavigate();
  const { profile, user } = useAuth();
  const [ingestToken, setIngestToken] = useState<string | null>(null);
  const [offerCount, setOfferCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  // null = not chosen yet (custom domain / first visit); otherwise provider id
  const [provider, setProvider] = useState<MailProvider | null>(null);
  const [asked, setAsked] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [filterMode, setFilterMode] = useState<'filtered' | 'all'>('filtered');
  const [redo, setRedo] = useState(false);

  const ingestAddress = ingestToken ? ingestAddressFor(ingestToken) : null;
  const detected = useMemo(() => detectProvider(user?.email), [user?.email]);
  const effectiveProvider = provider ?? detected;
  const hasOffers = (offerCount ?? 0) > 0;

  useEffect(() => {
    if (!profile?.id) return;
    let cancelled = false;
    (async () => {
      const [tok, offers] = await Promise.all([
        supabase.from('profiles').select('gmail_ingest_token').eq('id', profile.id).single(),
        supabase.from('gig_offers').select('id', { count: 'exact', head: true }).eq('worker_id', profile.id),
      ]);
      if (cancelled) return;
      setIngestToken((tok.data as { gmail_ingest_token?: string } | null)?.gmail_ingest_token ?? null);
      setOfferCount(offers.count ?? 0);
      setLoading(false);
      // Custom-domain / unknown signup → ask which inbox gets the offers.
      if (!detectProvider(user?.email)) setAsked(true);
    })();
    return () => { cancelled = true; };
  }, [profile?.id, user?.email]);

  const steps = effectiveProvider ? STEPS[effectiveProvider]({ ingestAddress, filterMode, setFilterMode }) : [];
  const showDone = hasOffers && !redo;
  // stepIdx === -1 renders the desktop warning ahead of step 0 (gmail/icloud).
  const onWarningScreen = effectiveProvider != null && DESKTOP_REQUIRED.includes(effectiveProvider) && stepIdx === -1;

  if (loading) {
    return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  // --- Already done -------------------------------------------------------
  if (showDone) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 py-8">
        <Card>
          <CardHeader className="text-center">
            <PartyPopper className="mx-auto mb-2 h-10 w-10 text-primary" />
            <CardTitle>You're set — offers are landing</CardTitle>
            <CardDescription>
              Your forwarding is working: {offerCount} offer{offerCount === 1 ? '' : 's'} on your board.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:justify-center">
            <Button onClick={() => navigate('/offers')}>See your call offers</Button>
            <Button variant="outline" onClick={() => navigate('/offers')}>Set your AI rules</Button>
            <Button variant="ghost" onClick={() => { setRedo(true); setStepIdx(-1); setAsked(true); }}>
              Redo setup / different inbox
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // --- Provider pick (custom domain or manual switch) ---------------------
  if (asked || effectiveProvider == null) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 py-8">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Mail className="h-5 w-5 text-primary" /> Where do gig offers arrive?</CardTitle>
            <CardDescription>
              Pick the inbox where gig offers actually arrive — it doesn't have to be the email
              you signed up with.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(PROVIDER_LABELS) as MailProvider[]).map((p) => (
              <Button key={p} variant="outline" className="justify-start min-h-[44px]"
                onClick={() => { setProvider(p); setAsked(false); setStepIdx(DESKTOP_REQUIRED.includes(p) ? -1 : 0); }}>
                {PROVIDER_LABELS[p]}
                {p === detected && <Badge variant="secondary" className="ml-2">detected</Badge>}
              </Button>
            ))}
          </CardContent>
        </Card>
        <ManualForwardNote ingestAddress={ingestAddress} />
        <ResumeLinks provider={effectiveProvider ?? detected ?? 'other'} />
      </div>
    );
  }

  // --- Desktop-required warning (before step 1) ----------------------------
  if (onWarningScreen) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 py-8">
        <Card className="border-warning/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><MonitorSmartphone className="h-5 w-5 text-warning" /> Do this on a desktop</CardTitle>
            <CardDescription>
              {effectiveProvider === 'gmail'
                ? 'Gmail forwarding cannot be set up in the Gmail mobile app — it needs Gmail in a desktop browser (or "Desktop site" in a mobile browser).'
                : 'iCloud rules need icloud.com in a browser — not the iPhone Mail app.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row">
            <Button className="min-h-[44px]" onClick={() => setStepIdx(0)}>I\'m on desktop — continue</Button>
            <Button variant="outline" className="min-h-[44px]" onClick={() => navigate('/offers')}>I\'ll do this later</Button>
          </CardContent>
        </Card>
        <ResumeLinks provider={effectiveProvider ?? detected ?? 'other'} />
      </div>
    );
  }

  // --- Steps ---------------------------------------------------------------
  // Provider steps plus a final test-gig step (EO-4) — the loop that proves
  // the pipeline works end to end.
  const totalSteps = steps.length + 1;
  const isTestStep = stepIdx >= steps.length;
  const step = steps[Math.min(stepIdx, steps.length - 1)];
  const isLast = stepIdx >= totalSteps - 1;
  const ctx: StepCtx = { ingestAddress, filterMode, setFilterMode };

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-8">
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>Step {stepIdx + 1} of {totalSteps} · {PROVIDER_LABELS[effectiveProvider]}</span>
        <button className="text-xs underline underline-offset-2 hover:text-foreground" onClick={() => setAsked(true)}>
          Different inbox?
        </button>
      </div>
      {isTestStep ? (
        <TestStep workerId={profile?.id ?? null} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{step.title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">{step.body(ctx)}</CardContent>
        </Card>
      )}
      <div className="flex items-center justify-between gap-3">
        <Button variant="ghost" className="min-h-[44px]" disabled={stepIdx === 0}
          onClick={() => setStepIdx((i) => Math.max(0, i - 1))}>
          <ArrowLeft className="mr-1 h-4 w-4" /> Back
        </Button>
        <div className="flex gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={() => navigate('/offers')}>
            I'll do this later
          </Button>
          {isLast ? (
            <Button className="min-h-[44px]" onClick={() => navigate('/offers')}>
              Done — check your board <ArrowRight className="ml-1 h-4 w-4" />
            </Button>
          ) : (
            <Button className="min-h-[44px]" onClick={() => setStepIdx((i) => i + 1)}>
              Next <ArrowRight className="ml-1 h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      <ManualForwardNote ingestAddress={ingestAddress} />
      <StuckHelp />
      <ResumeLinks provider={effectiveProvider} />
    </div>
  );
};

// ---------------------------------------------------------------------------
// EO-4 test-gig loop: send yourself a test, watch it land
// ---------------------------------------------------------------------------

type TestState = 'idle' | 'sending' | 'waiting' | 'received';

const TestStep: React.FC<{ workerId: string | null }> = ({ workerId }) => {
  const navigate = useNavigate();
  const [state, setState] = useState<TestState>('idle');
  const [baseline, setBaseline] = useState<number | null>(null);
  const [cooldownMsg, setCooldownMsg] = useState<string | null>(null);

  // Poll gig_offers head-count every ~10s while waiting + on window focus.
  // Same query shape as the checklist — no realtime dependency (spec baseline).
  useEffect(() => {
    if (state !== 'waiting' || !workerId) return;
    let cancelled = false;
    const check = async () => {
      const { count } = await supabase
        .from('gig_offers').select('id', { count: 'exact', head: true })
        .eq('worker_id', workerId);
      if (cancelled) return;
      if ((count ?? 0) > (baseline ?? 0)) setState('received');
    };
    const t = setInterval(check, 10_000);
    window.addEventListener('focus', check);
    check();
    return () => { cancelled = true; clearInterval(t); window.removeEventListener('focus', check); };
  }, [state, workerId, baseline]);

  const sendTest = async () => {
    if (!workerId) return;
    setState('sending');
    setCooldownMsg(null);
    // Baseline BEFORE sending: any row beyond it is the test landing.
    const { count } = await supabase
      .from('gig_offers').select('id', { count: 'exact', head: true })
      .eq('worker_id', workerId);
    setBaseline(count ?? 0);
    const { data, error } = await supabase.functions.invoke('send-setup-test', {
      body: { kind: 'test_gig' },
    });
    if (error || (data as { error?: string })?.error) {
      const msg = (data as { error?: string })?.error;
      setCooldownMsg(msg?.includes('slow down') ? 'Sent one recently — try again in a minute.' : 'Could not send the test — try again.');
      setState('idle');
      return;
    }
    setState('waiting');
    toast.success('Test sent — watch for it on your board');
  };

  if (state === 'received') {
    return (
      <Card className="border-success/40">
        <CardHeader className="text-center">
          <PartyPopper className="mx-auto mb-2 h-10 w-10 text-success" />
          <CardTitle>You're set — forwarding works</CardTitle>
          <CardDescription>
            Your test gig landed on your board (it's labeled as a setup test — you can
            decline or dismiss it like any offer). Next: teach Flexzora your rules.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Button onClick={() => navigate('/offers')}>Set your AI rules</Button>
          <Button variant="outline" onClick={() => navigate('/offers')}>See your board</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Prove it works</CardTitle>
        <CardDescription>
          We'll email a sample gig offer to your inbox. If your forwarding is set, it
          lands on your board by itself — if not, forward it by hand and it still counts.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {state === 'idle' && (
          <Button className="min-h-[44px]" onClick={sendTest} disabled={!workerId}>
            <Mail className="mr-2 h-4 w-4" /> Send me a test gig
          </Button>
        )}
        {state === 'sending' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Sending…
          </p>
        )}
        {state === 'waiting' && (
          <div className="space-y-2">
            <p className="flex items-center gap-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span><strong className="text-foreground">Waiting</strong> — test sent to your inbox. If your filter is set, it forwards itself; give it a minute.</span>
            </p>
            <p className="text-xs text-muted-foreground">
              Nothing after 2 minutes? Forward it by hand from your inbox — that proves the
              pipeline too. Stuck? Check the usual culprits below.
            </p>
            <StuckHelp />
          </div>
        )}
        {cooldownMsg && <p className="text-xs text-warning">{cooldownMsg}</p>}
      </CardContent>
    </Card>
  );
};

/** EO-6: manual forward is a first-class path — zero setup, works today. */
const ManualForwardNote: React.FC<{ ingestAddress: string | null }> = ({ ingestAddress }) => (
  <p className="text-xs text-muted-foreground">
    No setup needed:{' '}
    <span className="text-foreground">forward any single gig email to your Flexzora address</span>{' '}
    and it lands on your board. Auto-forward just means you never have to.
    {ingestAddress && <> Address: <code className="rounded bg-muted px-1">{ingestAddress}</code></>}
  </p>
);

/** EO-6: "Stuck? The usual culprits" — reachable from every step and
 *  expanded inline on the test step's Waiting state. Never implies
 *  Flexzora can see the worker's inbox or provider settings. */
const StuckHelp: React.FC = () => (
  <details className="text-xs text-muted-foreground">
    <summary className="cursor-pointer font-medium text-foreground">Stuck? The usual culprits</summary>
    <ul className="mt-2 list-disc space-y-1 pl-5">
      <li><strong>Wrong Google account</strong> — the settings link opens account #1; if gigs arrive in another, switch accounts in Gmail (check the u/0 vs u/1 in the address bar).</li>
      <li><strong>Confirmation pending</strong> — Flexzora confirms automatically; if Gmail still shows the address pending after a few minutes, re-send the confirmation from Gmail settings (don't delete and re-add first). The confirmation goes to Flexzora, not to you — there's no code to hunt for.</li>
      <li><strong>Filter not firing</strong> — test with the exact filter string from the step; check "Forward it to" is checked and points at your Flexzora address. Filters don't apply retroactively — forward that one by hand.</li>
      <li><strong>Forwarding toggled off / admin block</strong> — Workspace or Microsoft 365 admins can disable external forwarding; manual forward still works.</li>
      <li><strong>Regenerated address?</strong> — if you regenerated your Flexzora address after setup, the old rule points at a dead address — update it to the current one shown in the app.</li>
      <li><strong>Yahoo free / iCloud app</strong> — Yahoo forwarding needs Mail Plus; iCloud rules need icloud.com in a browser. Manual forward works on both.</li>
    </ul>
  </details>
);

/** EO-5: "Email me these steps" — sends the provider-appropriate step list
 * to the caller's own confirmed email via send-setup-test. No ingest
 * address in the mail; it links back here to resume. Steps restart from
 * the beginning — nothing is saved, and the copy says so.
 */
const ResumeLinks: React.FC<{ provider: MailProvider }> = ({ provider }) => {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const sendSteps = async () => {
    setSending(true);
    const { data, error } = await supabase.functions.invoke('send-setup-test', {
      body: { kind: 'setup_steps', provider },
    });
    setSending(false);
    if (error || (data as { error?: string })?.error) {
      toast.error('Could not send the steps — try again.');
      return;
    }
    setSent(true);
    toast.success('Steps emailed to you — they link back here.');
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <button className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground disabled:opacity-50"
        onClick={sendSteps} disabled={sending || sent}>
        {sending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
        {sent ? 'Steps sent — check your inbox' : 'Email me these steps'}
      </button>
      <span>Steps restart from the beginning if you leave — nothing is saved.</span>
    </div>
  );
};

export default ForwardingSetup;

import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import WorkRecordClock from '@/components/work/WorkRecordClock';
import { toast } from 'sonner';
import { format } from 'date-fns';
import {
  Mail, Check, X, ArrowLeftRight, Loader2, Zap, Trash2, Plus,
  Link2, Copy, CheckCheck,
} from 'lucide-react';

/**
 * Gig-offer inbox — production-company offers ingested via email
 * forwarding (Resend inbound → email-ingest) or the Apps Script bridge
 * land here parsed and deduped. Workers
 * accept / decline / counter each one; accepting logs the call to their
 * calendar (which then pushes to Google Calendar automatically).
 * Auto-rules below let them pre-approve patterns like "always take rigging
 * calls from Rhino Staging" — evaluated server-side at ingest time.
 */

interface ParsedOffer {
  is_offer?: boolean;
  role?: string | null;
  company?: string | null;
  call_date?: string | null;
  end_date?: string | null;
  location?: string | null;
  rate?: number | null;
  notes?: string | null;
  counter_rate?: number;
}

interface GigOffer {
  id: string;
  source: string;
  sender: string | null;
  subject: string | null;
  body_excerpt: string | null;
  parsed: ParsedOffer;
  status: string;
  created_at: string;
}

interface OfferRule {
  id: string;
  name: string;
  enabled: boolean;
  match_sender: string | null;
  match_keywords: string[];
  action: 'accept' | 'decline' | 'counter';
  counter_rate: number | null;
  require_no_conflict: boolean;
}

const STATUS_STYLE: Record<string, string> = {
  new: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
  accepted: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  declined: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
  countered: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  conflict: 'bg-red-500/10 text-red-700 dark:text-red-300',
  expired: 'bg-zinc-500/10 text-zinc-500',
  converted: 'bg-purple-500/10 text-purple-700 dark:text-purple-300',
};

const OffersPage: React.FC = () => {
  const { profile } = useAuth();
  const [offers, setOffers] = useState<GigOffer[]>([]);
  const [rules, setRules] = useState<OfferRule[]>([]);
  const [loading, setLoading] = useState(true);

  const [acting, setActing] = useState<string | null>(null);
  const [showRuleDialog, setShowRuleDialog] = useState(false);
  // Gmail bridge: per-worker ingest token + inbox filters
  const [ingestToken, setIngestToken] = useState<string | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [regenLoading, setRegenLoading] = useState(false);
  const [companyFilter, setCompanyFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  // Single source for the ingest address — must match the Resend inbound
  // domain (inbound.flexzora.pro; MX on the `inbound` host →
  // receive.forge.rmta.net). Deliberately a subdomain: an MX on the root
  // would route ALL @flexzora.pro mail into Resend and block real email
  // hosting later. tokenFromRecipient only needs the uuid, so the
  // function needs no change if this ever moves again.
  const ingestAddress = ingestToken ? `crew-${ingestToken}@inbound.flexzora.pro` : null;

  // New-rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleSender, setRuleSender] = useState('');
  const [ruleKeywords, setRuleKeywords] = useState('');
  const [ruleAction, setRuleAction] = useState<'accept' | 'decline' | 'counter'>('accept');
  const [ruleRate, setRuleRate] = useState('');
  const [ruleNoConflict, setRuleNoConflict] = useState(true);
  // Pending accept that hit a schedule conflict — the dialog lets the
  // worker override explicitly (WO-7) or cancel with nothing written.
  const [conflictPrompt, setConflictPrompt] = useState<{
    offer: GigOffer;
    decision: 'accepted' | 'declined' | 'countered';
    counterRate?: number;
    events: { id: string; title: string | null; start_time: string | null; end_time: string | null }[];
  } | null>(null);

  const load = useCallback(async () => {
    if (!profile?.id) return;
    const [o, r, p] = await Promise.all([
      supabase.from('gig_offers').select('*').eq('worker_id', profile.id)
        .order('created_at', { ascending: false }).limit(100),
      supabase.from('offer_rules').select('*').eq('worker_id', profile.id)
        .order('created_at', { ascending: false }),
      supabase.from('profiles').select('gmail_ingest_token').eq('id', profile.id).single(),
    ]);
    setOffers((o.data ?? []) as GigOffer[]);
    setRules((r.data ?? []) as OfferRule[]);
    setIngestToken((p.data as { gmail_ingest_token?: string } | null)?.gmail_ingest_token ?? null);
    setLoading(false);
  }, [profile?.id]);

  useEffect(() => { load(); }, [load]);

  // Native Gmail API sync stays hidden until Google's restricted-scope
  // verification clears — the working ingest paths are calendar sync and
  // email forwarding (card below). The gmail-sync action remains in
  // google-connect for when verification lands.

  const decide = async (offer: GigOffer, decision: 'accepted' | 'declined' | 'countered', counterRate?: number, overrideConflict = false) => {
    setActing(offer.id);
    const { data, error } = await supabase.functions.invoke('google-connect', {
      body: {
        action: 'offer-action', offer_id: offer.id, decision, counter_rate: counterRate,
        ...(overrideConflict ? { override_conflict: true } : {}),
      },
    });
    setActing(null);
    if (error) { toast.error('Could not update offer'); return; }
    // A blocked accept comes back 200 with { ok:false, conflict } — surface
    // it as a confirm dialog instead of a toast so the worker sees what
    // they're overriding.
    const conflict = (data as { conflict?: { events?: { id: string; title: string | null; start_time: string | null; end_time: string | null }[] } } | null)?.conflict;
    if (conflict?.events?.length) {
      setConflictPrompt({ offer, decision, counterRate, events: conflict.events });
      return;
    }
    toast.success(decision === 'accepted' ? 'Accepted — added to your calendar' : `Offer ${decision}`);
    load();
  };

  const addRule = async () => {
    if (!profile?.id || !ruleName.trim()) return;
    // A rule must match something — empty sender AND empty keywords would
    // match every offer (catch-all auto-accept). The DB CHECK enforces
    // this too; the UI just fails faster with a readable message.
    const keywords = ruleKeywords.split(',').map((k) => k.trim()).filter(Boolean);
    if (!ruleSender.trim() && keywords.length === 0) {
      toast.error("Add a sender or at least one keyword — a rule can't match everything");
      return;
    }
    const { error } = await supabase.from('offer_rules').insert({
      worker_id: profile.id,
      name: ruleName.trim(),
      match_sender: ruleSender.trim() || null,
      match_keywords: keywords,
      action: ruleAction,
      counter_rate: ruleAction === 'counter' && ruleRate ? parseFloat(ruleRate) : null,
      require_no_conflict: ruleNoConflict,
    });
    if (error) { toast.error('Could not save rule'); return; }
    toast.success('Rule saved — applies to new offers');
    setShowRuleDialog(false);
    setRuleName(''); setRuleSender(''); setRuleKeywords(''); setRuleRate('');
    load();
  };

  const toggleRule = async (rule: OfferRule) => {
    await supabase.from('offer_rules').update({ enabled: !rule.enabled }).eq('id', rule.id);
    load();
  };

  const deleteRule = async (rule: OfferRule) => {
    await supabase.from('offer_rules').delete().eq('id', rule.id);
    load();
  };

  const regenerateToken = async () => {
    if (!profile?.id) return;
    setRegenLoading(true);
    const { data, error } = await supabase
      .from('profiles')
      .update({ gmail_ingest_token: crypto.randomUUID() })
      .eq('id', profile.id)
      .select('gmail_ingest_token')
      .single();
    setRegenLoading(false);
    if (error) { toast.error('Could not regenerate token'); return; }
    setIngestToken((data as { gmail_ingest_token?: string })?.gmail_ingest_token ?? null);
    toast.success('Token regenerated — update the script if it was already installed');
  };

  // Filter dimensions derived from whatever offers exist — company comes
  // from the LLM parse (falling back to sender), year from the parsed
  // call date (falling back to when the offer landed).
  const offerCompany = (o: GigOffer) => o.parsed?.company || o.sender || 'Unknown';
  const offerYear = (o: GigOffer) => {
    const d = o.parsed?.call_date ?? o.created_at;
    const y = new Date(d).getFullYear();
    return Number.isNaN(y) ? null : y;
  };
  const companies = Array.from(new Set(offers.map(offerCompany))).sort();
  const years = Array.from(new Set(offers.map(offerYear).filter((y): y is number => y !== null))).sort((a, b) => b - a);

  const pending = offers
    .filter((o) => o.status === 'new' || o.status === 'conflict')
    .filter((o) => companyFilter === 'all' || offerCompany(o) === companyFilter)
    .filter((o) => yearFilter === 'all' || String(offerYear(o)) === yearFilter);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
            <Mail className="h-7 w-7" /> Call offers
          </h1>
          <p className="text-muted-foreground mt-2">
            Gig offers from production companies, pulled from your Gmail and parsed automatically.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {companies.length > 1 && (
            <Select value={companyFilter} onValueChange={setCompanyFilter}>
              <SelectTrigger className="w-40"><SelectValue placeholder="All companies" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All companies</SelectItem>
                {companies.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {years.length > 1 && (
            <Select value={yearFilter} onValueChange={setYearFilter}>
              <SelectTrigger className="w-28"><SelectValue placeholder="All years" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All years</SelectItem>
                {years.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {/* WR-5: accepted offers become work_records — the self-mode clock
          (in/out/mark-done/confirm-hours) lives here until the Booked
          surface lands. Renders nothing when there are no records. */}
      {profile?.id && <WorkRecordClock workerId={profile.id} />}

      {loading ? (
        <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="h-24 bg-muted animate-pulse rounded-lg" />)}</div>
      ) : pending.length === 0 ? (
        <Card>
          <CardContent className="text-center py-12">
            <Mail className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
            <p className="font-medium">No pending offers</p>
            <p className="text-sm text-muted-foreground mt-1">
              Set up the Gmail bridge below (5 min, runs inside your own inbox),
              then offers from production companies show up here parsed and ready to answer.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {pending.map((o) => {
            const p = o.parsed ?? {};
            return (
              <Card key={o.id}>
                <CardContent className="pt-5">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge className={STATUS_STYLE[o.status] ?? ''}>{o.status}</Badge>
                        <Badge variant="outline" className="text-[10px]">{o.source}</Badge>
                        <span className="text-xs text-muted-foreground">
                          {format(new Date(o.created_at), 'MMM d, h:mm a')}
                        </span>
                      </div>
                      <p className="font-semibold mt-2">{p.role ?? o.subject ?? '(offer)'}</p>
                      <p className="text-sm text-muted-foreground">
                        {[p.company, o.sender].filter(Boolean).join(' · ')}
                      </p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-sm">
                        {p.call_date && !Number.isNaN(new Date(p.call_date).getTime()) &&
                          <span>📅 {format(new Date(p.call_date), 'MMM d, yyyy h:mm a')}</span>}
                        {p.location && <span>📍 {p.location}</span>}
                        {p.rate != null && <span>💲 ${p.rate}/hr</span>}
                      </div>
                      {o.body_excerpt && (
                        <p className="text-xs text-muted-foreground mt-2 line-clamp-2">{o.body_excerpt}</p>
                      )}
                      {p.notes && <p className="text-xs text-muted-foreground mt-1 italic">{p.notes}</p>}
                    </div>
                    <div className="flex flex-col gap-2 shrink-0">
                      <Button size="sm" disabled={acting === o.id}
                        onClick={() => decide(o, 'accepted')}>
                        <Check className="h-4 w-4 mr-1" /> Accept
                      </Button>
                      <Button size="sm" variant="outline" disabled={acting === o.id}
                        onClick={() => {
                          const rate = window.prompt('Counter rate ($/hr):', p.rate?.toString() ?? '');
                          if (rate === null) return;
                          decide(o, 'countered', parseFloat(rate) || undefined);
                        }}>
                        <ArrowLeftRight className="h-4 w-4 mr-1" /> Counter
                      </Button>
                      <Button size="sm" variant="ghost" disabled={acting === o.id}
                        onClick={() => decide(o, 'declined')}>
                        <X className="h-4 w-4 mr-1" /> Decline
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Email forwarding — the no-OAuth ingest path. gmail.readonly is a
          restricted Google scope blocked until verification, so instead of
          Flexzora reading Gmail via API, the worker's own Gmail filter
          forwards only offer-looking mail to their private ingest address.
          ~3 minutes in Gmail settings, no code, no consent screen. Token
          is per-worker, revocable, and embedded in the address itself. */}
      <Card className="mt-8 border-amber-400/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Link2 className="h-5 w-5 text-amber-400" /> Forward offers to Flexzora</CardTitle>
          <CardDescription>
            Have Gmail send only gig-offer emails to your private Flexzora address —
            no passwords, no app passwords, no Google permissions needed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ol className="text-sm text-muted-foreground space-y-1.5 list-decimal list-inside">
            <li>In Gmail: <span className="text-foreground">Settings → See all settings → Forwarding and POP/IMAP</span> → Add forwarding address</li>
            <li>Enter your private address below — Gmail emails it a confirmation, which Flexzora confirms automatically</li>
            <li>Create a filter for offer mail (e.g. <code className="text-xs bg-muted px-1 rounded">subject:(gig OR call OR crew) OR from:(staging OR productions)</code>) → choose <span className="text-foreground">Forward it to</span> your address</li>
          </ol>
          <div className="flex items-center gap-2">
            <code className="flex-1 text-xs bg-muted rounded px-3 py-2 truncate">
              {ingestAddress ?? '…'}
            </code>
            <Button size="sm" variant="outline" onClick={async () => {
              if (!ingestAddress) return;
              await navigator.clipboard.writeText(ingestAddress);
              setTokenCopied(true);
              setTimeout(() => setTokenCopied(false), 2000);
            }} disabled={!ingestToken}>
              {tokenCopied ? <CheckCheck className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </Button>
            <Button size="sm" variant="ghost" onClick={regenerateToken} disabled={regenLoading}>
              {regenLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Regenerate'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Only emails matching your filter are forwarded — the rest of your inbox never leaves Gmail.
            Prefer a script instead? <a href="/gmail-bridge.gs" download className="text-amber-400 hover:underline">Download the Apps Script bridge</a> as a fallback.
          </p>
        </CardContent>
      </Card>

      {/* Auto-rules */}
      <Card className="mt-8">
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2"><Zap className="h-5 w-5" /> Auto-rules</CardTitle>
            <CardDescription>
              Pre-approve offer patterns — e.g. "accept any rigging call from Rhino Staging." Rules run when new offers sync in.
            </CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => setShowRuleDialog(true)}>
            <Plus className="h-4 w-4 mr-1" /> New rule
          </Button>
        </CardHeader>
        <CardContent>
          {rules.length === 0 ? (
            <p className="text-sm text-muted-foreground">No rules yet — every offer waits for you.</p>
          ) : (
            <div className="space-y-2">
              {rules.map((r) => (
                <div key={r.id} className="flex items-center justify-between rounded-lg border border-border/60 p-3">
                  <div>
                    <p className="font-medium text-sm">{r.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.match_sender ? `from ~"${r.match_sender}"` : 'any sender'}
                      {r.match_keywords?.length ? ` · keywords: ${r.match_keywords.join(', ')}` : ''}
                      {' '}→ <Badge variant="secondary" className="text-[10px]">{r.action}{r.counter_rate ? ` @ $${r.counter_rate}` : ''}</Badge>
                      {r.require_no_conflict && ' · skips schedule conflicts'}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => toggleRule(r)}>
                      {r.enabled ? 'On' : 'Off'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => deleteRule(r)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={showRuleDialog} onOpenChange={setShowRuleDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New auto-rule</DialogTitle>
            <DialogDescription>Matching offers are handled automatically the next time Gmail syncs.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Rule name</Label>
              <Input value={ruleName} onChange={(e) => setRuleName(e.target.value)} placeholder="Rhino rigging calls" />
            </div>
            <div>
              <Label>Sender contains (optional)</Label>
              <Input value={ruleSender} onChange={(e) => setRuleSender(e.target.value)} placeholder="rhino staging or bookings@rhino.com" />
            </div>
            <div>
              <Label>Keywords (comma-separated, optional)</Label>
              <Input value={ruleKeywords} onChange={(e) => setRuleKeywords(e.target.value)} placeholder="rigging, a2, load-in" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Action</Label>
                <Select value={ruleAction} onValueChange={(v) => setRuleAction(v as typeof ruleAction)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="accept">Accept</SelectItem>
                    <SelectItem value="decline">Decline</SelectItem>
                    <SelectItem value="counter">Counter</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {ruleAction === 'counter' && (
                <div>
                  <Label>Counter rate ($/hr)</Label>
                  <Input type="number" value={ruleRate} onChange={(e) => setRuleRate(e.target.value)} placeholder="55" />
                </div>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={ruleNoConflict} onChange={(e) => setRuleNoConflict(e.target.checked)} />
              Skip auto-action if the call overlaps my calendar
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRuleDialog(false)}>Cancel</Button>
            <Button onClick={addRule} disabled={!ruleName.trim()}>Save rule</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* WO-7: accept blocked by a schedule conflict — the worker sees
          exactly what overlaps and can override explicitly or cancel. */}
      <Dialog open={!!conflictPrompt} onOpenChange={(open) => { if (!open) setConflictPrompt(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Schedule conflict</DialogTitle>
            <DialogDescription>
              This call overlaps {conflictPrompt?.events.length === 1 ? 'an existing event' : 'existing events'} — accepting anyway will double-book you.
            </DialogDescription>
          </DialogHeader>
          <ul className="text-sm space-y-1.5">
            {conflictPrompt?.events.map((ev) => (
              <li key={ev.id}>
                <span className="font-medium">{ev.title ?? 'Untitled event'}</span>
                {ev.start_time && (
                  <span className="text-muted-foreground">
                    {' — '}{format(new Date(ev.start_time), 'MMM d, h:mm a')}
                    {ev.end_time ? ` – ${format(new Date(ev.end_time), 'h:mm a')}` : ''}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConflictPrompt(null)}>Cancel</Button>
            <Button onClick={() => {
              const p = conflictPrompt;
              setConflictPrompt(null);
              if (p) void decide(p.offer, p.decision, p.counterRate, true);
            }}>Accept anyway</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default OffersPage;

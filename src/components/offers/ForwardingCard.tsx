import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from 'sonner';
import { Link2, Copy, CheckCheck, Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { FILTER_QUERY, ingestAddressFor } from '@/lib/forwarding';

/**
 * Email-forwarding setup card — the no-OAuth ingest path. gmail.readonly is
 * a restricted Google scope blocked until verification, so instead of
 * Flexzora reading a mailbox via API, the worker's own mail provider
 * forwards only offer-looking mail to their private ingest address. Works
 * from any inbox that can auto-forward; Gmail steps below are the worked
 * example, not a requirement. Token is per-worker, revocable, and embedded
 * in the address itself.
 *
 * Shared across OffersPage, the offers empty state, WorkerDashboard (until
 * the first offer arrives), and Integrations — one implementation, one
 * address, everywhere. Self-fetches the token so each surface can drop it
 * in without prop plumbing.
 */
const ForwardingCard: React.FC<{ className?: string }> = ({ className }) => {
  const { profile } = useAuth();
  const [ingestToken, setIngestToken] = useState<string | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [regenLoading, setRegenLoading] = useState(false);

  // Single source for the ingest address — must match the Resend inbound
  // domain (inbound.flexzora.pro; MX on the `inbound` host →
  // receive.forge.rmta.net). Deliberately a subdomain: an MX on the root
  // would route ALL @flexzora.pro mail into Resend and block real email
  // hosting later. tokenFromRecipient only needs the uuid, so the
  // function needs no change if this ever moves again.
  const ingestAddress = ingestToken ? ingestAddressFor(ingestToken) : null;

  useEffect(() => {
    if (!profile?.id) return;
    let cancelled = false;
    supabase.from('profiles').select('gmail_ingest_token').eq('id', profile.id).single()
      .then(({ data }) => {
        if (!cancelled) {
          setIngestToken((data as { gmail_ingest_token?: string } | null)?.gmail_ingest_token ?? null);
        }
      });
    return () => { cancelled = true; };
  }, [profile?.id]);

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
    toast.success('Address regenerated — update your forwarding rule if one was already set');
  };

  return (
    <Card className={className ?? 'border-primary/30'}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Link2 className="h-5 w-5 text-primary" /> Forward offers to Flexzora</CardTitle>
        <CardDescription>
          Have your email provider send only gig-offer emails to your private Flexzora address —
          no passwords, no app passwords, no inbox access needed.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ol className="text-sm text-muted-foreground space-y-1.5 list-decimal list-inside">
          <li>Set up forwarding in your mail provider — example in Gmail: <span className="text-foreground">Settings → See all settings → Forwarding and POP/IMAP</span> → Add forwarding address</li>
          <li>Enter your private address below — your provider emails it a confirmation, which Flexzora confirms automatically</li>
          <li>Create a filter for offer mail (e.g. <code className="text-xs bg-muted px-1 rounded">{FILTER_QUERY}</code>) → choose <span className="text-foreground">Forward it to</span> your address</li>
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
          No setup needed: forward any single gig email to your Flexzora address and it lands
          on your board — auto-forwarding is just the upgrade that does it for you.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild size="sm" variant="secondary" className="min-h-[44px] sm:min-h-0">
            <Link to="/offers/setup">Step-by-step setup</Link>
          </Button>
          <p className="text-xs text-muted-foreground">
            Only emails matching your filter are forwarded — the rest of your inbox never leaves your mail provider.
            Prefer a script instead? <a href="/gmail-bridge.gs" download className="text-primary hover:underline">Download the Apps Script bridge</a> as a fallback.
          </p>
        </div>
      </CardContent>
    </Card>
  );
};

export default ForwardingCard;

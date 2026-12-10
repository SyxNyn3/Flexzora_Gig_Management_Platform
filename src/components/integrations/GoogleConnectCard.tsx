import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CalendarDays, CheckCircle2, HardDrive, Loader2, Mail, RefreshCw, FileSpreadsheet, Unplug, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';

/**
 * Native Google connect — the OAuth grant currently covers Calendar only.
 * Gmail offer ingestion runs through email forwarding instead (the
 * gmail.readonly scope is restricted and blocked until Google verifies
 * the app); Drive and Sheets are roadmap items, not granted scopes.
 * This card only claims what the connection actually delivers.
 */
const GOOGLE_APPS = [
  { icon: CalendarDays, name: 'Google Calendar', desc: 'Shifts push to your calendar; Google events import back.', status: 'live' as const },
  { icon: Mail, name: 'Gmail', desc: 'Offer mail arrives by forwarding — no Google permission needed.', status: 'forwarding' as const },
  { icon: HardDrive, name: 'Google Drive', desc: 'Deal memos, W-9s, and receipts — coming soon.', status: 'soon' as const },
  { icon: FileSpreadsheet, name: 'Google Sheets', desc: 'Roster import and timesheet export — coming soon.', status: 'soon' as const },
];

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  live: { label: 'Connected', cls: 'text-emerald-500' },
  forwarding: { label: 'Forwarding', cls: 'text-amber-500' },
  soon: { label: 'Soon', cls: 'text-muted-foreground' },
};

const GoogleConnectCard: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!user) { setConnected(false); return; }
    const { data, error } = await supabase.functions.invoke('google-connect', {
      body: { action: 'status' },
    });
    if (!error && data) {
      setConnected(!!data.connected);
      setEmail(data.google_email ?? null);
      setLastSyncAt(data.last_sync_at ?? null);
      setLastSyncError(data.last_sync_error ?? null);
    } else {
      setConnected(false);
    }
  }, [user]);

  useEffect(() => { refresh(); }, [refresh]);

  const call = async (action: string) => {
    setBusy(action);
    try {
      const { data, error } = await supabase.functions.invoke('google-connect', {
        body: { action, return_to: window.location.pathname },
      });
      if (error) throw error;
      if (action === 'start') {
        if (!data?.url) throw new Error('No authorize URL returned');
        window.location.href = data.url;
        return; // navigating away — keep spinner state
      }
      // Report real counts — never a blanket success toast.
      if (action === 'sync') {
        const failed = Array.isArray(data?.failed) ? data.failed.length : 0;
        if (failed > 0) {
          toast.warning(`Pushed ${data?.synced ?? 0} events — ${failed} failed (see function logs)`);
        } else {
          toast.success(`Pushed ${data?.synced ?? 0} events to Google Calendar`);
        }
      } else if (action === 'pull') {
        toast.success(`Imported ${data?.imported ?? 0} new, updated ${data?.updated ?? 0} Google events`);
      } else if (action === 'disconnect') {
        toast.success('Google account disconnected');
      }
      await refresh();
    } catch (e) {
      let detail = '';
      try {
        const ctx = (e as { context?: Response }).context;
        if (ctx) {
          const body = await ctx.clone().json();
          // Gateway errors carry `message`; our functions return `error`.
          detail = body?.error ?? body?.message ?? '';
        }
      } catch { /* ignore */ }
      toast.error(detail || `Google connect failed: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
    setBusy(null);
  };

  return (
    <div className="rounded-lg border border-primary/30 bg-card/50 p-4">
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center shrink-0">
          <CalendarDays className="h-5 w-5 text-muted-foreground" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-medium flex items-center gap-1.5">
            Google account
            {connected && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
            {connected && <Badge variant="secondary" className="text-[10px]">Native</Badge>}
          </p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {connected
              ? `Connected as ${email ?? 'your Google account'} — Calendar syncs both ways.`
              : 'Connect Google to sync your Flexzora calendar with Google Calendar.'}
          </p>
          {connected && (lastSyncAt || lastSyncError) && (
            <p className={`text-[11px] mt-1 ${lastSyncError ? 'text-amber-500' : 'text-muted-foreground'}`}>
              {lastSyncError
                ? `Last sync issue: ${lastSyncError}`
                : `Last synced ${new Date(lastSyncAt!).toLocaleString()}`}
            </p>
          )}
        </div>
      </div>

      <div className="grid sm:grid-cols-2 gap-2 mt-3">
        {GOOGLE_APPS.map(({ icon: Icon, name, desc, status }) => (
          <div key={name} className="flex items-start gap-2 rounded-md bg-muted/40 p-2.5">
            <Icon className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium flex items-center gap-1.5">
                {name}
                <span className={`text-[10px] font-normal ${STATUS_BADGE[status].cls}`}>
                  {STATUS_BADGE[status].label}
                </span>
              </p>
              <p className="text-[11px] text-muted-foreground leading-snug">{desc}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 mt-3">
        {connected === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : connected ? (
          <>
            <Button size="sm" variant="outline" disabled={busy !== null}
              onClick={() => call('sync')}>
              {busy === 'sync' ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <RefreshCw className="h-4 w-4 mr-1" />}
              Push calendar
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== null}
              onClick={() => call('pull')}>
              {busy === 'pull' ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <CalendarDays className="h-4 w-4 mr-1" />}
              Import calendar
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== null}
              onClick={() => navigate('/offers')}>
              <Mail className="h-4 w-4 mr-1" />
              Set up offer forwarding
              <ArrowRight className="h-3 w-3 ml-1" />
            </Button>
            <Button size="sm" variant="ghost" disabled={busy !== null}
              onClick={() => call('disconnect')}>
              {busy === 'disconnect' ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Unplug className="h-4 w-4 mr-1" />}
              Disconnect
            </Button>
          </>
        ) : (
          <Button size="sm" disabled={busy !== null} onClick={() => call('start')}>
            {busy === 'start' ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            Connect Google account
          </Button>
        )}
      </div>
    </div>
  );
};

export default GoogleConnectCard;

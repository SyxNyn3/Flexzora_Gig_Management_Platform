import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { Clock, Loader2 } from 'lucide-react';

/**
 * WR-5: self-mode clock + completion controls for work_records — the
 * booking records email offers convert into. Self-mode clock lives on
 * the record (no timesheet, no geofence, no approver); every action goes
 * through the owner-checked SECURITY DEFINER RPCs, never a table write.
 * Renders nothing when the worker has no booked/completed records.
 */

interface WorkRecord {
  id: string;
  title: string | null;
  company_name: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  completed_at: string | null;
  hours_confirmed_at: string | null;
  break_minutes: number;
}

const WorkRecordClock: React.FC<{ workerId: string }> = ({ workerId }) => {
  const [records, setRecords] = useState<WorkRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('work_records')
      .select('id,title,company_name,starts_at,ends_at,status,clock_in_at,clock_out_at,completed_at,hours_confirmed_at,break_minutes')
      .eq('worker_id', workerId)
      .in('status', ['booked', 'completed'])
      .order('starts_at', { ascending: true })
      .limit(30);
    setRecords((data ?? []) as WorkRecord[]);
  }, [workerId]);

  useEffect(() => { load(); }, [load]);

  const act = async (rec: WorkRecord, fn: string, args: Record<string, unknown>, done: string) => {
    setBusy(rec.id);
    const { error } = await supabase.rpc(fn, { p_id: rec.id, ...args });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    toast.success(done);
    load();
  };

  // Optional break minutes — worker-entered per WR-5 (lunch policy is P4-2).
  const breakArg = () => {
    const raw = window.prompt('Break minutes (optional, blank for none):', '');
    if (raw === null) return null; // cancelled
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  if (records.length === 0) return null;

  return (
    <div className="mb-6">
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
        <Clock className="h-4 w-4" /> Your bookings
      </h2>
      <div className="space-y-2">
        {records.map((r) => {
          const onClock = !!r.clock_in_at && !r.clock_out_at;
          const done = r.status === 'completed';
          return (
            <Card key={r.id}>
              <CardContent className="py-3 px-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate">
                    {r.title ?? 'Gig'}{r.company_name ? ` — ${r.company_name}` : ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {format(new Date(r.starts_at), 'EEE MMM d, h:mm a')}
                    {r.clock_in_at && ` · in ${format(new Date(r.clock_in_at), 'h:mm a')}`}
                    {r.clock_out_at && ` · out ${format(new Date(r.clock_out_at), 'h:mm a')}`}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {done && !r.hours_confirmed_at && (
                    <Button size="sm" variant="outline" disabled={busy === r.id}
                      onClick={() => {
                        const b = breakArg();
                        if (b === null) return;
                        act(r, 'confirm_work_record_hours', b === undefined ? {} : { p_break_minutes: b }, 'Hours confirmed');
                      }}>
                      Confirm hours
                    </Button>
                  )}
                  {done && r.hours_confirmed_at && (
                    <Badge variant="secondary" className="text-[10px]">Hours confirmed</Badge>
                  )}
                  {!done && !r.clock_in_at && (
                    <>
                      <Button size="sm" disabled={busy === r.id}
                        onClick={() => act(r, 'clock_work_record', { p_kind: 'in' }, 'Clocked in')}>
                        {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Clock in'}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy === r.id}
                        onClick={() => {
                          const b = breakArg();
                          if (b === null) return;
                          act(r, 'complete_work_record', b === undefined ? {} : { p_break_minutes: b }, 'Marked complete');
                        }}>
                        Mark done
                      </Button>
                    </>
                  )}
                  {onClock && (
                    <Button size="sm" variant="destructive" disabled={busy === r.id}
                      onClick={() => act(r, 'clock_work_record', { p_kind: 'out' }, 'Clocked out — completed')}>
                      {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Clock out'}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
};

export default WorkRecordClock;

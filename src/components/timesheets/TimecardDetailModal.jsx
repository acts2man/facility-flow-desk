import React, { useState } from 'react';
import { useAuth } from '@/lib/AuthContext';
import { useToast } from '@/components/ui/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { PenLine } from 'lucide-react';
import * as api from '@/lib/timesheetsData';

// ── Audited view/edit of a submitted / signed timecard ──────────────────────
// The single timecard viewer, shared by the Timesheets page and the staff
// profile's Timesheet History (do not build a second viewer). `row` is a
// loadPeriod-shaped row (must carry `row.tc`). The signature is never
// overwritten; every clock/break edit is logged via updateTimecardWithAudit.
export default function TimecardDetailModal({ row, onClose, onSaved }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const tc = row.tc;
  const startHHMM = api.laHHMM(row.scheduledStart);
  const [clockIn, setClockIn] = useState(api.laHHMM(tc.clock_in) || '');
  const [clockOut, setClockOut] = useState(api.laHHMM(tc.clock_out) || '');
  const cols = [['break1_out', 'break1_in'], ['break2_out', 'break2_in'], ['break3_out', 'break3_in']];
  const nBreaks = Math.min(row.breakCount || 0, cols.length);
  const [breaks, setBreaks] = useState(
    // Break columns are bare Postgres `time` ("11:00:00"); wall24 reads those
    // as-is (laHHMM only understands timestamps and would blank them).
    cols.slice(0, nBreaks).map(([o, i]) => ({ out: api.wall24(tc[o]) || '', in: api.wall24(tc[i]) || '' }))
  );
  const [saving, setSaving] = useState(false);
  const setBreak = (idx, key, val) => setBreaks(prev => prev.map((b, i) => (i === idx ? { ...b, [key]: val } : b)));

  const submit = async () => {
    setSaving(true);
    try {
      const changes = {};
      const ci = clockIn ? api.anchorWall(row.workDate, clockIn, null) : null;
      const co = clockOut ? api.anchorWall(row.workDate, clockOut, startHHMM) : null;
      if (ci !== tc.clock_in) changes.clock_in = ci;
      if (co !== tc.clock_out) changes.clock_out = co;
      // Breaks are `time` columns: send "HH:MM:SS" (or null), never the
      // anchorWall timestamp used for clock_in/clock_out above. Compare on the
      // same normalised form so an untouched "11:00:00" is not re-written.
      breaks.forEach((b, i) => {
        const [o, inn] = cols[i];
        const outv = api.toTimeOnly(b.out);
        const inv = api.toTimeOnly(b.in);
        if (outv !== api.toTimeOnly(tc[o])) changes[o] = outv;
        if (inv !== api.toTimeOnly(tc[inn])) changes[inn] = inv;
      });
      await api.updateTimecardWithAudit(tc, changes, user);
      toast({ title: 'Timecard updated', description: 'Original values preserved; change recorded in the audit trail.' });
      onSaved();
    } catch (e) {
      toast({ title: 'Could not update', description: String(e?.message || e), variant: 'destructive' });
    } finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit timecard — {row.caregiverName}</DialogTitle>
          <DialogDescription>
            {row.homeName} · {api.fmtDate(row.workDate)} · scheduled {api.fmtSpan(row.scheduledStart, row.scheduledEnd)}
          </DialogDescription>
        </DialogHeader>
        {row.signatureName && (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs flex items-center gap-2">
            <PenLine className="w-4 h-4 text-muted-foreground shrink-0" />
            <span>Signed by <b>{row.signatureName}</b>{row.signedAt ? ` · ${api.fmtDateTime(row.signedAt)} PT` : ''}. The signature is never overwritten; edits are logged.</span>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="rounded bg-muted/40 px-2 py-1">Original in: <b>{api.fmtTime(tc.clock_in) || '—'}</b></div>
          <div className="rounded bg-muted/40 px-2 py-1">Original out: <b>{api.fmtTime(tc.clock_out) || '—'}</b></div>
        </div>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Actual start</Label><Input type="time" value={clockIn} onChange={e => setClockIn(e.target.value)} /></div>
            <div><Label className="text-xs">Actual end</Label><Input type="time" value={clockOut} onChange={e => setClockOut(e.target.value)} /></div>
          </div>
          {breaks.map((b, i) => (
            <div key={i} className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Break {i + 1} out</Label><Input type="time" value={b.out} onChange={e => setBreak(i, 'out', e.target.value)} /></div>
              <div><Label className="text-xs">Break {i + 1} in</Label><Input type="time" value={b.in} onChange={e => setBreak(i, 'in', e.target.value)} /></div>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving ? 'Saving…' : 'Save change'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

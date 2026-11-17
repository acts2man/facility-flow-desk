import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/AuthContext';
import { useToast } from '@/components/ui/use-toast';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { MultiSelect } from '@/components/ui/multi-select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  AlertTriangle, Download, Clock, CheckCircle2, XCircle, PenLine,
  Moon, UserPlus, Send, ClipboardCheck, Lock, ShieldAlert, FileWarning,
  ChevronUp, ChevronDown, ChevronsUpDown, RotateCcw, FileText,
  MailCheck, Loader2, Ban, FileDown, ExternalLink, Layers, Eye, Wallet, Phone, CalendarClock,
} from 'lucide-react';
import * as api from '@/lib/timesheetsData';
import PayPeriodBanner from '@/components/scheduling/PayPeriodBanner';
import { rejectTimecard } from '@/lib/timecardReject';
import RejectTimecardDialog from '@/components/timesheets/RejectTimecardDialog';
import TimecardDetailModal from '@/components/timesheets/TimecardDetailModal';
import ExtendDeadlineDialog from '@/components/timesheets/ExtendDeadlineDialog';
import {
  StatusBadge, CancelledBadge, CHIP_TONE, ATTENTION_FLAGS, attentionFlagsFor, attentionSeverity,
  nameToneClass, AttentionChips, fmtDuration, TimesheetDrawer, SourceCell,
  BoardBlockNotice,
} from '@/components/timesheets/timesheetView';
// The office's "Resend link". It RE-SENDS the token the caregiver already has
// whenever that link is still live, and mints a new one (through the same
// targeted-send wrapper both scheduling boards use — one module owns the invoke,
// the auth and the skip vocabulary) only when there is nothing usable.
import { resendTimesheetLink, rowHasReusableLink, notDueYetRefusalMessage } from '@/lib/timesheetLinkResend';
import { canApproveDoubleShift } from '@/lib/permissions';
import { useAdjustmentScope } from '@/lib/useAdjustmentScope';
import DoubleShiftBadge from '@/components/workforce/DoubleShiftBadge';
import PayrollAdjustmentDialog from '@/components/workforce/PayrollAdjustmentDialog';

// `cancelled` is deliberately NOT a timecard status — it is the SHIFT's recorded
// state (schedule_assignment.status), so it is matched off r.cancelled rather
// than r.statusKey (see `filtered`). It earns a place in this list because the
// office needs to reach these rows on purpose: "why is this off my list" is
// answered by the shift's cancellation note, and there is otherwise no way to
// find a shift that has correctly stopped being counted.
const CANCELLED_FILTER = 'cancelled';
// "Not submitted" used to be ONE option covering every shift with no timecard —
// the 56 that were genuinely late and the 432 that had simply not happened yet.
// It is replaced by the three states it was conflating, each matched off the
// SHIFT's recorded start/end rather than off the absence of a timecard. Nothing
// becomes unreachable: every row that answered "Not submitted" still answers one
// of these three.
const DUE_FILTERS = [api.DUE_PAST, api.DUE_IN_PROGRESS, api.DUE_NOT_YET];
const STATUS_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: api.DUE_PAST, label: 'Past due (no timesheet)' },
  { value: api.DUE_IN_PROGRESS, label: 'In progress' },
  { value: api.DUE_NOT_YET, label: 'Not due yet' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'admin_manual', label: 'Entered by office' },
  { value: CANCELLED_FILTER, label: 'Cancelled' },
];

// The screen re-reads the clock rather than trusting the fetch. A shift becomes
// past due the moment it ends (06:59 for the live-in), and the office leaves this
// page open for hours — pinning the split to fetch time would leave the tiles and
// the tabs describing a shift that ended an hour ago.
function useNowTick(everyMs = 60000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

// ── Grouping by home ────────────────────────────────────────────────────────
// This page is photographed and pasted into a Teams chat, so vertical space is
// the scarce resource: repeating "#12 Golden Heritage Senior Care III" on every
// one of a home's rows is the same fact fourteen times, and it pushes the next
// home off the screen. Group the rows instead and say the home once, as a
// heading.
//
// Order WITHIN a home is whatever the caller already sorted; only the GROUPS are
// reordered, by home number (numerically — see api.compareHome).
function groupRowsByHome(rows) {
  const groups = new Map();
  rows.forEach(r => {
    // Keyed on facilityId, falling back to the name so a row that somehow
    // carries no facility id still lands in a group rather than vanishing.
    const key = r.facilityId || `name:${r.homeName || ''}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, homeName: r.homeName, homeNumber: r.homeNumber, rows: [] };
      groups.set(key, g);
    }
    g.rows.push(r);
  });
  return Array.from(groups.values()).sort(api.compareHome);
}

// The heading that replaces a repeated Home column.
function HomeHeadingRow({ group, colSpan }) {
  const n = group.rows.length;
  return (
    <TableRow className="bg-muted/70 hover:bg-muted/70 border-t-2 border-border">
      <TableCell colSpan={colSpan} className="py-1.5">
        <span className="text-sm font-semibold">{api.homeLabel(group)}</span>
        <span className="ml-2 text-xs text-muted-foreground font-normal">{n} shift{n === 1 ? '' : 's'}</span>
      </TableCell>
    </TableRow>
  );
}

// "Aug 8 – Aug 21, 2026" — the year said once when both ends share it. A
// screenshot with no date range on it is unreadable a week later.
function fmtDateRange(from, to) {
  if (!from && !to) return null;
  if (from && to) {
    const a = api.fmtDate(from), b = api.fmtDate(to);
    const ya = a.slice(-4);
    return ya === b.slice(-4) ? `${a.replace(`, ${ya}`, '')} – ${b}` : `${a} – ${b}`;
  }
  return from ? `From ${api.fmtDate(from)}` : `Through ${api.fmtDate(to)}`;
}

// ── Screenshot header ───────────────────────────────────────────────────────
// The office photographs this view and sends it to an admin overseer who has no
// other context: the picture itself has to say which list it is, which homes are
// in it, over which dates, and how many rows. Without that, a screenshot of
// three homes is indistinguishable from a screenshot of all of them.
//
// Deliberately NO parent-company name and no group branding anywhere in here.
// Each overseer receives only their own homes, and the LLCs are presented to
// caregivers as unrelated employers; listing homes side by side is fine for an
// internal office view, but a common-owner label over them is not.
function ViewHeading({ viewLabel, homes, allHomesCount, from, to, shown, total, extra }) {
  const range = fmtDateRange(from, to);
  const homesText = homes.length
    ? homes.map(h => api.homeLabel(h)).join(', ')
    : `All homes${allHomesCount ? ` (${allHomesCount})` : ''}`;
  return (
    <div className="mb-2 space-y-0.5">
      <div className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
        <span className="font-semibold text-foreground">{viewLabel}</span>
        <span className="text-muted-foreground">·</span>
        <span className={homes.length ? 'font-medium text-foreground' : 'text-muted-foreground'}>{homesText}</span>
        {range && <><span className="text-muted-foreground">·</span><span className="text-muted-foreground">{range}</span></>}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          Showing <b className="text-foreground">{shown}</b> of {total} shift{total === 1 ? '' : 's'} in this view.
        </span>
        {extra}
      </div>
    </div>
  );
}

// `sub` is the small line under the label. It exists for one tile in particular:
// Past due dropped from 488 to 56 the day this changed, and a number that falls
// by 432 with no explanation reads as data loss. Saying "39 in progress · 393 not
// due yet" on the face of the tile makes the drop an ANSWER, and it survives
// being photographed and pasted into a chat with no other context.
function Tile({ icon: Icon, label, value, tone, sub = null }) {
  const toneCls = {
    default: 'text-foreground',
    warn: 'text-amber-600 dark:text-amber-400',
    danger: 'text-red-600 dark:text-red-400',
    ok: 'text-green-600 dark:text-green-400',
  }[tone] || 'text-foreground';
  return (
    <Card>
      <CardContent className="p-4 flex items-center justify-between">
        <div>
          <div className={`text-2xl font-bold ${toneCls}`}>{value}</div>
          <div className="text-xs text-muted-foreground font-medium mt-0.5">{label}</div>
          {sub && <div className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{sub}</div>}
        </div>
        <Icon className={`w-6 h-6 ${toneCls} opacity-60`} />
      </CardContent>
    </Card>
  );
}

// ── Office-entry modal (Enter for caregiver) ────────────────────────────────
function EnterModal({ row, onClose, onSaved }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const startHHMM = api.laHHMM(row.scheduledStart) || '07:00';
  const endHHMM = api.laHHMM(row.scheduledEnd) || '06:59';
  const [clockIn, setClockIn] = useState(startHHMM);
  const [clockOut, setClockOut] = useState(endHHMM);
  const nBreaks = Math.min(row.breakCount || 0, api.STANDARD_BREAKS.length);
  const [breaks, setBreaks] = useState(
    api.STANDARD_BREAKS.slice(0, nBreaks).map(([o, i]) => ({ out: o, in: i }))
  );
  const [reasonCode, setReasonCode] = useState('');
  const [reasonNote, setReasonNote] = useState('');
  const [saving, setSaving] = useState(false);

  const setBreak = (idx, key, val) => setBreaks(prev => prev.map((b, i) => (i === idx ? { ...b, [key]: val } : b)));

  const submit = async () => {
    if (!reasonCode) { toast({ title: 'Reason required', description: 'Pick why the office is entering this timecard.', variant: 'destructive' }); return; }
    if (reasonCode === 'other' && !reasonNote.trim()) { toast({ title: 'Note required', description: 'Add a note for "Other".', variant: 'destructive' }); return; }
    setSaving(true);
    try {
      await api.createManualTimecard({ row, reasonCode, reasonNote: reasonNote.trim(), times: { clock_in: clockIn, clock_out: clockOut }, breaks, user });
      toast({ title: 'Timecard entered', description: `${row.caregiverName} · ${api.fmtDate(row.workDate)} — pending approval.` });
      onSaved();
    } catch (e) {
      toast({ title: 'Could not save', description: String(e?.message || e), variant: 'destructive' });
    } finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Enter timecard for {row.caregiverName}</DialogTitle>
          <DialogDescription>
            {api.homeLabel(row)}{row.llcName ? ` · ${row.llcName}` : ''} · {api.fmtDate(row.workDate)} · scheduled {api.fmtSpan(row.scheduledStart, row.scheduledEnd)}
          </DialogDescription>
        </DialogHeader>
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
          <div>
            <Label className="text-xs">Reason (required)</Label>
            <Select value={reasonCode} onValueChange={setReasonCode}>
              <SelectTrigger><SelectValue placeholder="Select a reason…" /></SelectTrigger>
              <SelectContent>
                {api.MANUAL_REASON_CODES.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Note{reasonCode === 'other' ? ' (required)' : ' (optional)'}</Label>
            <Textarea value={reasonNote} onChange={e => setReasonNote(e.target.value)} rows={2} placeholder="Add context…" />
          </div>
          <p className="text-[11px] text-muted-foreground">
            Saved as an office entry (not signed by the caregiver), attributed to {row.llcName || 'this home'}, pending approval.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving ? 'Saving…' : 'Save timecard'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The audited timecard viewer/editor lives in its own file so the staff
// profile's Timesheet History can reuse the exact same drawer — see
// components/timesheets/TimecardDetailModal.jsx.

// ── Approve / adjust a double shift on one timecard ─────────────────────────
// Rendered ONLY for authorized roles (executive_director / home_director /
// office_manager / app_manager — see canApproveDoubleShift). The checkbox sets
// pay_days=2.0 and requires a free-text reason; unchecking reverts to 1.0 and
// clears the reason/approver. Approver + timestamp are stamped server-side by
// api.setDoubleShift. The checkbox is DISABLED once the card is pay-locked
// (on a disbursement batch, already paid, or its period locked/finalized).
function DoubleShiftDialog({ row, period, onClose, onSaved }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const tc = row.tc;
  const locked = api.isTimecardPayLocked(tc, period);
  const [checked, setChecked] = useState(!!tc.double_shift);
  const [reason, setReason] = useState(tc.double_shift_reason || '');
  const [saving, setSaving] = useState(false);

  const reasonMissing = checked && !reason.trim();
  const unchanged = checked === !!tc.double_shift && reason.trim() === (tc.double_shift_reason || '').trim();

  const submit = async () => {
    if (reasonMissing) { toast({ title: 'Reason required', description: 'Add why this double shift is approved.', variant: 'destructive' }); return; }
    setSaving(true);
    try {
      await api.setDoubleShift(tc, { on: checked, reason }, user, period);
      toast({
        title: checked ? 'Double shift approved' : 'Double shift removed',
        description: checked
          ? `${row.caregiverName} · ${api.fmtDate(row.workDate)} — pays 2× the daily rate for this day.`
          : `${row.caregiverName} · ${api.fmtDate(row.workDate)} — back to a single day.`,
      });
      onSaved();
    } catch (e) {
      toast({ title: 'Could not save', description: String(e?.message || e), variant: 'destructive' });
    } finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Layers className="w-5 h-5" />Pay double shift — {row.caregiverName}</DialogTitle>
          <DialogDescription>
            {api.homeLabel(row)}{row.llcName ? ` · ${row.llcName}` : ''} · {api.fmtDate(row.workDate)}
          </DialogDescription>
        </DialogHeader>

        {locked ? (
          <div className="rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-amber-800 dark:text-amber-200 flex items-start gap-2">
            <Lock className="w-4 h-4 mt-0.5 shrink-0" />
            <span>This timecard is locked or already on a disbursement batch. Its pay can no longer be changed.{tc.double_shift ? ' It is currently paid as a double shift.' : ''}</span>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="flex items-start gap-2 cursor-pointer">
              <Checkbox checked={checked} onCheckedChange={v => setChecked(!!v)} className="mt-0.5" aria-label="Pay double shift" />
              <span className="text-sm">
                <span className="font-medium">Pay double shift (2× daily rate)</span>
                <span className="block text-xs text-muted-foreground">
                  Use only when this caregiver carried the home alone because the second caregiver did not show. Pays two daily rates for this one day — never hourly.
                </span>
              </span>
            </label>
            {checked && (
              <div>
                <Label className="text-xs">Reason (required)</Label>
                <Textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} placeholder="e.g. 2nd caregiver no-showed; covered #14 solo all shift." />
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>{locked ? 'Close' : 'Cancel'}</Button>
          {!locked && (
            <Button onClick={submit} disabled={saving || reasonMissing || unchanged}>
              {saving ? 'Saving…' : checked ? 'Approve double shift' : (tc.double_shift ? 'Remove double shift' : 'Save')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Per caregiver+LLC recap delivery indicator, read from timesheet_recap. This is
// how the office sees who already has their end-of-period summary. Never shows a
// dollar amount / pay rate — status + (for sent) the delivery time only.
function RecapBadge({ recap }) {
  const meta = api.recapStatusMeta(recap?.status);
  const cls = {
    ok: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
    info: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
    danger: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
    muted: 'bg-muted text-muted-foreground',
  }[meta.tone] || 'bg-muted text-muted-foreground';
  const sentAt = meta.key === 'sent' && recap?.sent_at ? api.fmtDateTime(recap.sent_at) : '';
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${cls}`}>
        {meta.key === 'sent' && <MailCheck className="w-3 h-3" aria-hidden="true" />}
        {meta.key === 'queued' && <Clock className="w-3 h-3" aria-hidden="true" />}
        {meta.key === 'failed' && <AlertTriangle className="w-3 h-3" aria-hidden="true" />}
        {meta.key === 'skipped' && <Ban className="w-3 h-3" aria-hidden="true" />}
        {meta.label}
      </span>
      {sentAt && <span className="text-[10px] text-muted-foreground whitespace-nowrap">{sentAt}</span>}
    </span>
  );
}

// ── Send end-of-period recaps ───────────────────────────────────────────────
// Preview-then-confirm modal. Always previews (what would send / what's blocked /
// what already went) BEFORE anything sends; confirm queues them and the cron
// delivers staggered. Scope pickers show display names only (never a raw llc_id
// or legal entity name) and are derived from the loaded period rows.
function SendRecapsModal({ period, rows, onClose, onQueued }) {
  const { toast } = useToast();
  const [scopeType, setScopeType] = useState('all'); // all | llc | home | person
  const [llcId, setLlcId] = useState('');
  const [facilityId, setFacilityId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [queuing, setQueuing] = useState(false);
  const [queued, setQueued] = useState(null);

  // Option lists (display name -> id), unique, drawn from the period's rows so
  // the pickers only offer scopes that actually have shifts this period.
  const llcOptions = useMemo(() => {
    const m = new Map();
    rows.forEach(r => { if (r.llcId && r.llcName && !m.has(r.llcId)) m.set(r.llcId, r.llcName); });
    return Array.from(m, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  // Numbered and ordered by home number, the same as the page's Home filter —
  // "#10" must never sort ahead of "#2".
  const homeOptions = useMemo(() => {
    const m = new Map();
    rows.forEach(r => { if (r.facilityId && !m.has(r.facilityId)) m.set(r.facilityId, r); });
    return Array.from(m, ([id, r]) => ({ id, name: api.homeLabel(r), homeName: r.homeName, homeNumber: r.homeNumber }))
      .sort(api.compareHome);
  }, [rows]);
  const personOptions = useMemo(() => {
    const m = new Map();
    rows.forEach(r => { if (r.staffId && r.caregiverName && !m.has(r.staffId)) m.set(r.staffId, r.caregiverName); });
    return Array.from(m, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  // Prefer llc_sender.display_name we already resolved on the rows; fall back to
  // the value the edge function returned. Guarantees no raw id/legal name renders.
  const llcDisplayById = useMemo(() => {
    const m = {};
    rows.forEach(r => { if (r.llcId && r.llcName) m[r.llcId] = r.llcName; });
    return m;
  }, [rows]);
  const llcLabel = (item) => llcDisplayById[item.llc_id] || item.llc || '—';

  // The API scope object, or null when the current selection is incomplete.
  const scope = useMemo(() => {
    if (scopeType === 'all') return { scope: 'all' };
    if (scopeType === 'llc') return llcId ? { scope: 'llc', llc_id: llcId } : null;
    if (scopeType === 'home') return facilityId ? { scope: 'home', facility_id: facilityId } : null;
    if (scopeType === 'person') return staffId ? { scope: 'person', staff_id: staffId } : null;
    return null;
  }, [scopeType, llcId, facilityId, staffId]);

  // Re-preview whenever the resolved scope changes. Queued result is cleared so
  // the confirm button reflects the current selection, never a stale send.
  const scopeSig = scope ? JSON.stringify(scope) : '';
  useEffect(() => {
    setQueued(null);
    if (!scope || !period) { setPreview(null); setPreviewError(''); return; }
    let cancelled = false;
    setPreviewing(true);
    setPreviewError('');
    api.previewRecaps({ periodStart: period.period_start, periodEnd: period.period_end, scope })
      .then(res => { if (!cancelled) setPreview(res); })
      .catch(e => { if (!cancelled) { setPreview(null); setPreviewError(String(e?.message || e)); } })
      .finally(() => { if (!cancelled) setPreviewing(false); });
    return () => { cancelled = true; };
  }, [scopeSig, period]); // eslint-disable-line react-hooks/exhaustive-deps

  const readyCount = preview?.ready_count ?? 0;
  const blockedCount = preview?.blocked_count ?? 0;
  const alreadyCount = preview?.already_sent_count ?? 0;

  const confirm = async () => {
    if (!scope || !period || readyCount < 1) return;
    setQueuing(true);
    try {
      const res = await api.queueRecaps({ periodStart: period.period_start, periodEnd: period.period_end, scope });
      setQueued(res);
      toast({ title: 'Recaps queued', description: res?.note || 'Recaps are queued and deliver over the next few minutes.' });
      onQueued?.();
    } catch (e) {
      toast({ title: 'Could not queue recaps', description: String(e?.message || e), variant: 'destructive' });
    } finally { setQueuing(false); }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><MailCheck className="w-5 h-5" />Send end-of-period recaps</DialogTitle>
          <DialogDescription>
            {period ? `${api.fmtDate(period.period_start)} – ${api.fmtDate(period.period_end)}` : ''} · Preview first, then queue. Recaps deliver staggered over a few minutes — not instantly.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Scope selector */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[160px]">
              <Label className="text-xs">Who to send to</Label>
              <Select value={scopeType} onValueChange={(v) => { setScopeType(v); setLlcId(''); setFacilityId(''); setStaffId(''); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Everyone</SelectItem>
                  <SelectItem value="llc">By LLC</SelectItem>
                  <SelectItem value="home">By home</SelectItem>
                  <SelectItem value="person">One person</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {scopeType === 'llc' && (
              <div className="min-w-[220px] flex-1">
                <Label className="text-xs">LLC</Label>
                <Select value={llcId} onValueChange={setLlcId}>
                  <SelectTrigger><SelectValue placeholder="Select an LLC…" /></SelectTrigger>
                  <SelectContent>{llcOptions.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {scopeType === 'home' && (
              <div className="min-w-[220px] flex-1">
                <Label className="text-xs">Home</Label>
                <Select value={facilityId} onValueChange={setFacilityId}>
                  <SelectTrigger><SelectValue placeholder="Select a home…" /></SelectTrigger>
                  <SelectContent>{homeOptions.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {scopeType === 'person' && (
              <div className="min-w-[220px] flex-1">
                <Label className="text-xs">Caregiver</Label>
                <Select value={staffId} onValueChange={setStaffId}>
                  <SelectTrigger><SelectValue placeholder="Select a caregiver…" /></SelectTrigger>
                  <SelectContent>{personOptions.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
          </div>

          {/* Preview */}
          {previewing && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center">
              <Loader2 className="w-4 h-4 animate-spin" />Loading preview…
            </div>
          )}
          {previewError && !previewing && (
            <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-700 dark:text-red-300">
              Couldn’t load the preview: {previewError}
            </div>
          )}
          {!previewing && !previewError && !scope && (
            <div className="text-sm text-muted-foreground py-4 text-center border border-dashed border-border rounded-md">
              Pick a {scopeType === 'llc' ? 'LLC' : scopeType === 'home' ? 'home' : 'caregiver'} to preview.
            </div>
          )}
          {!previewing && !previewError && preview && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-md border border-border p-2"><div className="text-lg font-bold text-green-600 dark:text-green-400">{readyCount}</div><div className="text-[11px] text-muted-foreground">Ready to send</div></div>
                <div className="rounded-md border border-border p-2"><div className={`text-lg font-bold ${blockedCount ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}>{blockedCount}</div><div className="text-[11px] text-muted-foreground">Blocked</div></div>
                <div className="rounded-md border border-border p-2"><div className="text-lg font-bold text-muted-foreground">{alreadyCount}</div><div className="text-[11px] text-muted-foreground">Already sent</div></div>
              </div>

              {readyCount > 0 && (
                <div>
                  <div className="text-xs font-semibold mb-1">Ready to send ({readyCount})</div>
                  <div className="max-h-40 overflow-y-auto rounded-md border border-border divide-y divide-border">
                    {(preview.ready || []).map((it, i) => (
                      <div key={it.staff_id ? `${it.staff_id}-${it.llc_id}` : i} className="flex items-center justify-between gap-2 px-2 py-1 text-xs">
                        <span className="font-medium">{it.name}</span>
                        <span className="text-muted-foreground text-right">{llcLabel(it)} · {it.days} day{it.days === 1 ? '' : 's'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {blockedCount > 0 && (
                <div>
                  <div className="text-xs font-semibold mb-1 text-amber-700 dark:text-amber-400">Blocked ({blockedCount})</div>
                  <div className="max-h-44 overflow-y-auto rounded-md border border-amber-200 dark:border-amber-900 divide-y divide-amber-100 dark:divide-amber-950">
                    {(preview.blocked || []).map((it, i) => (
                      <div key={i} className="px-2 py-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{it.name}</span>
                          <span className="text-muted-foreground text-right">{llcLabel(it)}{typeof it.days === 'number' ? ` · ${it.days} day${it.days === 1 ? '' : 's'}` : ''}</span>
                        </div>
                        <div className="text-amber-700 dark:text-amber-300 mt-0.5">{it.reason}</div>
                        {Array.isArray(it.unapproved_dates) && it.unapproved_dates.length > 0 && (
                          <div className="text-muted-foreground mt-0.5">Unapproved: {it.unapproved_dates.map(d => api.fmtDate(d)).join(', ')}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {alreadyCount > 0 && (
                <div className="text-xs text-muted-foreground">
                  {alreadyCount} caregiver{alreadyCount === 1 ? '' : 's'} already received a recap this period — they’ll be skipped.
                </div>
              )}

              {queued && (
                <div className="rounded-md border border-green-200 dark:border-green-900 bg-green-50 dark:bg-green-950/30 px-3 py-2 text-sm text-green-700 dark:text-green-300">
                  {queued.note || 'Recaps are queued and will deliver over the next few minutes. Watch the Recap column for queued → sent.'}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={queuing}>{queued ? 'Close' : 'Cancel'}</Button>
          {!queued && (
            <Button onClick={confirm} disabled={queuing || previewing || readyCount < 1}>
              {queuing ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Queueing…</> : <><Send className="w-4 h-4 mr-1" />Send {readyCount} recap{readyCount === 1 ? '' : 's'}</>}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Bulk pay-period downloads ───────────────────────────────────────────────
// BUILD 3. Generates one pay-period sheet per caregiver+LLC in the filtered
// view, narrowed by a scope selector that mirrors the Send-recaps modal
// (Everyone / by LLC / by home / one person). Scope pickers show display names
// only (never a raw llc_id / legal entity name) and are drawn from the loaded
// rows so they only offer scopes actually present this period.
//
// A caregiver+LLC pair only produces a sheet when that caregiver has at least
// one submitted timecard at that LLC in the period — otherwise the edge
// function returns `no_days_worked`. We split the scoped pairs BEFORE
// generating (will-generate vs will-skip) and only call the edge function for
// the pairs that will actually produce a sheet, so the run isn't mostly "failures".
//
// Renders are SEQUENTIAL (each takes a moment; firing dozens in parallel would
// time out) with live "X of N" progress. Successes list a link to open the
// signed PDF (we never auto-open dozens of tabs — the browser would block them);
// failures are listed individually without aborting the batch.
function BulkDownloadModal({ period, rows, onClose }) {
  const [scopeType, setScopeType] = useState('all'); // all | llc | home | person
  const [llcId, setLlcId] = useState('');
  const [facilityId, setFacilityId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [progress, setProgress] = useState(0); // completed count
  const [results, setResults] = useState([]);  // { key, name, llcName, ok, signed_url?, error? }

  // Option lists (display name -> id), unique, drawn from the view's rows so the
  // pickers only offer scopes that actually have shifts this period.
  const llcOptions = useMemo(() => {
    const m = new Map();
    rows.forEach(r => { if (r.llcId && r.llcName && !m.has(r.llcId)) m.set(r.llcId, r.llcName); });
    return Array.from(m, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  // Numbered and ordered by home number, the same as the page's Home filter —
  // "#10" must never sort ahead of "#2".
  const homeOptions = useMemo(() => {
    const m = new Map();
    rows.forEach(r => { if (r.facilityId && !m.has(r.facilityId)) m.set(r.facilityId, r); });
    return Array.from(m, ([id, r]) => ({ id, name: api.homeLabel(r), homeName: r.homeName, homeNumber: r.homeNumber }))
      .sort(api.compareHome);
  }, [rows]);
  const personOptions = useMemo(() => {
    const m = new Map();
    rows.forEach(r => { if (r.staffId && r.caregiverName && !m.has(r.staffId)) m.set(r.staffId, r.caregiverName); });
    return Array.from(m, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  // Rows narrowed to the current scope. `all` is the whole view; the others
  // filter by the picked id. An incomplete pick (scope chosen, no id yet) yields
  // no rows so nothing generates until a target is selected.
  const scopeReady = scopeType === 'all'
    || (scopeType === 'llc' && !!llcId)
    || (scopeType === 'home' && !!facilityId)
    || (scopeType === 'person' && !!staffId);
  const scopedRows = useMemo(() => {
    if (scopeType === 'all') return rows;
    if (scopeType === 'llc') return llcId ? rows.filter(r => r.llcId === llcId) : [];
    if (scopeType === 'home') return facilityId ? rows.filter(r => r.facilityId === facilityId) : [];
    if (scopeType === 'person') return staffId ? rows.filter(r => r.staffId === staffId) : [];
    return [];
  }, [rows, scopeType, llcId, facilityId, staffId]);

  // Split the scoped caregiver+LLC pairs: only those with a submitted timecard
  // will produce a PDF; the rest would come back `no_days_worked` and are skipped.
  const pairs = useMemo(() => api.caregiverLlcPairs(scopedRows), [scopedRows]);
  const toGenerate = useMemo(() => pairs.filter(p => p.hasTimecard), [pairs]);
  const toSkip = useMemo(() => pairs.filter(p => !p.hasTimecard), [pairs]);
  const genCount = toGenerate.length;
  const skipCount = toSkip.length;

  // Reset any prior run when the scope selection changes.
  const scopeSig = `${scopeType}|${llcId}|${facilityId}|${staffId}`;
  useEffect(() => {
    if (running) return;
    setDone(false);
    setResults([]);
    setProgress(0);
  }, [scopeSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    if (!period || !toGenerate.length) return;
    setRunning(true);
    setDone(false);
    setResults([]);
    setProgress(0);
    const acc = [];
    for (let i = 0; i < toGenerate.length; i++) {
      const p = toGenerate[i];
      try {
        const res = await api.renderPeriodTimesheetPdf({
          staffId: p.staffId, llcId: p.llcId,
          periodStart: period.period_start, periodEnd: period.period_end,
        });
        if (res?.ok && res.signed_url) acc.push({ ...p, ok: true, signed_url: res.signed_url });
        else acc.push({ ...p, ok: false, error: res?.error || 'unknown_error' });
      } catch (e) {
        acc.push({ ...p, ok: false, error: String(e?.message || e) });
      }
      setResults([...acc]);
      setProgress(i + 1);
    }
    setRunning(false);
    setDone(true);
  };

  const okCount = results.filter(r => r.ok).length;
  const failCount = results.filter(r => !r.ok).length;

  return (
    <Dialog open onOpenChange={o => { if (!o && !running) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileDown className="w-5 h-5" />Download pay-period PDFs</DialogTitle>
          <DialogDescription>
            {period ? `${api.fmtDate(period.period_start)} – ${api.fmtDate(period.period_end)}` : ''} · One pay-period sheet per caregiver &amp; LLC in the selected scope. Generated one at a time — this can take a moment.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Scope selector — mirrors the Send-recaps modal. */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[160px]">
              <Label className="text-xs">Who to generate for</Label>
              <Select value={scopeType} onValueChange={(v) => { setScopeType(v); setLlcId(''); setFacilityId(''); setStaffId(''); }} disabled={running}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Everyone</SelectItem>
                  <SelectItem value="llc">By LLC</SelectItem>
                  <SelectItem value="home">By home</SelectItem>
                  <SelectItem value="person">One person</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {scopeType === 'llc' && (
              <div className="min-w-[220px] flex-1">
                <Label className="text-xs">LLC</Label>
                <Select value={llcId} onValueChange={setLlcId} disabled={running}>
                  <SelectTrigger><SelectValue placeholder="Select an LLC…" /></SelectTrigger>
                  <SelectContent>{llcOptions.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {scopeType === 'home' && (
              <div className="min-w-[220px] flex-1">
                <Label className="text-xs">Home</Label>
                <Select value={facilityId} onValueChange={setFacilityId} disabled={running}>
                  <SelectTrigger><SelectValue placeholder="Select a home…" /></SelectTrigger>
                  <SelectContent>{homeOptions.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {scopeType === 'person' && (
              <div className="min-w-[220px] flex-1">
                <Label className="text-xs">Caregiver</Label>
                <Select value={staffId} onValueChange={setStaffId} disabled={running}>
                  <SelectTrigger><SelectValue placeholder="Select a caregiver…" /></SelectTrigger>
                  <SelectContent>{personOptions.map(o => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
          </div>

          {!scopeReady ? (
            <div className="text-sm text-muted-foreground py-6 text-center border border-dashed border-border rounded-md">
              Pick a {scopeType === 'llc' ? 'LLC' : scopeType === 'home' ? 'home' : 'caregiver'} to continue.
            </div>
          ) : pairs.length === 0 ? (
            <div className="text-sm text-muted-foreground py-6 text-center border border-dashed border-border rounded-md">
              No caregivers with an LLC in this scope.
            </div>
          ) : (
            <>
              {/* Pre-generation split — what will actually produce a PDF. */}
              <div className="text-sm">
                {running
                  ? <span className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />Generating {progress} of {genCount}…</span>
                  : done
                    ? <span className="text-muted-foreground">Done — {okCount} ready{failCount ? `, ${failCount} could not be generated` : ''}.</span>
                    : (
                      <div className="space-y-1">
                        <div className="font-medium">{genCount} sheet{genCount === 1 ? '' : 's'} will be generated.</div>
                        {skipCount > 0 && (
                          <div className="text-muted-foreground">
                            {skipCount} caregiver{skipCount === 1 ? '' : 's'} {skipCount === 1 ? 'has' : 'have'} no submitted timesheets at this LLC for this period and will be skipped.
                          </div>
                        )}
                      </div>
                    )}
              </div>

              {results.length > 0 && (
                <div className="max-h-72 overflow-y-auto rounded-md border border-border divide-y divide-border">
                  {results.map(r => (
                    <div key={r.key} className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
                      <span className="min-w-0">
                        <span className="font-medium">{r.name}</span>
                        <span className="text-muted-foreground"> · {r.llcName || '—'}</span>
                      </span>
                      {r.ok
                        ? <a href={r.signed_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 font-medium shrink-0 hover:underline"><ExternalLink className="w-3.5 h-3.5" />Open PDF</a>
                        : <span className="text-amber-700 dark:text-amber-400 text-right shrink-0">{api.timesheetPdfErrorText(r.error)}</span>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={running}>{done ? 'Close' : 'Cancel'}</Button>
          {!done && (
            <Button onClick={run} disabled={running || genCount === 0}>
              {running ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Generating…</> : <><FileDown className="w-4 h-4 mr-1" />Generate {genCount} PDF{genCount === 1 ? '' : 's'}</>}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Default "most actionable first" ordering for the All shifts grid. Lower rank =
// higher up; the caller applies newest work_date first WITHIN each rank.
//   1  submitted & signed, awaiting approval  (clean caregiver submissions)
//   2  submitted but unsigned                 (office manual entries, still pending)
//   3  needs attention                        (signed, but edited / sleep / dispute / self-report)
//   4  PAST DUE                               (shift ended, no timecard — the chase list)
//   5  approved / paid / rejected             (terminal — nothing to do)
//   6  in progress                            (running; she cannot sign until it ends)
//   7  not due yet                            (has not started — nothing to do for days)
//   8  cancelled, no timecard                 (terminal — no timesheet is owed)
// The "unsigned" test uses r.signatureName: caregiver-portal submissions always
// carry a signature (it is required at submit), so the only present-but-unsigned
// cards are office manual entries — a real, distinct pending state.
//
// Ranks 6 and 7 are the fix: a shift with no timecard used to sit at rank 4
// regardless of whether it had happened, so 393 shifts nobody had worked yet
// sorted ABOVE every approved card as if they were outstanding work.
export function priorityRank(r, now = Date.now()) {
  // A cancelled shift with no timecard is terminal, not a chase: it belongs with
  // the nothing-to-do rows at the bottom, never mixed in among the genuinely
  // past-due timesheets at rank 4 that the office works down.
  if (api.isPhantomOutstanding(r)) return 8;
  if (!r.tc) {
    const due = api.shiftDueState(r, now);
    if (due === api.DUE_PAST) return 4;
    return due === api.DUE_IN_PROGRESS ? 6 : 7;
  }
  if (r.statusKey === 'approved' || r.statusKey === 'rejected') return 5;
  if (!r.signatureName) return 2;
  if (r.attention) return 3;
  return 1;
}

export default function Timesheets() {
  const { user, functionalRole } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  // Only management may approve a double shift; caregivers / Team Leads never see it.
  const canDoubleShift = canApproveDoubleShift(functionalRole);
  // Payroll adjustments are money, but an adjustment amount is an EXPENSE, not a
  // wage — so the gate is canCreatePayrollAdjustment, which is WIDER than
  // canViewPayRates and includes the Home Director / Team Lead who actually knows
  // SSC paid for the Lyft ride. This page is not behind PayrollAccessGuard, so
  // the action is gated explicitly.
  //
  // CRITICALLY, unlike /timecard-approval, this page does NO auth-based home
  // scoping — its home dropdown is a user-chosen FILTER, so every home's rows
  // render. canAdjustRow therefore carries the whole home-scope rule here: a
  // scoped viewer gets the action only on caregivers at their own homes.
  const { canAdjustRow } = useAdjustmentScope();

  const todayISO = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: api.LA_TZ }), []);
  const { data: periods = [], isLoading: loadingPeriods } = useQuery({ queryKey: ['pay_periods'], queryFn: api.getPayPeriods });

  // FIX 3 — the dropdown is clearable. `periodId` is either a real pay_period id,
  // the CUSTOM sentinel ("All periods / Custom range"), or null before periods
  // load. CUSTOM means the From/To inputs range freely and drive the data query,
  // so the dropdown can never SILENTLY clip the From/To window again.
  const CUSTOM = '__custom__';
  const [periodId, setPeriodId] = useState(null);
  // Deep link from the payout screens: ?timecard=<id>&date=<YYYY-MM-DD> lands
  // on the pay period holding that date and opens that card's preview.
  const [linkParams] = useSearchParams();
  const linkTimecardId = linkParams.get('timecard') || null;
  const linkDate = linkParams.get('date') || null;
  useEffect(() => {
    if (!periodId && periods.length) {
      const linked = linkDate
        ? periods.find(p => p.period_start <= linkDate && linkDate <= p.period_end)
        : null;
      const def = linked || api.pickDefaultPeriod(periods, todayISO);
      if (def) setPeriodId(def.id);
    }
  }, [periods, periodId, todayISO, linkDate]);
  const period = useMemo(() => periods.find(p => p.id === periodId) || null, [periods, periodId]);
  const isCustom = periodId === CUSTOM;

  // Current / Last period targets for the quick toggle (FIX 4).
  const sortedPeriods = useMemo(
    () => [...periods].sort((a, b) => String(a.period_start).localeCompare(String(b.period_start))),
    [periods],
  );
  const currentPeriod = useMemo(() => api.pickDefaultPeriod(sortedPeriods, todayISO), [sortedPeriods, todayISO]);
  const lastPeriod = useMemo(() => {
    if (!currentPeriod) return null;
    const idx = sortedPeriods.findIndex(p => p.id === currentPeriod.id);
    return idx > 0 ? sortedPeriods[idx - 1] : null;
  }, [sortedPeriods, currentPeriod]);

  // From/To filter state. In period mode these seed from the selected period and
  // NARROW within it; in custom mode they DRIVE the loaded date window (FIX 3).
  const [searchParams] = useSearchParams();
  const [fFrom, setFFrom] = useState('');
  const [fTo, setFTo] = useState('');
  useEffect(() => {
    // Only re-seed from a real period; never clobber a hand-set custom range.
    if (period) { setFFrom(period.period_start); setFTo(period.period_end); }
  }, [period]);

  // Effective data window: a real period loads its own [start,end]; a custom
  // range loads exactly the From/To the user typed (falling back to the current
  // period's bounds so the query is never unbounded).
  const dataStart = isCustom ? (fFrom || currentPeriod?.period_start || null) : (period?.period_start || null);
  const dataEnd = isCustom ? (fTo || currentPeriod?.period_end || null) : (period?.period_end || null);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['timesheets_period', dataStart, dataEnd],
    queryFn: () => api.loadPeriod(dataStart, dataEnd),
    enabled: !!dataStart && !!dataEnd,
  });

  const rows = data?.rows || [];
  const summary = data?.summary || { expected: 0, submitted: 0, owed: 0, needsAttention: 0 };
  // Ticks each minute so a shift that ends while the page sits open moves from
  // "In progress" to "Past due" on its own. Every due-state read on this page —
  // tiles, tabs, badges, sort order, CSV — takes THIS instant, so they cannot
  // disagree with each other.
  const now = useNowTick();
  // Period-wide split of the owed rows. pastDue + inProgress + notDueYet === owed,
  // and submitted + owed === expected, so the tiles always close.
  const due = useMemo(() => api.countDueStates(rows, now), [rows, now]);

  // Recap delivery ledger for the selected period. Polls while any recap is
  // still 'queued' so the per-caregiver indicator ticks queued → sent live.
  const { data: recapData } = useQuery({
    queryKey: ['timesheet_recaps', period?.period_start, period?.period_end],
    queryFn: () => api.loadRecapStatus(period.period_start, period.period_end),
    enabled: !!period,
    refetchInterval: (query) => ((query.state.data?.rows || []).some(r => r.status === 'queued') ? 15000 : false),
  });
  const recapByKey = recapData?.byKey || {};
  const refetchRecaps = () => qc.invalidateQueries({ queryKey: ['timesheet_recaps'] });

  // Filters. The caregiver filter seeds from ?caregiver= so the staff profile's
  // "View all in Timesheets" link lands here pre-filtered to that person.
  const [fLlc, setFLlc] = useState('all');
  // Home is a MULTI-select: an array of facility ids, empty meaning "all homes".
  // The office screenshots this page and sends each admin overseer the list for
  // THEIR homes — three homes used to mean three screenshots. Keyed on
  // facilityId, not the display name, so two homes that ever share a name stay
  // distinguishable.
  const [fHomes, setFHomes] = useState([]);
  const [fCaregiver, setFCaregiver] = useState(() => searchParams.get('caregiver') || '');
  const [fStatus, setFStatus] = useState('all');

  const [selected, setSelected] = useState(() => new Set());
  useEffect(() => { setSelected(new Set()); setPreviewRow(null); }, [periodId]);

  const [enterRow, setEnterRow] = useState(null);
  const [editRow, setEditRow] = useState(null);
  const [previewRow, setPreviewRow] = useState(null); // read-only preview drawer
  // Open the deep-linked card once, the first time it appears in the loaded rows.
  const openedLinkRef = useRef(false);
  useEffect(() => {
    if (!linkTimecardId || openedLinkRef.current) return;
    const hit = rows.find(r => r?.tc?.id === linkTimecardId);
    if (hit) { openedLinkRef.current = true; setPreviewRow(hit); }
  }, [rows, linkTimecardId]);
  const [dsRow, setDsRow] = useState(null); // timecard row whose double-shift is being set
  const [adjRow, setAdjRow] = useState(null);   // payroll adjustment dialog
  const [showRecap, setShowRecap] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [tab, setTab] = useState('all');

  // PDF-download in-flight trackers. Sets so each button spins independently and
  // concurrent downloads (different rows) don't clobber one another's spinner.
  const [dlDaily, setDlDaily] = useState(() => new Set());   // by timecard id
  const [dlPeriod, setDlPeriod] = useState(() => new Set()); // by recapKey(staff, llc)
  const addTo = (setFn, key) => setFn(prev => { const n = new Set(prev); n.add(key); return n; });
  const delFrom = (setFn, key) => setFn(prev => { const n = new Set(prev); n.delete(key); return n; });

  // Open the render-timesheet-pdf signed URL (7-day, PRIVATE bucket) in a new
  // tab. Always use the returned URL verbatim — never build a storage URL.
  const openSigned = (url) => { if (url) window.open(url, '_blank', 'noopener,noreferrer'); };

  // BUILD 1 — signed daily sheet for one timecard row.
  const downloadDaily = async (row) => {
    const id = row?.tc?.id;
    if (!id || dlDaily.has(id)) return;
    addTo(setDlDaily, id);
    try {
      const res = await api.renderDailyTimesheetPdf(id);
      if (res?.ok && res.signed_url) openSigned(res.signed_url);
      else toast({ title: 'Could not generate PDF', description: api.timesheetPdfErrorText(res?.error), variant: 'destructive' });
    } catch (e) {
      toast({ title: 'Could not generate PDF', description: String(e?.message || e), variant: 'destructive' });
    } finally { delFrom(setDlDaily, id); }
  };

  // BUILD 2 — pay-period sheet for one caregiver at one LLC.
  const downloadPeriod = async (row) => {
    if (!period || !row?.staffId || !row?.llcId) return;
    const key = api.recapKey(row.staffId, row.llcId);
    if (dlPeriod.has(key)) return;
    addTo(setDlPeriod, key);
    try {
      const res = await api.renderPeriodTimesheetPdf({
        staffId: row.staffId, llcId: row.llcId,
        periodStart: period.period_start, periodEnd: period.period_end,
      });
      if (res?.ok && res.signed_url) openSigned(res.signed_url);
      else if (res?.error === 'no_days_worked') {
        toast({ title: 'No days worked', description: `${row.caregiverName} has no timecards at ${row.llcName || 'this LLC'} in this pay period.` });
      } else {
        toast({ title: 'Could not generate PDF', description: api.timesheetPdfErrorText(res?.error), variant: 'destructive' });
      }
    } catch (e) {
      toast({ title: 'Could not generate PDF', description: String(e?.message || e), variant: 'destructive' });
    } finally { delFrom(setDlPeriod, key); }
  };
  // Column sort for the "All shifts" grid — { key, dir }. null key = the default
  // priority order (most actionable first); a key means an explicit column sort
  // that REPLACES the default until "Reset to default" clears it back to null.
  const [sort, setSort] = useState({ key: null, dir: 'asc' });
  const resetSort = () => setSort({ key: null, dir: 'asc' });
  const toggleSort = (key) => setSort(prev => (
    prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
  ));

  // Column sort for the "Not submitted" tab, kept SEPARATE from the All-shifts
  // sort above so picking a column on one tab never silently reorders the other.
  const [missingSort, setMissingSort] = useState({ key: null, dir: 'asc' });
  const resetMissingSort = () => setMissingSort({ key: null, dir: 'asc' });
  const toggleMissingSort = (key) => setMissingSort(prev => (
    prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
  ));

  const llcOptions = useMemo(() => Array.from(new Set(rows.map(r => r.llcName).filter(Boolean))).sort(), [rows]);

  // One entry per home present in the loaded window, ordered by home NUMBER —
  // numerically, so #10 never sorts ahead of #2 (home_number is TEXT in
  // Postgres; api.compareHome casts it). Unnumbered homes (bed-lease / room and
  // board) keep their bare name and sort last.
  //
  // The options are derived from the rows exactly as the single-select's were,
  // so this page's home visibility is unchanged: it does NO auth-based home
  // scoping and this dropdown remains a user-chosen filter (see the note on
  // canAdjustRow above).
  const homeOptions = useMemo(() => {
    const byId = new Map();
    rows.forEach(r => {
      // facility_id is part of schedule_assignment's uniqueness key, so a row
      // without one cannot exist in practice; skipping it keeps the option list
      // free of an entry nothing could ever match.
      if (!r.facilityId || byId.has(r.facilityId)) return;
      byId.set(r.facilityId, { id: r.facilityId, homeName: r.homeName, homeNumber: r.homeNumber });
    });
    return Array.from(byId.values()).sort(api.compareHome);
  }, [rows]);

  const homeSelectOptions = useMemo(
    () => homeOptions.map(o => ({ value: o.id, label: api.homeLabel(o) })),
    [homeOptions],
  );
  const selectedHomes = useMemo(() => {
    const chosen = new Set(fHomes);
    return homeOptions.filter(o => chosen.has(o.id));
  }, [homeOptions, fHomes]);

  // Drop any selected home that has no shift in the newly-loaded window, so
  // changing pay period cannot leave the grid silently empty against a stale
  // selection. Guarded on rows.length so the first (still-loading) render never
  // wipes a selection the user just made.
  useEffect(() => {
    if (!rows.length) return;
    const live = new Set(homeOptions.map(o => o.id));
    setFHomes(prev => (prev.every(id => live.has(id)) ? prev : prev.filter(id => live.has(id))));
  }, [homeOptions, rows.length]);

  // Every shift in the current caregiver / home / LLC / date SCOPE, with the
  // Status filter deliberately NOT applied. This is what "All shifts (N)" counts.
  //
  // It used to count the status-filtered set, so a caregiver with 10 shifts read
  // "All shifts (3)" whenever Status was set to "Not submitted" — and a reader
  // reasonably concluded seven shifts were missing from the schedule entirely.
  // The tab answers "how many shifts does this person have here", which the
  // Status filter has no business changing.
  const homeIds = useMemo(() => new Set(fHomes), [fHomes]);

  const scoped = useMemo(() => {
    const q = fCaregiver.trim().toLowerCase();
    return rows.filter(r => {
      if (fLlc !== 'all' && r.llcName !== fLlc) return false;
      // Empty selection = every home, exactly as "All homes" did.
      if (homeIds.size && !homeIds.has(r.facilityId)) return false;
      if (q && !r.caregiverName.toLowerCase().includes(q)) return false;
      if (fFrom && r.workDate < fFrom) return false;
      if (fTo && r.workDate > fTo) return false;
      return true;
    });
  }, [rows, fLlc, homeIds, fCaregiver, fFrom, fTo]);

  // The Status filter still narrows what the grid, the CSV export and the other
  // two tabs work from — only the "All shifts" COUNT stops following it.
  const filtered = useMemo(() => {
    if (fStatus === 'all') return scoped;
    // "Cancelled" reads the SHIFT's recorded status, not the timecard's derived
    // one — a cancelled shift's statusKey is still 'not_submitted'.
    if (fStatus === CANCELLED_FILTER) return scoped.filter(r => r.cancelled);
    // The three due states are facts about the SHIFT, so they are matched off
    // shift_start / shift_end and apply only to rows with no timecard — a shift
    // that has been submitted is not "past due" whatever its clock says.
    if (DUE_FILTERS.includes(fStatus)) {
      return scoped.filter(r => !r.tc && !r.cancelled && api.shiftDueState(r, now) === fStatus);
    }
    return scoped.filter(r => r.statusKey === fStatus);
  }, [scoped, fStatus, now]);
  const statusFilterLabel = STATUS_FILTERS.find(s => s.value === fStatus)?.label || fStatus;

  // Click-to-sort accessors for the "All shifts" grid. String compare with
  // numeric awareness; ISO date/timestamp strings sort correctly as text.
  // No `home` accessor: the grid has no Home column to click any more — rows are
  // grouped under a home heading, and the groups are ordered by home number.
  const SORT_ACCESSORS = {
    caregiver: r => r.caregiverName || '',
    llc: r => r.llcName || '',
    date: r => r.workDate || '',
    status: r => r.statusLabel || '',
    signed: r => r.signedAt || '',
  };

  // Click-to-sort accessors for the "Not submitted" tab. Same string-compare
  // rules as above; these rows never have a timecard, so the sortable columns
  // are the schedule facts plus the link.
  const MISSING_SORT_ACCESSORS = {
    caregiver: r => r.caregiverName || '',
    llc: r => r.llcName || '',
    date: r => r.workDate || '',            // ISO, sorts correctly as text
    scheduled: r => r.scheduledStart || '', // ISO timestamp, not the display span
    // Link sorts by urgency, then by send time, so "Not sent" rows group together
    // and the office can pull the never-issued links to the top in one click.
    link: (r) => {
      const s = r.linkState;
      if (!s) return '9|';                   // unknown state — always last
      const toneRank = { danger: '0', warn: '1', ok: '2', muted: '3' }[s.tone] || '4';
      return `${toneRank}|${s.sentAt || ''}`;
    },
  };
  const sortedFiltered = useMemo(() => {
    // No explicit column sort → the default "most actionable first" priority
    // order, newest work_date first within each tier (see priorityRank).
    if (!sort.key || !SORT_ACCESSORS[sort.key]) {
      return [...filtered].sort((a, b) => {
        const ra = priorityRank(a, now), rb = priorityRank(b, now);
        if (ra !== rb) return ra - rb;
        if (a.workDate !== b.workDate) return a.workDate < b.workDate ? 1 : -1; // newest first
        return (a.caregiverName || '').localeCompare(b.caregiverName || '');
      });
    }
    const acc = SORT_ACCESSORS[sort.key];
    const dir = sort.dir === 'desc' ? -1 : 1;
    return [...filtered].sort((a, b) => {
      const av = acc(a), bv = acc(b);
      if (av === '' && bv === '') return 0;
      if (av === '') return 1;   // blanks always sort last, regardless of dir
      if (bv === '') return -1;
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }, [filtered, sort, now]);

  const attentionRows = useMemo(() => filtered.filter(r => r.attention), [filtered]);
  // The office's chase list, so it must hold only shifts that are genuinely
  // outstanding: ENDED, not cancelled, and no timecard. Two exclusions, both for
  // the same reason — nobody owes a document for work they have not finished:
  //
  //   cancelled  listing these is what put a caregiver on the phone about four
  //              days she had already been told nothing about (PR #656).
  //   not ended  listing these is what made the tile read 488 when 56 shifts
  //              were actually late. A caregiver cannot sign until her shift
  //              ends, and a live-in ends 06:59 the NEXT morning.
  //
  // Neither is hidden from the page — both are reachable on the All shifts tab
  // via the Status filter, and both are counted out loud below the list.
  const missingRows = useMemo(() => filtered.filter(r => api.isChaseable(r, now)), [filtered, now]);
  // How many rows the current view is deliberately not chasing, so a shorter
  // list can be explained rather than just being shorter. Scope-aware (`scoped`),
  // unlike the period-wide tiles: filter to one home and these say how many of
  // THAT home's shifts are off the chase list, which is the question being asked.
  const phantomInView = useMemo(() => scoped.filter(r => api.isPhantomOutstanding(r)).length, [scoped]);
  const dueInView = useMemo(() => api.countDueStates(scoped, now), [scoped, now]);

  const missingSorted = useMemo(() => {
    const acc = missingSort.key && MISSING_SORT_ACCESSORS[missingSort.key];
    if (!acc) {
      // Default when no column is picked: newest work date first, then name.
      return [...missingRows].sort((a, b) => {
        if (a.workDate !== b.workDate) return a.workDate < b.workDate ? 1 : -1;
        return (a.caregiverName || '').localeCompare(b.caregiverName || '');
      });
    }
    const dir = missingSort.dir === 'desc' ? -1 : 1;
    return [...missingRows].sort((a, b) => {
      const av = acc(a), bv = acc(b);
      if (av === '' && bv === '') return 0;
      if (av === '') return 1;   // blanks always last, regardless of direction
      if (bv === '') return -1;
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }, [missingRows, missingSort]);

  // Needs-attention flag filter (chip bar) + red-above-amber ordering.
  const [attnFilters, setAttnFilters] = useState(() => new Set());
  useEffect(() => { setAttnFilters(new Set()); setMissingSort({ key: null, dir: 'asc' }); }, [periodId]);
  const toggleAttnFilter = (key) => setAttnFilters(prev => {
    const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n;
  });
  // Per-flag counts across the current attention set (drives the chip badges).
  const attentionCounts = useMemo(() => {
    const m = {};
    attentionRows.forEach(r => attentionFlagsFor(r.attention).forEach(f => { m[f.key] = (m[f.key] || 0) + 1; }));
    return m;
  }, [attentionRows]);
  // Red (severity 2) first, then amber, then newest work_date, then name.
  const attentionSorted = useMemo(() => [...attentionRows].sort((a, b) => {
    const sa = attentionSeverity(a.attention), sb = attentionSeverity(b.attention);
    if (sa !== sb) return sb - sa;
    if (a.workDate !== b.workDate) return a.workDate < b.workDate ? 1 : -1;
    return (a.caregiverName || '').localeCompare(b.caregiverName || '');
  }), [attentionRows]);
  // When one or more chips are active, show only rows carrying one of those flags.
  const attentionShown = useMemo(() => (
    attnFilters.size === 0 ? attentionSorted
      : attentionSorted.filter(r => attentionFlagsFor(r.attention).some(f => attnFilters.has(f.key)))
  ), [attentionSorted, attnFilters]);

  // What the open tab is a list OF, and how many rows it holds — the two facts a
  // screenshot needs and the tab strip cannot supply once it has been cropped
  // out of the picture. On All shifts the Status filter names the list, because
  // "Past due" IS the list the office sends out.
  const headingLabel = tab === 'missing'
    ? 'Past due'
    : tab === 'attention'
      ? 'Needs attention'
      : (fStatus === 'all' ? 'All shifts' : statusFilterLabel);
  const headingShown = tab === 'missing'
    ? missingRows.length
    : tab === 'attention' ? attentionShown.length : filtered.length;

  const refetch = () => qc.invalidateQueries({ queryKey: ['timesheets_period'] });

  // A card the schedule board does not place at this home on this date is NOT
  // approvable — the database refuses it (see lib/timecardBoardGuard.js). Ruling
  // it out HERE is what keeps it out of "Approve selected": a bulk approve is
  // exactly where a wrong-home card gets waved through, and one refused row in a
  // batch would otherwise fail the whole call with a message about a caregiver
  // the reviewer never consciously picked.
  const approvableId = (r) => (
    r.tc && !r.boardCheck?.blocked && (r.statusKey === 'submitted' || r.statusKey === 'admin_manual')
      ? r.tc.id
      : null
  );
  const selectableRows = useMemo(() => filtered.filter(r => approvableId(r)), [filtered]);

  // Keep the selection honest to the CURRENT filtered view: drop any id that is
  // no longer an approvable, visible row (filters/period changed). This keeps
  // the "Approve selected (N)" count and the bulk action scoped to what's shown.
  useEffect(() => {
    const visible = new Set(selectableRows.map(r => r.tc.id));
    setSelected(prev => {
      let changed = false;
      const next = new Set();
      prev.forEach(id => { if (visible.has(id)) next.add(id); else changed = true; });
      return changed ? next : prev;
    });
  }, [selectableRows]);

  const toggleRow = (id) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => {
    const ids = selectableRows.map(r => r.tc.id);
    const allOn = ids.length > 0 && ids.every(id => selected.has(id));
    setSelected(allOn ? new Set() : new Set(ids));
  };

  const doStatus = async (tcId, status) => {
    // Second latch. The Approve control is already withheld on a blocked row and
    // such rows never enter the bulk selection; this catches the stale-row case
    // (approved from the preview drawer, or a board edited in another tab) so the
    // refusal reads the same wherever it is hit. The database refuses it anyway.
    if (status === 'approved') {
      const blocked = rows.find((x) => x.tc?.id === tcId)?.boardCheck;
      if (blocked?.blocked) {
        toast({ title: 'Cannot approve', description: blocked.message, variant: 'destructive' });
        return;
      }
    }
    try {
      await api.setTimecardStatus(tcId, status, user);
      toast({ title: status === 'approved' ? 'Approved' : 'Rejected' });
      refetch();
    } catch (e) { toast({ title: 'Action failed', description: String(e?.message || e), variant: 'destructive' }); }
  };

  // Reject flow: open a dialog that requires a written comment, then fan out to
  // rejection write + caregiver email + follow-up task (see lib/timecardReject).
  const [rejectRow, setRejectRow] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const openRejectFor = (tcId) => {
    const r = rows.find((x) => x.tc?.id === tcId);
    if (r) setRejectRow(r);
  };
  const submitReject = async (comment, reasonCode) => {
    if (!rejectRow) return;
    setRejecting(true);
    try {
      const res = await rejectTimecard({ tc: rejectRow.tc, row: rejectRow, comment, reasonCode, user });
      toast({
        title: 'Timesheet rejected',
        description: !res.emailed
          ? 'No email on file — caregiver not notified. Follow-up task created (flagged NO EMAIL).'
          : res.linked
            ? 'Caregiver emailed with a link to correct it, and a follow-up task was created.'
            : 'Caregiver emailed, but NO LINK could be issued — they cannot resubmit yet. Follow-up task flagged NO LINK.',
      });
      setRejectRow(null);
      refetch();
    } catch (e) {
      toast({ title: 'Reject failed', description: String(e?.message || e), variant: 'destructive' });
    } finally {
      setRejecting(false);
    }
  };
  // ── Resend link (Not-submitted rows) ──────────────────────────────────────
  // ONE row, ONE call, always. There is deliberately no "resend all" control:
  // the targeted endpoint caps a signed-in user at 10 named shifts, and a mass
  // reissue must stay a cron-only path.
  //
  // Two Sets, not one busy flag, because the office works down this list row by
  // row: `resending` is in-flight, `resentOk` is "this row already went". Both
  // disable the button, so one row cannot be mailed twice in a burst.
  //
  // The latch is no longer about revoking. A resend now RE-SENDS the live token
  // whenever one exists (see lib/timesheetLinkResend.js) and revokes nothing, so
  // a second press is merely a duplicate email rather than a dead link — still
  // worth stopping, no longer dangerous. It latches only on a CONFIRMED send: a
  // send the mail service did not confirm leaves the row resendable.
  const [resending, setResending] = useState(() => new Set());
  const [resentOk, setResentOk] = useState(() => new Set());
  // A send that stopped at the pay-period gate: the period's lock_at has passed,
  // so the link — new or re-sent — would open a page that says "period closed".
  // Held here until the office confirms the reopen (with a reason) or cancels;
  // nothing has been written at this point. See timesheetLinkResend.js.
  const [reopenAsk, setReopenAsk] = useState(null); // { row, period, message }

  // ── Extend deadline (Past due rows) ───────────────────────────────────────
  // A selection of SHIFTS (assignment ids), separate from the approve selection
  // on All shifts, which holds timecard ids. The dialog previews before it writes
  // and never emails — see lib/timesheetLinkExtend.js.
  const [extendSel, setExtendSel] = useState(() => new Set());
  // Snapshot of the ids at the moment the dialog opened, so clearing the
  // selection after the write does not empty the dialog's own list.
  const [extendIds, setExtendIds] = useState(null);
  const extendableId = (r) => (r && !r.cancelled && !r.noShift && !r.tc && r.assignmentId ? r.assignmentId : null);
  const extendableIds = useMemo(() => missingRows.map(extendableId).filter(Boolean), [missingRows]);
  // Keep the selection to rows still on the tab (filters or period changed).
  useEffect(() => {
    const visible = new Set(extendableIds);
    setExtendSel(prev => {
      let changed = false;
      const next = new Set();
      prev.forEach(id => { if (visible.has(id)) next.add(id); else changed = true; });
      return changed ? next : prev;
    });
  }, [extendableIds]);
  const toggleExtendRow = (id) => setExtendSel(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allExtendOn = extendableIds.length > 0 && extendableIds.every(id => extendSel.has(id));
  const toggleExtendAll = () => setExtendSel(allExtendOn ? new Set() : new Set(extendableIds));

  // `reopenPeriod` is the office's explicit answer to that gate, passed straight
  // through to resendTimesheetLink; the first press never carries it.
  const doResendLink = async (row, { reopenPeriod = null } = {}) => {
    const id = row?.assignmentId;
    if (!id || resending.has(id) || resentOk.has(id)) return;
    // Never issue a link for a cancelled shift. The Not-submitted tab no longer
    // lists them, so this should be unreachable — it is enforced HERE anyway
    // because the failure mode is money: these rows are closed duplicates of days
    // the caregiver was double-scheduled and has already been paid for once, and
    // a link invites a second submission for the same day. A guard at the send
    // call site cannot be bypassed by any future change to which rows render a
    // button.
    if (row.cancelled) {
      toast({
        title: 'This shift was cancelled',
        description: row.cancelledNote
          ? `No timesheet is owed for it, so no link will be sent. ${row.cancelledNote}`
          : 'No timesheet is owed for it, so no link will be sent.',
        variant: 'destructive',
      });
      return;
    }
    // An orphan row (#677) is a timecard with no schedule row behind it. Its
    // assignmentId is the TIMECARD's id, not a shift's, so a send would chase a
    // shift that does not exist; there is nothing to issue a link for. Enforced
    // here as well as in resendTimesheetLink, for the same reason the cancelled
    // guard above is: the call site is what no future change to the rendered
    // rows can slip past.
    if (row.noShift) {
      toast({
        title: 'This day has no shift on the schedule',
        description: 'There is no shift to send a link for. Add it on Scheduling, or approve the hours as they stand on Timecard Approval.',
        variant: 'destructive',
      });
      return;
    }
    // Never MINT a link for a shift that has not started. Links go out
    // automatically ~15 hours ahead, so minting here fills no gap: it hands the
    // caregiver a token the scheduled run then supersedes, and she is left with
    // a dead email — the exact confusion this line of work removes.
    //
    // RE-SENDING one she already holds is a different act with none of that
    // exposure: it writes nothing, mints nothing and revokes nothing, so it
    // cannot collide with the cron whatever the clock says. The gate is
    // therefore on whether a reusable token exists, not on how far off the shift
    // is — which is what lets the office answer "my 4 PM email never arrived"
    // on a shift that is happening right now.
    //
    // The screen's copy of the answer can be stale, so it only shapes the
    // refusal MESSAGE; resendTimesheetLink asks the same question again against
    // the live rows and is the one that decides.
    if (!rowHasReusableLink(row) && api.shiftDueState(row, Date.now()) === api.DUE_NOT_YET) {
      toast({
        title: 'No link has been issued for this shift yet',
        description: notDueYetRefusalMessage(row.scheduledStart),
        variant: 'destructive',
      });
      return;
    }
    const docNoun = (row.docNoun && String(row.docNoun).trim()) || 'Timesheet';
    setResending(prev => new Set(prev).add(id));
    try {
      // Reuses the live token when there is one and revokes nothing; mints only
      // when there is nothing usable. `res.message` is the difference the person
      // on the phone needs — "the earlier email still works too" versus "the
      // earlier email no longer works" — so it is shown verbatim.
      const res = await resendTimesheetLink(row, reopenPeriod ? { reopenPeriod } : {});
      if (res.needsReopen) {
        // Not a refusal and not a send: the period closed, and reopening it is
        // a payroll decision the office has to make on purpose. The dialog
        // below asks; nothing was changed, nothing was sent.
        setReopenAsk({ row, period: res.period, message: res.message });
        return;
      }
      if (res.ok) {
        // Name the address. "I never got it" is most often a wrong address on
        // file, and the office cannot spot that unless the confirmation says
        // where it actually went.
        const to = res.to || row.caregiverEmail || null;
        setResentOk(prev => new Set(prev).add(id));
        toast({
          title: res.title,
          description: to
            ? `${res.message} Sent to ${row.caregiverName} at ${to}.`
            : `${res.message} Sent to ${row.caregiverName}.`,
        });
        // The Link cell reads sent_at / used_at / valid_until out of this same
        // query, so invalidating it flips the row to "Sent {time}" in place.
        refetch();
      } else {
        // NOT latched: an unconfirmed or refused send leaves the row resendable.
        toast({
          title: res.title,
          description: res.message,
          variant: 'destructive',
        });
      }
    } catch (e) {
      toast({ title: `Couldn’t send the ${docNoun} link`, description: String(e?.message || e), variant: 'destructive' });
    } finally {
      setResending(prev => { const n = new Set(prev); n.delete(id); return n; });
    }
  };

  const bulkApprove = async () => {
    const ids = Array.from(selected);
    if (!ids.length) return;
    try {
      await api.bulkSetStatus(ids, 'approved', user);
      toast({ title: `Approved ${ids.length} timecard${ids.length === 1 ? '' : 's'}` });
      setSelected(new Set());
      refetch();
    } catch (e) { toast({ title: 'Bulk approve failed', description: String(e?.message || e), variant: 'destructive' }); }
  };
  const exportCsv = () => {
    // Same `now` the tiles and the tabs were counted at, so a spreadsheet pulled
    // from this screen tallies to the numbers on it.
    const csv = api.rowsToCsv(filtered, { now });
    const label = period ? `${period.period_start}_to_${period.period_end}` : 'all';
    api.downloadCsv(`timesheets_${label}.csv`, csv);
  };

  const periodStatus = period?.status || 'open';
  const statusTone = { open: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300', locked: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300', finalized: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200' }[periodStatus] || '';

  // FIX 3 — a From/To that reaches outside the selected period is the classic
  // silent-clip trap: the data query only holds this period's rows, so earlier /
  // later dates return nothing without saying why. Surface it and offer the
  // one-click switch to a free custom range.
  const outOfPeriod = !!period && ((fFrom && fFrom < period.period_start) || (fTo && fTo > period.period_end));

  return (
    <div className="p-4 md:p-6 w-full space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="w-6 h-6 text-primary" />
          <h1 className="text-xl font-bold">Timesheets</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* FIX 4 — Current / Last period quick toggle. */}
          <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
            <Button
              variant={currentPeriod && periodId === currentPeriod.id ? 'default' : 'ghost'}
              size="sm" className="h-7"
              onClick={() => currentPeriod && setPeriodId(currentPeriod.id)}
              disabled={!currentPeriod}
            >
              Current period
            </Button>
            <Button
              variant={lastPeriod && periodId === lastPeriod.id ? 'default' : 'ghost'}
              size="sm" className="h-7"
              onClick={() => lastPeriod && setPeriodId(lastPeriod.id)}
              disabled={!lastPeriod}
            >
              Last period
            </Button>
          </div>
          <Select value={periodId || ''} onValueChange={setPeriodId} disabled={loadingPeriods || !periods.length}>
            <SelectTrigger className="w-[280px]"><SelectValue placeholder={loadingPeriods ? 'Loading pay periods…' : 'Select pay period'} /></SelectTrigger>
            <SelectContent>
              <SelectItem value={CUSTOM}>All periods / Custom range</SelectItem>
              {periods.map(p => (
                <SelectItem key={p.id} value={p.id}>{api.fmtDate(p.period_start)} – {api.fmtDate(p.period_end)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={exportCsv} disabled={!filtered.length}><Download className="w-4 h-4 mr-1" />Export CSV</Button>
        </div>
      </div>

      {/* FIX 1 — pay-period orientation banner (only for a single real period). */}
      {period && <PayPeriodBanner period={period} />}

      {period && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{api.fmtDate(period.period_start)} – {api.fmtDate(period.period_end)}</span>
          <span className="flex items-center gap-1"><Lock className="w-3.5 h-3.5" />Locks {api.fmtLockAt(period.lock_at) || '—'}</span>
          <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${statusTone}`}>{periodStatus.charAt(0).toUpperCase() + periodStatus.slice(1)}</span>
        </div>
      )}

      {isCustom && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
          <span className="font-medium">Custom range</span>
          <span>— showing every shift from {api.fmtDate(dataStart)} to {api.fmtDate(dataEnd)}, across pay periods. Set the From / To dates below.</span>
        </div>
      )}

      {outOfPeriod && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Your From / To dates fall outside the selected pay period, so only shifts within {api.fmtDate(period.period_start)} – {api.fmtDate(period.period_end)} are loaded.</span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => setPeriodId(CUSTOM)}>Search all dates</Button>
        </div>
      )}

      {/* Summary tiles */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Tile icon={Clock} label="Expected shifts" value={summary.expected} tone="default" />
        <Tile icon={CheckCircle2} label="Submitted" value={summary.submitted} tone="ok" />
        {/* Was "Missing", which counted every shift with no timecard — including
            the 393 nobody had worked yet. It now counts only shifts that have
            ENDED, which is the number the office can actually chase. */}
        <Tile
          icon={FileWarning}
          label="Past due"
          value={due.pastDue}
          tone={due.pastDue ? 'danger' : 'default'}
          sub={
            due.inProgress || due.notDueYet
              ? `${due.inProgress} in progress · ${due.notDueYet} not due yet`
              : 'Ended, with no timesheet'
          }
        />
        <Tile icon={AlertTriangle} label="Needs attention" value={summary.needsAttention} tone={summary.needsAttention ? 'warn' : 'default'} />
      </div>

      {/* A count that quietly drops by eight reads as data loss. Say what was
          left out and give a one-click way to go look at it, so "the Missing
          number changed" is an answer rather than a new question. */}
      {summary.cancelledPhantom > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            <b className="text-foreground">{summary.cancelledPhantom}</b> cancelled shift{summary.cancelledPhantom === 1 ? '' : 's'} in this period {summary.cancelledPhantom === 1 ? 'is' : 'are'} not counted above and {summary.cancelledPhantom === 1 ? 'is' : 'are'} not on the chase list — no timesheet is owed for {summary.cancelledPhantom === 1 ? 'it' : 'them'}.
          </span>
          <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => setFStatus(CANCELLED_FILTER)}>
            Show cancelled
          </Button>
        </div>
      )}

      {/* Days that were worked but never scheduled. This list is timecard-first,
          so these rows are IN the counts above — say so, because a total that
          quietly includes days no shift predicted is as confusing as one that
          quietly drops them. Each is a real day someone has to be paid for. */}
      {summary.unscheduledCards > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50/60 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            <b>{summary.unscheduledCards}</b> timecard{summary.unscheduledCards === 1 ? '' : 's'} in this period {summary.unscheduledCards === 1 ? 'has' : 'have'} no scheduled shift behind {summary.unscheduledCards === 1 ? 'it' : 'them'} — the day was worked, but nothing on the schedule accounts for it. {summary.unscheduledCards === 1 ? 'It is' : 'They are'} counted above and marked <b>Not scheduled</b> in the Scheduled column.
          </span>
        </div>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="p-3 flex flex-wrap items-end gap-2">
          <div className="min-w-[150px]"><Label className="text-xs">LLC</Label>
            <Select value={fLlc} onValueChange={setFLlc}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All LLCs</SelectItem>{llcOptions.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="min-w-[220px]"><Label className="text-xs">Home</Label>
            {/* Checkbox multi-select: pick #2, #12 and #19 and get one view —
                and one screenshot — instead of three. Empty = all homes. */}
            <MultiSelect
              options={homeSelectOptions}
              value={fHomes}
              onChange={setFHomes}
              allLabel="All homes"
              className="w-full"
            />
          </div>
          <div className="min-w-[160px]"><Label className="text-xs">Caregiver</Label>
            <Input value={fCaregiver} onChange={e => setFCaregiver(e.target.value)} placeholder="Search name…" />
          </div>
          <div className="min-w-[150px]"><Label className="text-xs">Status</Label>
            <Select value={fStatus} onValueChange={setFStatus}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{STATUS_FILTERS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" value={fFrom} onChange={e => setFFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" value={fTo} onChange={e => setFTo(e.target.value)} /></div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <TabsList>
            <TabsTrigger value="all">All shifts ({scoped.length})</TabsTrigger>
            <TabsTrigger value="attention">Needs attention ({attentionRows.length})</TabsTrigger>
            {/* Named for what it holds. "Not submitted" was true of 488 rows and
                chaseable for 56 of them; "Past due" is true of exactly the rows
                on the tab, and matches the tile above it in a screenshot. */}
            <TabsTrigger value="missing">Past due ({missingRows.length})</TabsTrigger>
          </TabsList>
          {tab === 'all' && (
            <div className="flex items-center gap-2">
              {sort.key && (
                <Button size="sm" variant="ghost" onClick={resetSort} title="Return to the default most-actionable-first order">
                  <RotateCcw className="w-4 h-4 mr-1" />Reset to default
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setShowBulk(true)} disabled={!period || !filtered.length}>
                <FileDown className="w-4 h-4 mr-1" />Download PDFs
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowRecap(true)} disabled={!period || !rows.length}>
                <MailCheck className="w-4 h-4 mr-1" />Send recaps
              </Button>
              <Button size="sm" onClick={bulkApprove} disabled={!selected.size}>
                <CheckCircle2 className="w-4 h-4 mr-1" />Approve selected ({selected.size})
              </Button>
            </div>
          )}
        </div>

        {/* One heading over whichever tab is open, so a screenshot of it says
            what it is: the list, the homes, the dates and the row count. The
            tab count above is the SCOPE count and does not move with the Status
            filter — the "Showing N of M" line here is what explains a shorter
            grid, so the two numbers never look like a contradiction. */}
        <div className="mt-3">
          <ViewHeading
            viewLabel={headingLabel}
            homes={selectedHomes}
            allHomesCount={homeOptions.length}
            from={fFrom} to={fTo}
            shown={headingShown}
            total={scoped.length}
            extra={fStatus !== 'all' && (
              <>
                <span>Status filter: <b className="text-foreground">{statusFilterLabel}</b>.</span>
                <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => setFStatus('all')}>
                  <RotateCcw className="w-3 h-3 mr-1" />Show all statuses
                </Button>
              </>
            )}
          />
        </div>

        {/* ALL SHIFTS */}
        <TabsContent value="all" className="mt-0">
          <GridTable
            rows={sortedFiltered} isLoading={isLoading || isFetching} now={now}
            selectable selected={selected} onToggleRow={toggleRow} onToggleAll={toggleAll}
            selectableRows={selectableRows}
            sort={sort} onSort={toggleSort} recapByKey={recapByKey}
            onApprove={id => doStatus(id, 'approved')} onReject={openRejectFor}
            onOpenPreview={setPreviewRow}
            onEnter={setEnterRow} onEdit={setEditRow}
            onDownloadDaily={downloadDaily} dlDaily={dlDaily}
            onDownloadPeriod={downloadPeriod} dlPeriod={dlPeriod}
            canDoubleShift={canDoubleShift} onDoubleShift={setDsRow}
            canAdjustRow={canAdjustRow} onAdjust={setAdjRow}
            onResendLink={doResendLink} resending={resending} resentOk={resentOk}
          />
        </TabsContent>

        {/* NEEDS ATTENTION */}
        <TabsContent value="attention" className="mt-0">
          {attentionRows.length === 0 ? (
            <EmptyState text="Nothing needs attention in this view." />
          ) : (
            <>
              {/* Filter chips — one per flag present, with its own count. Click to
                  narrow the list to that flag; red flags first. */}
              <div className="flex flex-wrap items-center gap-1.5 mb-3">
                {ATTENTION_FLAGS.filter(f => attentionCounts[f.key]).map(f => {
                  const active = attnFilters.has(f.key);
                  return (
                    <button
                      key={f.key} type="button" onClick={() => toggleAttnFilter(f.key)}
                      aria-pressed={active}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${CHIP_TONE[f.tone]} ${active ? 'ring-2 ring-offset-1 ring-current' : 'opacity-80 hover:opacity-100'}`}
                    >
                      {f.label} <span className="tabular-nums">{attentionCounts[f.key]}</span>
                    </button>
                  );
                })}
                {attnFilters.size > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => setAttnFilters(new Set())}>
                    <RotateCcw className="w-3.5 h-3.5 mr-1" />Clear
                  </Button>
                )}
              </div>
              {attentionShown.length === 0 ? (
                <EmptyState text="No rows match the selected flags." />
              ) : (
                <div className="space-y-4">
                  {/* Same grouping as the two grids, so all three tabs read the
                      same way in a screenshot. */}
                  {groupRowsByHome(attentionShown).map(g => (
                    <div key={g.key} className="space-y-2">
                      <div className="flex items-baseline gap-2 border-b border-border pb-1">
                        <span className="text-sm font-semibold">{api.homeLabel(g)}</span>
                        <span className="text-xs text-muted-foreground">{g.rows.length} shift{g.rows.length === 1 ? '' : 's'}</span>
                      </div>
                      {g.rows.map(r => <AttentionCard key={r.rowKey} row={r} onApprove={id => doStatus(id, 'approved')} onReject={openRejectFor} onOpenPreview={setPreviewRow} onEdit={setEditRow} onDownloadDaily={downloadDaily} dlDaily={dlDaily} canDoubleShift={canDoubleShift} onDoubleShift={setDsRow} canAdjustRow={canAdjustRow} onAdjust={setAdjRow} />)}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </TabsContent>

        {/* NOT SUBMITTED */}
        <TabsContent value="missing" className="mt-0">
          {/* Both banners are scope-aware, unlike the period-wide tiles: filter to
              one caregiver and they say how many of HER shifts are off the chase
              list, and why. That is the question the office was actually asking
              her about — and answering it here is what stops a shorter list
              reading as data loss. */}
          {(dueInView.inProgress > 0 || dueInView.notDueYet > 0) && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {dueInView.inProgress > 0 && (
                  <><b className="text-foreground">{dueInView.inProgress}</b> shift{dueInView.inProgress === 1 ? '' : 's'} in progress</>
                )}
                {dueInView.inProgress > 0 && dueInView.notDueYet > 0 && ' · '}
                {dueInView.notDueYet > 0 && (
                  <><b className="text-foreground">{dueInView.notDueYet}</b> not due yet</>
                )}
                {' '}in this view {dueInView.inProgress + dueInView.notDueYet === 1 ? 'is' : 'are'} not listed here — nothing is owed until the shift ends, and a live-in shift does not end until 6:59 the next morning.
              </span>
              <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => { setFStatus(api.DUE_IN_PROGRESS); setTab('all'); }}>
                Show in progress
              </Button>
              <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => { setFStatus(api.DUE_NOT_YET); setTab('all'); }}>
                Show not due yet
              </Button>
            </div>
          )}
          {phantomInView > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                <b className="text-foreground">{phantomInView}</b> cancelled shift{phantomInView === 1 ? '' : 's'} in this view {phantomInView === 1 ? 'is' : 'are'} not listed here — no timesheet is owed and no link will be sent.
              </span>
              <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => { setFStatus(CANCELLED_FILTER); setTab('all'); }}>
                Show cancelled
              </Button>
            </div>
          )}
          {missingRows.length === 0 ? (
            <EmptyState text="Nothing is past due in this view — every shift that has ended has a timesheet." />
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
                {missingSort.key && (
                  <Button size="sm" variant="ghost" onClick={resetMissingSort} title="Return to the default newest-first order">
                    <RotateCcw className="w-4 h-4 mr-1" />Reset to default
                  </Button>
                )}
                {/* Pushes out the expiry on the selected shifts' links. Previews
                    first, never emails — Resend link stays the emailing button. */}
                <Button size="sm" variant="outline" onClick={() => setExtendIds(Array.from(extendSel))} disabled={!extendSel.size}
                  title="Extend how long the selected shifts' links work. Does not email anyone.">
                  <CalendarClock className="w-4 h-4 mr-1" />Extend deadline ({extendSel.size})
                </Button>
              </div>
              <div className="rounded-md border border-border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8">
                        {extendableIds.length > 0 && <Checkbox checked={allExtendOn} onCheckedChange={toggleExtendAll} aria-label="Select all shifts" />}
                      </TableHead>
                      <SortHead label="Caregiver" sortKey="caregiver" sort={missingSort} onSort={toggleMissingSort} />
                      {/* Grouped by home — the home is the group heading, not a
                          column repeated down every row. */}
                      <SortHead label="LLC" sortKey="llc" sort={missingSort} onSort={toggleMissingSort} />
                      <SortHead label="Date" sortKey="date" sort={missingSort} onSort={toggleMissingSort} />
                      <SortHead label="Scheduled" sortKey="scheduled" sort={missingSort} onSort={toggleMissingSort} />
                      <SortHead label="Link" sortKey="link" sort={missingSort} onSort={toggleMissingSort} />
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groupRowsByHome(missingSorted).map(g => (
                      <React.Fragment key={g.key}>
                        {/* Select, Caregiver, LLC, Date, Scheduled, Link, Actions. */}
                        <HomeHeadingRow group={g} colSpan={7} />
                        {g.rows.map(r => {
                          // missingRows already excludes cancelled shifts, so this is
                          // belt and braces — but the failure it prevents is paying a
                          // caregiver twice for one day, so the button is gated on the
                          // recorded status here as well as in doResendLink.
                          const blocked = r.cancelled;
                          const extId = extendableId(r);
                          return (
                            <TableRow key={r.rowKey}>
                              <TableCell>
                                {extId && <Checkbox checked={extendSel.has(extId)} onCheckedChange={() => toggleExtendRow(extId)} aria-label={`Select ${r.caregiverName}`} />}
                              </TableCell>
                              <TableCell className="font-medium">
                                <button type="button" onClick={() => setPreviewRow(r)} className="text-left hover:underline focus:underline focus:outline-none" title="Open timesheet preview">
                                  {r.caregiverName}
                                </button>
                              </TableCell>
                              <TableCell>{r.llcName || '—'}</TableCell>
                              <TableCell>{api.fmtDate(r.workDate)}</TableCell>
                              <TableCell className="whitespace-nowrap">{api.fmtSpan(r.scheduledStart, r.scheduledEnd)}</TableCell>
                              {/* Same LinkCell as the All shifts grid, so the two tabs
                                  never tell a Team Lead two different stories. */}
                              <TableCell><LinkCell row={r} /></TableCell>
                              <TableCell className="text-right whitespace-nowrap">
                                {!blocked && <Button size="sm" variant="outline" className="mr-1" onClick={() => setEnterRow(r)}><UserPlus className="w-3.5 h-3.5 mr-1" />Enter for caregiver</Button>}
                                {/* Latched OFF after a CONFIRMED send, to stop one
                                    row being mailed twice in a burst. A resend now
                                    re-sends the live token and revokes nothing, so
                                    the caregiver's earlier email keeps working.
                                    Same component as the All shifts tab — the two
                                    tabs must never offer two different buttons. */}
                                <ResendLinkButton
                                  row={r}
                                  resending={resending}
                                  resentOk={resentOk}
                                  onResend={doResendLink}
                                  className=""
                                />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </React.Fragment>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </TabsContent>
      </Tabs>

      <TimesheetDrawer
        row={previewRow}
        onClose={() => setPreviewRow(null)}
        onApprove={(id) => { setPreviewRow(null); doStatus(id, 'approved'); }}
        onReject={(id) => { setPreviewRow(null); openRejectFor(id); }}
        onDownloadDaily={downloadDaily}
        dlDaily={dlDaily}
      />
      {enterRow && <EnterModal row={enterRow} onClose={() => setEnterRow(null)} onSaved={() => { setEnterRow(null); refetch(); }} />}
      {editRow && <TimecardDetailModal row={editRow} onClose={() => setEditRow(null)} onSaved={() => { setEditRow(null); refetch(); }} />}
      {dsRow && <DoubleShiftDialog row={dsRow} period={period} onClose={() => setDsRow(null)} onSaved={() => { setDsRow(null); refetch(); }} />}
      {adjRow && canAdjustRow(adjRow) && (
        <PayrollAdjustmentDialog
          row={adjRow}
          onClose={() => setAdjRow(null)}
          onSaved={() => {
            setAdjRow(null);
            // Refresh the outstanding list so reopening the dialog shows the new row.
            qc.invalidateQueries({ queryKey: ['adjustment-outstanding'] });
          }}
        />
      )}
      {showRecap && <SendRecapsModal period={period} rows={rows} onClose={() => setShowRecap(false)} onQueued={refetchRecaps} />}
      {showBulk && <BulkDownloadModal period={period} rows={filtered} onClose={() => setShowBulk(false)} />}
      <RejectTimecardDialog
        row={rejectRow}
        open={!!rejectRow}
        submitting={rejecting}
        onClose={() => { if (!rejecting) setRejectRow(null); }}
        onConfirm={submitReject}
      />
      {extendIds && (
        <ExtendDeadlineDialog
          assignmentIds={extendIds}
          onClose={() => setExtendIds(null)}
          onDone={() => { setExtendSel(new Set()); refetch(); }}
        />
      )}
      {reopenAsk && (
        <ReopenPayPeriodDialog
          ask={reopenAsk}
          busy={resending.has(reopenAsk.row?.assignmentId)}
          userEmail={user?.email || ''}
          onClose={() => setReopenAsk(null)}
          onConfirm={async (reason) => {
            const { row } = reopenAsk;
            setReopenAsk(null);
            await doResendLink(row, { reopenPeriod: { confirmed: true, reason, userEmail: user?.email || '' } });
          }}
        />
      )}
    </div>
  );
}

// ── REOPEN A CLOSED PAY PERIOD TO RESEND A LINK ─────────────────────────────
// The portal refuses a submission once pay_period.lock_at has passed, whatever
// the link says, and a link minted after that moment is born expired (the grace
// trigger caps valid_until at the OPEN period's lock_at). So the only way to
// give this caregiver a working link is to move the period's lock — which
// reopens it for EVERYONE in the period and can turn a closed payroll into a
// correction payment. That is a decision, not a side effect: it is made here,
// by name, with a reason, and recorded on the activity log by the send.
function ReopenPayPeriodDialog({ ask, busy, userEmail, onClose, onConfirm }) {
  const [reason, setReason] = useState('');
  const { row, period, message } = ask || {};
  const docNoun = (row?.docNoun && String(row.docNoun).trim()) || 'Timesheet';
  const ready = reason.trim().length >= 3 && !busy;
  return (
    <Dialog open onOpenChange={o => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Lock className="w-5 h-5" />Reopen this pay period?</DialogTitle>
          <DialogDescription>
            {row?.caregiverName} · {api.fmtDate(row?.workDate)}
            {period?.period_start ? ` · pay period ${api.fmtDate(period.period_start)} – ${api.fmtDate(period.period_end)}` : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-amber-800 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{message}</span>
          </div>
          <p className="text-sm text-muted-foreground">
            Confirming moves the period’s lock to 48 hours from now and sends {row?.caregiverName} a {docNoun.toLowerCase()} link that works until then.
            Cancelling sends nothing and changes nothing.
          </p>
          <div className="space-y-1">
            <Label htmlFor="reopen-reason">Why is this period being reopened?</Label>
            <Textarea
              id="reopen-reason"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g. Caregiver in the office to submit four past-due days; links had expired."
              rows={3}
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">Recorded on the activity log with {userEmail || 'your account'}.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => onConfirm(reason.trim())} disabled={!ready}>
            {busy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Send className="w-4 h-4 mr-1" />}
            Reopen and send link
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EmptyState({ text }) {
  return <div className="text-center text-sm text-muted-foreground py-12 border border-dashed border-border rounded-md">{text}</div>;
}

function BreaksCell({ tc }) {
  const s = api.breaksSummary(tc);
  return s ? <span className="text-xs">{s}</span> : <span className="text-muted-foreground">—</span>;
}

// ── Link column ─────────────────────────────────────────────────────────────
// Answers the question the Status column cannot: "did she get it?"
//
// Status reads "Not submitted" identically whether the link went out last night,
// went out three days late, or never went out at all — three completely
// different conversations. This cell separates them, and shows the exact send
// time (never "5 days ago") because that is how a Team Lead spots a link that
// was issued three days after the shift.
//
// The tooltip carries what the row has no width for — expiry, reminders,
// reissue — plus the SENDER, which the Home and LLC columns cannot convey. A
// multi-home caregiver gets a different from-address and a different word for
// the document at each LLC ("Contractor Activity" vs "Task Completion", neither
// of them "timesheet"), which is exactly why one caregiver could not tell which
// email mattered. Quoting the caregiver's own document noun lets a Team Lead
// say "check the email from Love and Serenity, it says Task Completion."
//
// The token and the /t/{token} portal URL are NEVER rendered here. That token
// IS the caregiver's identity — it is the whole authentication model — so
// putting it in an office-facing table would let anyone with screen access
// submit as her.
const LINK_TONE = {
  danger: 'text-red-700 dark:text-red-400 font-semibold',
  warn: 'text-amber-700 dark:text-amber-400 font-semibold',
  ok: 'text-foreground',
  muted: 'text-muted-foreground',
};

// ── "Resend link", one component, two tabs ──────────────────────────────────
//
// The Past due tab has always had this button. The office also needs it on the
// shift that is HAPPENING — a caregiver rings to say yesterday's 4 PM email
// never arrived, and until now the only answer was a developer running SQL,
// which revokes her live link and mints a replacement she has no reason to
// trust. So the same button now renders on the All shifts tab for in-progress
// and not-due rows.
//
// It is ONE component precisely so the two tabs cannot drift: same label, same
// latch, same refusals, same handler. What it never does is decide anything the
// send does not re-decide — the row is a cached snapshot, so this only shapes
// the affordance and its tooltip.
//
// The not-due row keeps its button ENABLED even when the screen can see no
// reusable token. A disabled control explains itself only on hover; the toast is
// what the office actually reads, and the honest answer — a link is coming, at
// roughly this time — is worth a press.
function ResendLinkButton({ row, resending, resentOk, onResend, className = 'mr-1' }) {
  const sending = resending?.has(row.assignmentId);
  const alreadySent = resentOk?.has(row.assignmentId);
  // Belt and braces against the render list: a cancelled shift is a closed
  // duplicate of a day already paid once, and a link invites a second
  // submission for it. Gated here AND in doResendLink.
  const blocked = !!row.cancelled;
  const willExplainWait = !blocked
    && !rowHasReusableLink(row)
    && api.shiftDueState(row, Date.now()) === api.DUE_NOT_YET;

  const title = blocked
    ? 'This shift was cancelled — no timesheet is owed, so no link will be sent'
    : alreadySent
      ? 'Link sent — refresh the page if you need to send it again'
      : willExplainWait
        ? notDueYetRefusalMessage(row.scheduledStart)
        : 'Re-send this caregiver their link for this shift — the one they already have keeps working';

  return (
    <Button
      size="sm"
      variant="ghost"
      className={className}
      disabled={sending || alreadySent || blocked}
      onClick={() => onResend(row)}
      title={title}
    >
      {sending
        ? <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
        : alreadySent
          ? <MailCheck className="w-3.5 h-3.5 mr-1" />
          : <Send className="w-3.5 h-3.5 mr-1" />}
      {alreadySent ? 'Link sent' : sending ? 'Sending…' : 'Resend link'}
    </Button>
  );
}

function LinkCell({ row }) {
  const s = row.linkState;
  // null = this loader never queried timesheet_link. Unknown is not "Not sent".
  if (!s) return <span className="text-muted-foreground">—</span>;

  const detail = [];
  detail.push(
    s.expiresPassed
      ? `Expired ${api.fmtDayTime(s.validUntil)}`
      : s.validUntil ? `Expires ${api.fmtDayTime(s.validUntil)}` : 'No expiry on file',
  );
  // The headline already shows the send time on a "Sent" row; on every other
  // state surface it here, because a late send is the signal being hunted.
  if (s.sentAt && s.key !== 'sent') detail.push(`Sent ${api.fmtDayTime(s.sentAt)}`);
  // The re-send trace, spelled out in the tooltip too: a token re-sent to a lost
  // inbox reuses itself and cannot move the send time, so the headline can look
  // unchanged even after several sends. The count is what makes that visible.
  if (s.emailCount > 1) detail.push(`Emailed ${s.emailCount} times${s.lastEmailedAt ? `, last ${api.fmtDayTime(s.lastEmailedAt)}` : ''}`);
  detail.push(s.reminders === 0 ? 'No reminders sent' : `${s.reminders} reminder${s.reminders === 1 ? '' : 's'} sent`);
  if (s.reissued) detail.push('Reissued');
  if (s.revokedBeforeSend) detail.push('Revoked before it was ever sent');

  const sender = row.senderAddress
    ? (row.docNoun
      ? `Arrives from ${row.senderAddress} as a “${row.docNoun}”`
      : `Arrives from ${row.senderAddress}`)
    : null;

  // The second line ("Re-sent today 1:51 PM (2x)") appears only when the token
  // was actually emailed again after issuance; the call-them treatment fires when
  // the chasing has clearly stopped working — see isOverEmailed. row.tc is the
  // gate: a link that produced a timecard is never flagged.
  const resentLine = api.linkResentText(s);
  const overEmailed = api.isOverEmailed(s, !!row.tc);

  const cell = (
    <span className="inline-flex flex-col items-start leading-tight gap-0.5">
      <span className={`text-xs whitespace-nowrap ${LINK_TONE[s.tone] || LINK_TONE.muted}`}>
        {api.linkStateText(s)}
      </span>
      {resentLine && (
        <span className="text-xs whitespace-nowrap text-blue-700 dark:text-blue-400">
          {resentLine}
        </span>
      )}
      {overEmailed && (
        <span className="text-xs whitespace-nowrap font-semibold text-red-700 dark:text-red-400 inline-flex items-center gap-1">
          <Phone className="w-3 h-3 shrink-0" aria-hidden="true" />
          {api.overEmailedText(s)}
        </span>
      )}
    </span>
  );

  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex cursor-help">{cell}</span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          <div className="text-xs space-y-0.5">
            {detail.map((d, i) => <div key={i}>{d}</div>)}
            {sender && <div className="pt-1 border-t border-border/50 mt-1">{sender}</div>}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function SortHead({ label, sortKey, sort, onSort, className }) {
  const active = sort?.key === sortKey;
  const Icon = active ? (sort.dir === 'asc' ? ChevronUp : ChevronDown) : ChevronsUpDown;
  return (
    <TableHead className={className}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1 font-medium hover:text-foreground"
        aria-label={`Sort by ${label}${active ? (sort.dir === 'asc' ? ', ascending' : ', descending') : ''}`}
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        {label}<Icon className={`w-3.5 h-3.5 ${active ? 'opacity-100' : 'opacity-40'}`} aria-hidden="true" />
      </button>
    </TableHead>
  );
}

// The Scheduled column, in one place.
//
// A timecard-first list has rows the schedule cannot explain, and this cell is
// where that has to be said out loud rather than shown as a blank or — worse — as
// the caregiver's own certified window, which would read exactly like a shift
// somebody planned. Two cases beyond the ordinary span:
//   • no shift at all            → "Not scheduled"
//   • the shift is someone ELSE's → the span, plus whose shift it actually is
//     (the 7/31 Abundant Peace case: Filipe's card against Atelaite's row)
function ScheduledCell({ row }) {
  if (row.noShift) {
    return (
      <span className="text-amber-700 dark:text-amber-400" title="No schedule row for this caregiver at this home on this date.">
        Not scheduled
      </span>
    );
  }
  return (
    <span>
      {api.schedSpan(row)}
      {row.scheduledForName && (
        <span
          className="block text-[10px] text-amber-700 dark:text-amber-400"
          title={`This timecard is against a shift scheduled to ${row.scheduledForName}.`}
        >
          shift scheduled to {row.scheduledForName}
        </span>
      )}
    </span>
  );
}

// `now` is the page's ticking instant, passed down rather than re-read here: the
// tiles, the tab counts and these badges must all describe the same moment. A
// row reading "Past due" under a tile that still says the shift is in progress is
// the same class of contradiction this whole change exists to remove.
function GridTable({ rows, isLoading, now = Date.now(), selectable, selected, onToggleRow, onToggleAll, selectableRows, sort, onSort, recapByKey = {}, onApprove, onReject, onOpenPreview, onEnter, onEdit, onDownloadDaily, dlDaily, onDownloadPeriod, dlPeriod, canDoubleShift, onDoubleShift, canAdjustRow, onAdjust, onResendLink, resending, resentOk }) {
  if (isLoading) return <div className="text-center text-sm text-muted-foreground py-12">Loading timesheets…</div>;
  if (!rows.length) return <EmptyState text="No shifts match the current filters." />;
  // Caregiver, LLC, Date, Scheduled, Submitted, Breaks, Status, Link, Recap,
  // Signed at, Source, Actions — plus the select-all column when shown. Drives
  // the colSpan on each home heading row.
  const colCount = 12 + (selectable ? 1 : 0);
  const hasSelectable = selectableRows.length > 0;
  const allSelected = hasSelectable && selectableRows.every(r => selected.has(r.tc.id));
  return (
    <div className="rounded-md border border-border overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            {/* FIX 4: only render the select-all checkbox when the current view
                actually has an approvable row — otherwise the header cell is empty. */}
            {selectable && <TableHead className="w-8">{hasSelectable ? <Checkbox checked={allSelected} onCheckedChange={onToggleAll} aria-label="Select all approvable" /> : null}</TableHead>}
            <SortHead label="Caregiver" sortKey="caregiver" sort={sort} onSort={onSort} />
            {/* No Home column: the rows are grouped by home and the home is the
                group heading (see groupRowsByHome). */}
            <SortHead label="LLC" sortKey="llc" sort={sort} onSort={onSort} />
            <SortHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
            <TableHead>Scheduled</TableHead><TableHead>Submitted</TableHead><TableHead>Breaks</TableHead>
            <SortHead label="Status" sortKey="status" sort={sort} onSort={onSort} />
            <TableHead>Link</TableHead>
            <TableHead>Recap</TableHead>
            <SortHead label="Signed at" sortKey="signed" sort={sort} onSort={onSort} />
            <TableHead>Source</TableHead><TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groupRowsByHome(rows).map(g => (
            <React.Fragment key={g.key}>
              <HomeHeadingRow group={g} colSpan={colCount} />
              {g.rows.map(r => {
                const tcId = r.tc && (r.statusKey === 'submitted' || r.statusKey === 'admin_manual') ? r.tc.id : null;
                // The board does not put this caregiver at this home on this
                // date. Approve is withheld and the reason renders on the row.
                const boardBlocked = !!r.boardCheck?.blocked;
                return (
                  <TableRow key={r.rowKey} className={attentionSeverity(r.attention) >= 2 ? 'bg-red-50/50 dark:bg-red-950/15' : r.attention ? 'bg-amber-50/40 dark:bg-amber-950/10' : ''}>
                    {selectable && <TableCell>{tcId ? <Checkbox checked={selected.has(tcId)} onCheckedChange={() => onToggleRow(tcId)} aria-label="Select row" /> : null}</TableCell>}
                    <TableCell className={`break-words ${r.attention ? 'font-bold' : 'font-medium'} ${nameToneClass(r)}`}>
                      <button
                        type="button"
                        onClick={() => onOpenPreview?.(r)}
                        className="text-left hover:underline focus:underline focus:outline-none"
                        title="Open timesheet preview"
                        aria-label={`Open timesheet preview for ${r.caregiverName} on ${api.fmtDate(r.workDate)}`}
                      >
                        {r.caregiverName}
                      </button>
                      {r.tc?.double_shift && <div className="mt-1"><DoubleShiftBadge tc={r.tc} /></div>}
                      {r.attention && <div className="mt-1"><AttentionChips attention={r.attention} /></div>}
                      {/* One line in the grid; the full sentence is the button's
                          tooltip and the drawer's red panel. */}
                      <BoardBlockNotice boardCheck={r.boardCheck} compact />
                    </TableCell>
                    <TableCell className="break-words">{r.llcName || '—'}</TableCell>
                    <TableCell className="whitespace-nowrap">{api.fmtDate(r.workDate)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs"><ScheduledCell row={r} /></TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{r.tc ? api.submittedSpan(r) : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell><BreaksCell tc={r.tc} /></TableCell>
                    <TableCell>
                      {/* A cancelled shift with no timecard has nothing to say about
                          submission, so the Cancelled badge REPLACES the misleading
                          "Not submitted". A cancelled shift that DOES carry a card
                          keeps its real status and shows Cancelled beside it — that
                          card is still reviewed and still pays. */}
                      {r.cancelled && !r.tc
                        ? <CancelledBadge note={r.cancelledNote} />
                        : (() => {
                          // rowState, not r.statusLabel. On a shift with no
                          // timecard the honest badge says whether the shift has
                          // HAPPENED — Past due / In progress / Not due yet —
                          // never a flat "Not submitted" that reads the same for
                          // a day that is two days late and a day a week away.
                          const st = api.rowState(r, now);
                          const detail = r.tc ? '' : api.dueStateDetail(r, now);
                          return (
                            <>
                              <StatusBadge statusKey={st.key} label={st.label} title={detail} />
                              {detail && <div className="text-[10px] text-muted-foreground mt-0.5">{detail}</div>}
                              {r.cancelled && <div className="mt-1"><CancelledBadge note={r.cancelledNote} /></div>}
                            </>
                          );
                        })()}
                      {r.signatureName && <div className="text-[10px] text-muted-foreground mt-0.5 flex items-center gap-0.5"><PenLine className="w-2.5 h-2.5" />{r.signatureName}</div>}
                    </TableCell>
                    <TableCell><LinkCell row={r} /></TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <RecapBadge recap={recapByKey[api.recapKey(r.staffId, r.llcId)]} />
                        {/* BUILD 2: per-caregiver pay-period sheet (this caregiver at this LLC). */}
                        {r.staffId && r.llcId && (() => {
                          const busy = dlPeriod?.has(api.recapKey(r.staffId, r.llcId));
                          return (
                            <Button
                              size="sm" variant="ghost" className="h-7 px-1.5 shrink-0"
                              onClick={() => onDownloadPeriod(r)} disabled={busy}
                              title="Download this caregiver's pay-period timesheet PDF"
                              aria-label={`Download pay-period timesheet PDF for ${r.caregiverName}`}
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />}
                            </Button>
                          );
                        })()}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{r.signedAt ? api.fmtDateTime(r.signedAt) : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs"><SourceCell row={r} /></TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button
                        size="sm" variant="ghost"
                        onClick={() => onOpenPreview?.(r)}
                        title="Preview the full timesheet on screen (no download)"
                        aria-label={`Preview timesheet for ${r.caregiverName} on ${api.fmtDate(r.workDate)}`}
                      >
                        <Eye className="w-4 h-4" />
                      </Button>
                      {/* No "Enter for caregiver" on a cancelled shift with no card.
                          These rows are closed duplicates of days already paid once,
                          so entering a timecard against one is the same double-pay
                          mistake as reissuing its link. */}
                      {/* Nor on a shift that has not started: there are no hours
                          to record yet, and a card entered ahead of the shift is
                          a claim about work nobody has performed. */}
                      {!r.tc && !r.cancelled && api.shiftDueState(r, now) !== api.DUE_NOT_YET
                        && <Button size="sm" variant="outline" onClick={() => onEnter(r)}><UserPlus className="w-3.5 h-3.5 mr-1" />Enter</Button>}
                      {/* Resend link, for the rows the Past due tab cannot show.
                          A shift IN PROGRESS is the case the office rings about —
                          "my email from yesterday never arrived", on a shift that
                          is happening now and is therefore not past due. A NOT-DUE
                          row is offered it too: if its link is already minted and
                          unused, re-sending reuses that same token; if it is not
                          minted yet, pressing it says when the automatic send
                          happens instead of leaving the office guessing.
                          Past-due rows are deliberately NOT duplicated here — the
                          Past due tab is where that chase is worked. */}
                      {onResendLink && !r.tc && !r.cancelled && !r.noShift && r.assignmentId
                        && api.shiftDueState(r, now) !== api.DUE_PAST
                        && <ResendLinkButton row={r} resending={resending} resentOk={resentOk} onResend={onResendLink} className="" />}
                      {tcId && <>
                        <Button size="sm" variant="ghost" className="text-green-700 dark:text-green-400" onClick={() => onApprove(tcId)} disabled={boardBlocked} title={boardBlocked ? r.boardCheck.message : undefined} aria-label={boardBlocked ? `Cannot approve: ${r.boardCheck.message}` : 'Approve'}><CheckCircle2 className="w-4 h-4" /></Button>
                        <Button size="sm" variant="ghost" className="text-red-700 dark:text-red-400" onClick={() => onReject(tcId)}><XCircle className="w-4 h-4" /></Button>
                      </>}
                      {r.tc && <Button size="sm" variant="ghost" onClick={() => onEdit(r)}><PenLine className="w-4 h-4" /></Button>}
                      {/* Double-shift approval — management roles only (canDoubleShift). */}
                      {canDoubleShift && r.tc && (
                        <Button
                          size="sm" variant="ghost"
                          className={r.tc.double_shift ? 'text-orange-700 dark:text-orange-400' : ''}
                          onClick={() => onDoubleShift(r)}
                          title={r.tc.double_shift ? 'Adjust double shift (2× daily rate)' : 'Approve double shift (2× daily rate)'}
                          aria-label={`${r.tc.double_shift ? 'Adjust' : 'Approve'} double shift for ${r.caregiverName} on ${api.fmtDate(r.workDate)}`}
                        >
                          <Layers className="w-4 h-4" />
                        </Button>
                      )}
                      {/* Payroll adjustment — canCreatePayrollAdjustment, home-scoped
                          per row (canAdjustRow, which also requires r.staffId).
                          Keyed off the caregiver, not the timecard: a bonus or a
                          deduction is period-level, so it is offered even on a row
                          with no card yet. */}
                      {canAdjustRow(r) && (
                        <Button
                          size="sm" variant="ghost"
                          onClick={() => onAdjust(r)}
                          title="Add a bonus or deduction to this caregiver's payout"
                          aria-label={`Add a payroll adjustment for ${r.caregiverName}`}
                        >
                          <Wallet className="w-4 h-4" />
                        </Button>
                      )}
                      {/* BUILD 1: signed daily sheet — only on rows that have a timecard. */}
                      {r.tc && (
                        <Button
                          size="sm" variant="ghost"
                          onClick={() => onDownloadDaily(r)} disabled={dlDaily?.has(r.tc.id)}
                          title="Download signed daily timesheet PDF"
                          aria-label={`Download signed daily timesheet PDF for ${r.caregiverName} on ${api.fmtDate(r.workDate)}`}
                        >
                          {dlDaily?.has(r.tc.id) ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </React.Fragment>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function AttentionCard({ row, onApprove, onReject, onOpenPreview, onEdit, onDownloadDaily, dlDaily, canDoubleShift, onDoubleShift, canAdjustRow, onAdjust }) {
  const a = row.attention;
  const tc = row.tc || {};
  const tcId = row.tc && (row.statusKey === 'submitted' || row.statusKey === 'admin_manual') ? row.tc.id : null;
  const boardBlocked = !!row.boardCheck?.blocked;
  // Routed through the same helper as the grid and the drawer, so all three name
  // a row the same way. An attention row always carries a timecard, so in
  // practice this returns the timecard status — the shared call is what keeps it
  // that way if that ever stops being true.
  const st = api.rowState(row);
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold">
              <button type="button" onClick={() => onOpenPreview?.(row)} className={`text-left hover:underline focus:underline focus:outline-none ${nameToneClass(row)}`} title="Open timesheet preview">
                {row.caregiverName}
              </button>
              <span className="text-muted-foreground font-normal"> · {api.homeLabel(row)}{row.llcName ? ` · ${row.llcName}` : ''} · {api.fmtDate(row.workDate)}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1"><DoubleShiftBadge tc={row.tc} /><AttentionChips attention={a} /></div>
            {/* The attention card has room for the whole message, and this is
                the tab a blocked row lands on. */}
            {boardBlocked && <div className="mt-2 max-w-2xl"><BoardBlockNotice boardCheck={row.boardCheck} /></div>}
          </div>
          <div className="flex items-center gap-1">
            <StatusBadge statusKey={st.key} label={st.label} />
            {tcId && <>
              <Button size="sm" variant="outline" onClick={() => onApprove(tcId)} disabled={boardBlocked} title={boardBlocked ? row.boardCheck.message : undefined}>Approve</Button>
              <Button size="sm" variant="outline" onClick={() => onReject(tcId)}>Reject</Button>
            </>}
            {row.tc && <Button size="sm" variant="ghost" onClick={() => onEdit(row)}><PenLine className="w-4 h-4" /></Button>}
            {canDoubleShift && row.tc && (
              <Button
                size="sm" variant="ghost"
                className={row.tc.double_shift ? 'text-orange-700 dark:text-orange-400' : ''}
                onClick={() => onDoubleShift(row)}
                title={row.tc.double_shift ? 'Adjust double shift (2× daily rate)' : 'Approve double shift (2× daily rate)'}
                aria-label={`${row.tc.double_shift ? 'Adjust' : 'Approve'} double shift for ${row.caregiverName}`}
              >
                <Layers className="w-4 h-4" />
              </Button>
            )}
            {canAdjustRow(row) && (
              <Button
                size="sm" variant="ghost"
                onClick={() => onAdjust(row)}
                title="Add a bonus or deduction to this caregiver's payout"
                aria-label={`Add a payroll adjustment for ${row.caregiverName}`}
              >
                <Wallet className="w-4 h-4" />
              </Button>
            )}
            {row.tc && onDownloadDaily && (
              <Button
                size="sm" variant="ghost"
                onClick={() => onDownloadDaily(row)} disabled={dlDaily?.has(row.tc.id)}
                title="Download signed daily timesheet PDF"
                aria-label={`Download signed daily timesheet PDF for ${row.caregiverName} on ${api.fmtDate(row.workDate)}`}
              >
                {dlDaily?.has(row.tc.id) ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
              </Button>
            )}
          </div>
        </div>
        <div className="mt-2 grid md:grid-cols-2 gap-x-6 gap-y-1 text-xs">
          <div>Scheduled: <b>{row.noShift ? 'Not scheduled' : api.schedSpan(row)}</b>{row.scheduledForName && <span className="ml-1 text-amber-700 dark:text-amber-400">(shift scheduled to {row.scheduledForName})</span>}</div>
          <div>
            Submitted: <b>{api.submittedSpan(row)}</b>
            {a.hoursShort && <span className="ml-2 font-semibold text-red-700 dark:text-red-400">— only {fmtDuration(a.submittedSpanMin)} of {fmtDuration(a.schedSpanMin)} scheduled</span>}
            {a.timesChanged && !a.hoursShort && <span className="ml-2 text-amber-700 dark:text-amber-400">(changed vs scheduled)</span>}
          </div>
          {/* Assigned vs submitted breaks, side by side — only the breaks that
              changed or are implausible, so the reviewer sees the difference
              without opening anything. Red = implausible, amber = changed. */}
          {a.breakRows?.some(br => br.changed || br.implausible) && (
            <div className="md:col-span-2 mt-0.5">
              <div className="text-[11px] font-semibold text-muted-foreground">Breaks — assigned → submitted</div>
              <div className="mt-0.5 space-y-0.5">
                {a.breakRows.filter(br => br.changed || br.implausible).map(br => (
                  <div key={br.n} className={`flex flex-wrap items-center gap-x-2 ${br.implausible ? 'text-red-700 dark:text-red-400' : 'text-amber-800 dark:text-amber-300'}`}>
                    <span className="font-medium">Break {br.n}:</span>
                    <span className="text-muted-foreground">{br.assigned || '—'}</span>
                    <span aria-hidden="true">→</span>
                    <span className="font-semibold">{br.submitted || '—'}</span>
                    {br.implausible
                      ? <span className="inline-flex items-center gap-0.5 font-semibold"><AlertTriangle className="w-3 h-3" />{br.reason}</span>
                      : <span>(changed)</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
          {a.sleep && <div className="md:col-span-2 flex items-start gap-1 text-purple-700 dark:text-purple-300"><Moon className="w-3.5 h-3.5 mt-0.5 shrink-0" /><span>Sleep disclosure not OK{tc.sleep_disclosure_reason ? ` — ${tc.sleep_disclosure_reason}` : ''}{tc.sleep_reported_to ? ` (reported to ${tc.sleep_reported_to})` : ''}</span></div>}
          {a.selfReport && <div className="md:col-span-2 flex items-start gap-1"><ShieldAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" /><span className="text-muted-foreground">Internal note — caregiver self-reported: {tc.self_report_type}{tc.expected_arrival ? ` · expected ${api.fmtTime(tc.expected_arrival)}` : ''}{tc.self_report_reason ? ` · ${tc.self_report_reason}` : ''}</span></div>}
          {a.adminManual && <div className="md:col-span-2">Entered by office: <b>{tc.entered_by_llc_name || '—'}</b>{tc.admin_entry_reason ? ` — ${tc.admin_entry_reason}` : ''}</div>}
          {a.noShift && <div className="md:col-span-2 flex items-start gap-1 text-amber-800 dark:text-amber-300"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" /><span>No scheduled shift behind this timecard — nothing on the schedule matches this caregiver, home and date.</span></div>}
          {a.dispute && <div className="md:col-span-2 text-red-700 dark:text-red-300">Dispute: {tc.dispute_note}</div>}
          {tc.caregiver_note && <div className="md:col-span-2 flex items-start gap-1 text-amber-800 dark:text-amber-300"><FileText className="w-3.5 h-3.5 mt-0.5 shrink-0" /><span>Caregiver note: {tc.caregiver_note}</span></div>}
          {row.signatureName && <div className="md:col-span-2 flex items-center gap-1 text-muted-foreground"><PenLine className="w-3 h-3" />Signed by {row.signatureName}{row.signedAt ? ` · ${api.fmtDateTime(row.signedAt)} PT` : ''}</div>}
        </div>
      </CardContent>
    </Card>
  );
}

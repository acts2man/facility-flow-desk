// ============================================================================
// Shared timesheet presentation — the SINGLE source of truth for the status
// badge, the attention-flag vocabulary, and the read-only timesheet preview
// drawer. Both the Timesheets review page and the Timecard Approval queue import
// from here so a caregiver's submitted timecard reads IDENTICALLY on either
// screen (same fields, same colours, same drawer) — there is no forked copy.
//
// Everything here is pure presentation over a loadPeriod-shaped row (see
// lib/timesheetsData.js: caregiverName, homeName, llcName, workDate, tc,
// statusKey/statusLabel, attention, signatureName, signedAt, source, link).
// No writes live here — Approve / Reject / Download are handled by the caller's
// existing handlers and passed in as props.
// ============================================================================
import React from 'react';
import {
  CheckCircle2, XCircle, Moon, PenLine, Fingerprint,
  FileWarning, FileText, Loader2, Ban, Clock,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
} from '@/components/ui/sheet';
import * as api from '@/lib/timesheetsData';
import { boardChipLabel } from '@/lib/timecardBoardGuard';

// `statusKey` is a timecard status for a submitted row and a DUE STATE for a row
// with no timecard (see rowState in timesheetsData). Only past_due is coloured as
// a problem: a shift still running, or one that has not started, is a normal
// state and must not read as a failure — colouring 393 future shifts red is what
// turned this screen into a chase list nobody could work.
export function StatusBadge({ statusKey, label, title = '' }) {
  const cls = {
    not_submitted: 'bg-muted text-muted-foreground',
    past_due: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
    in_progress: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300',
    not_due: 'bg-muted text-muted-foreground',
    submitted: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
    approved: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
    rejected: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
    admin_manual: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  }[statusKey] || 'bg-muted text-muted-foreground';
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${cls}`} title={title || undefined}>
      {statusKey === 'approved' && <CheckCircle2 className="w-3 h-3" aria-hidden="true" />}
      {statusKey === 'in_progress' && <Clock className="w-3 h-3" aria-hidden="true" />}
      {label}
    </span>
  );
}

// The shift was CANCELLED (schedule_assignment.status) — a fact about the shift,
// not about the timecard, so it renders alongside the status badge rather than
// replacing it. It is never inferred: a row shows this only when the recorded
// status says so.
//
// A cancelled shift is not outstanding work and is not counted or chased, but it
// is deliberately still VISIBLE. If a caregiver did submit against a shift that
// was later cancelled, that timecard is real and still has to pay — hiding the
// row outright would lose it.
//
// `note` is schedule_assignment.note, which records who closed the shift and
// why. That note is the whole answer to "why is this off my list", so it renders
// on the row instead of living somewhere the office has to go dig for it.
export function CancelledBadge({ note }) {
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200">
        <Ban className="w-3 h-3" aria-hidden="true" />
        Cancelled
      </span>
      {note && <span className="text-[10px] text-muted-foreground max-w-[240px]">{note}</span>}
    </span>
  );
}

// Tailwind classes per chip tone.
export const CHIP_TONE = {
  red: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  purple: 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300',
  slate: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
};

// The single source of truth for attention flags, most-severe first. `get` reads
// the boolean off a row's attention object; `tone` drives the chip colour; sev 2
// (red) sorts above sev 1 (amber) in Needs attention. Time-mismatch flags
// (implausible / hours short / break changed / times changed) sit alongside the
// existing note-based flags; each renders as its own chip and its own filter with
// an independent count.
export const ATTENTION_FLAGS = [
  // The board disagrees about who was at this home on this day, so this card
  // cannot be approved until that is resolved (see lib/timecardBoardGuard.js).
  // First in the list because it is the only flag that BLOCKS rather than warns.
  // The label stays the same for both kinds of mismatch so the filter and its
  // count are stable; which kind it is, and what to do, is on the row itself.
  { key: 'board_mismatch', label: 'Not on the board', tone: 'red', sev: 2, get: (a) => a.boardMismatch },
  { key: 'break_implausible', label: 'Break implausible', tone: 'red', sev: 2, get: (a) => a.breakImplausible },
  { key: 'hours_short', label: 'Hours short', tone: 'red', sev: 2, get: (a) => a.hoursShort },
  { key: 'dispute', label: 'Dispute', tone: 'red', sev: 2, get: (a) => a.dispute },
  { key: 'break_changed', label: 'Break changed', tone: 'amber', sev: 1, get: (a) => a.breakChanged },
  { key: 'times_changed', label: 'Times changed', tone: 'amber', sev: 1, get: (a) => a.timesChanged },
  { key: 'sleep', label: 'Sleep disclosure', tone: 'purple', sev: 1, get: (a) => a.sleep },
  { key: 'self_report', label: 'Self-report', tone: 'slate', sev: 1, get: (a) => !!a.selfReport },
  { key: 'note', label: 'Note', tone: 'amber', sev: 1, get: (a) => a.note },
  { key: 'admin_manual', label: 'Office entry', tone: 'amber', sev: 1, get: (a) => a.adminManual },
  { key: 'no_shift', label: 'No scheduled shift', tone: 'amber', sev: 1, get: (a) => a.noShift },
];

// The Source column, in one place. Says who produced the card — and, when the
// card carries no schedule_assignment_id and was paired to the shift by
// (staff, home, date) alone, says that too. "Unlinked" is the visible symptom of
// an orphan: the row still reads submitted, but a Team Lead can see the link is
// missing instead of the shift silently reading "Not submitted".
export function sourceLabel(row) {
  const src = row?.source ?? row?.tc?.entry_source ?? null;
  if (!src) return '—';
  return src === 'admin_manual' ? 'Office' : src === 'caregiver_self' ? 'Caregiver' : '—';
}
export function isUnlinkedMatch(row) {
  return !!row?.tc && row?.tcMatch === 'work_date';
}
export function SourceCell({ row }) {
  const label = sourceLabel(row);
  if (label === '—') return <span>—</span>;
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      {isUnlinkedMatch(row) && (
        <span
          title="Matched to this shift by caregiver, home and date — the timecard carries no link to the scheduled shift."
          className={`inline-block px-1 py-0.5 rounded text-[10px] font-semibold ${CHIP_TONE.slate}`}
        >
          unlinked
        </span>
      )}
    </span>
  );
}

// The flags present on one row's attention object, most-severe first.
export function attentionFlagsFor(a) {
  return a ? ATTENTION_FLAGS.filter((f) => f.get(a)) : [];
}
// 2 when any red flag is present, 1 for amber-only, 0 when nothing needs attention.
export function attentionSeverity(a) {
  return attentionFlagsFor(a).reduce((m, f) => Math.max(m, f.sev), 0);
}

// Colour tone for a caregiver name so a reviewer can scan for trouble. Never the
// sole signal — the Status column text always carries the meaning; this is a
// scannability aid (WCAG-safe). Red flags (implausible / hours short) win, then
// amber attention, then the status-based tone.
export function nameToneClass(r) {
  if (!r.tc) return 'text-foreground';
  if (attentionSeverity(r.attention) >= 2) return 'text-red-700 dark:text-red-400';
  if (r.attention) return 'text-amber-700 dark:text-amber-400';
  if (r.statusKey === 'approved') return 'text-green-700 dark:text-green-400';
  if (r.statusKey === 'submitted') return 'text-green-700 dark:text-green-400';
  if (r.statusKey === 'rejected') return 'text-red-700 dark:text-red-400';
  return 'text-foreground';
}

// Compact chips summarising why a row needs attention. Never labels the official
// row as "late" — self-reports are surfaced as an internal note only.
export function AttentionChips({ attention }) {
  const flags = attentionFlagsFor(attention);
  if (!flags.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <span key={f.key} className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${CHIP_TONE[f.tone]}`}>{f.label}</span>
      ))}
    </div>
  );
}

// ── The approval block, said out loud ───────────────────────────────────────
// On 2026-08-31 a lead approved Shanice Downer's timecard for a shift at
// #29 Legacy Lane Senior Living II that had been swapped back to Deaja Colline
// Malcolm that morning; Shanice submitted with the stale link she had been
// emailed the day before. The approval screen showed a name, a date and hours,
// and nothing else — there was nothing to notice.
//
// The refusal itself lives in Postgres, where it cannot be bypassed
// (supabase/migrations/20260905140000_timecard_approval_requires_board.sql).
// This is the same sentence, on the row, BEFORE the button is pressed — so the
// block is a considered answer rather than a mystery toast after the fact.
//
// `compact` renders it as one line inside a table row; the drawer and the
// attention cards get the full panel.
export function BoardBlockNotice({ boardCheck, compact = false }) {
  if (!boardCheck?.blocked || !boardCheck.message) return null;
  const heading = boardChipLabel(boardCheck.kind) || 'Not on the board';
  if (compact) {
    return (
      <span className="block text-xs text-red-700 dark:text-red-400 mt-0.5" title={boardCheck.message}>
        {heading} — cannot be approved.
      </span>
    );
  }
  return (
    <div className="rounded-md border border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/40 p-3">
      <div className="flex items-start gap-2">
        <FileWarning className="w-4 h-4 mt-0.5 shrink-0 text-red-700 dark:text-red-400" aria-hidden="true" />
        <div>
          <div className="text-xs font-semibold text-red-800 dark:text-red-300">{heading}</div>
          <p className="text-xs text-red-800 dark:text-red-300 mt-1 leading-relaxed">{boardCheck.message}</p>
        </div>
      </div>
    </div>
  );
}

// "1h 30m" / "45m" from a minute count — the wall-clock span helpers a reviewer reads.
export function fmtDuration(min) {
  if (min == null) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

// ── Read-only timesheet preview drawer ──────────────────────────────────────
// Opened by clicking a caregiver's name (or the View / preview action). Shows the
// full submitted timesheet — the SAME fields as the signed daily PDF, never a
// divergent representation — without needing a download. Approve / Reject and
// Download PDF here reuse the caller's existing handlers; this drawer adds NO new
// write logic. For a not-yet-submitted shift it shows the scheduled shift and
// says so plainly.
function DrawerRow({ label, children }) {
  return (
    <div className="grid grid-cols-[132px_1fr] gap-3 py-2 border-b border-border/50 last:border-0">
      <div className="text-xs font-medium text-muted-foreground pt-0.5">{label}</div>
      <div className="text-sm break-words">{children}</div>
    </div>
  );
}

export function TimesheetDrawer({ row, onClose, onApprove, onReject, onDownloadDaily, dlDaily }) {
  const r = row;
  const tc = r?.tc || null;
  // The one label the badge, the body copy and the Status row all read, so the
  // drawer can never contradict the grid row that opened it.
  const state = r ? api.rowState(r) : { key: null, label: '' };
  // The board does not put this caregiver at this home on this date, so the
  // database will refuse the approval — see BoardBlockNotice.
  const boardBlocked = !!r?.boardCheck?.blocked;
  const tcId = r && tc && (r.statusKey === 'submitted' || r.statusKey === 'admin_manual') ? tc.id : null;
  const dlBusy = tc ? dlDaily?.has(tc.id) : false;

  const breaks = [];
  if (tc) {
    [['break1_out', 'break1_in'], ['break2_out', 'break2_in'], ['break3_out', 'break3_in']].forEach(([o, i], idx) => {
      if (tc[o] || tc[i]) breaks.push({ n: idx + 1, out: tc[o], in: tc[i], std: api.STANDARD_BREAKS[idx] });
    });
  }
  const sourceText = tc ? (tc.entry_source === 'admin_manual' ? 'Entered by office' : (tc.entry_source === 'caregiver_self' ? 'Caregiver' : '—')) : null;

  return (
    <Sheet open={!!r} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto">
        {r && (
          <>
            <SheetHeader className="pr-8">
              <SheetTitle className="flex items-center gap-2 flex-wrap">
                <span>{r.caregiverName}</span>
                {/* Same rule as the grid: on a cancelled shift with no card the
                    Cancelled badge replaces "Not submitted", which would be a
                    claim about work nobody owes. */}
                {r.cancelled && !tc
                  ? <CancelledBadge />
                  : <>
                    {/* rowState, not r.statusLabel: on a shift with no timecard
                        the honest label is whether it has HAPPENED, not
                        "Not submitted". */}
                    <StatusBadge statusKey={state.key} label={state.label} title={api.dueStateDetail(r)} />
                    {r.cancelled && <CancelledBadge />}
                  </>}
              </SheetTitle>
              <SheetDescription>
                {r.homeName}{r.llcName ? ` · ${r.llcName}` : ''} · {api.fmtDate(r.workDate)}
              </SheetDescription>
            </SheetHeader>

            {r.attention && <div className="mt-3"><AttentionChips attention={r.attention} /></div>}

            <div className="mt-4">
              {!tc ? (
                <div className="space-y-3">
                  {/* "Nothing has been submitted YET" is a statement that
                      something is still coming. On a cancelled shift that is
                      false and it is what sent the office chasing days nobody
                      owed — so a cancelled shift says what actually happened,
                      and quotes the note recording who closed it and why. */}
                  {r.cancelled ? (
                    <div className="rounded-md border border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground flex items-start gap-2">
                      <Ban className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>
                        This shift was cancelled, so no timesheet is owed for it and no link will be sent.
                        {r.cancelledNote ? <span className="block mt-1 text-foreground">{r.cancelledNote}</span> : null}
                      </span>
                    </div>
                  ) : state.key === api.DUE_NOT_YET ? (
                    /* Not a failure and not a chase — this shift has not happened.
                       Saying "nothing has been submitted yet" here is what made
                       the office ring caregivers about days still a week away. */
                    <div className="rounded-md border border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground flex items-start gap-2">
                      <Clock className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>
                        This shift has not started yet, so no timesheet is owed.
                        {r.scheduledStart ? <span className="block mt-1 text-foreground">Starts {api.fmtDayTime(r.scheduledStart)}.</span> : null}
                        <span className="block mt-1">Her link is issued automatically about 15 hours before it begins.</span>
                      </span>
                    </div>
                  ) : state.key === api.DUE_IN_PROGRESS ? (
                    /* She cannot sign until the shift ends — a live-in that began
                       at 7:00 this morning does not end until 6:59 tomorrow. */
                    <div className="rounded-md border border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground flex items-start gap-2">
                      <Clock className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>
                        This shift is still in progress, so no timesheet is owed yet — she cannot sign until it ends.
                        {r.scheduledEnd ? <span className="block mt-1 text-foreground">Ends {api.fmtDayTime(r.scheduledEnd)}.</span> : null}
                      </span>
                    </div>
                  ) : (
                    <div className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-4 text-sm text-muted-foreground flex items-start gap-2">
                      <FileWarning className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>This shift ended {r.scheduledEnd ? `${api.fmtDayTime(r.scheduledEnd)} ` : ''}and no timesheet has been submitted for it. The scheduled shift is shown below.</span>
                    </div>
                  )}
                  <div className="rounded-md border border-border">
                    <div className="px-3">
                      <DrawerRow label="Caregiver">{r.caregiverName}</DrawerRow>
                      <DrawerRow label="Home">{r.homeName}</DrawerRow>
                      <DrawerRow label="LLC">{r.llcName || '—'}</DrawerRow>
                      <DrawerRow label="Work date">{api.fmtDate(r.workDate)}</DrawerRow>
                      <DrawerRow label="Scheduled shift">{r.noShift ? <span className="text-amber-700 dark:text-amber-400">Not scheduled</span> : api.schedSpan(r)}</DrawerRow>
                      <DrawerRow label="Link">
                        {r.link
                          ? <span>{r.link.sent_at ? `Sent ${api.fmtDateTime(r.link.sent_at)}` : 'Not sent'}{api.linkExpired(r.link) ? ' · ' : ''}{api.linkExpired(r.link) ? <span className="text-red-600 dark:text-red-400 font-semibold">expired</span> : ''}</span>
                          : <span className="text-muted-foreground">No link on file</span>}
                      </DrawerRow>
                      <DrawerRow label="Status">{state.label}</DrawerRow>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-border">
                  <div className="px-3">
                    <DrawerRow label="Caregiver">{r.caregiverName}</DrawerRow>
                    <DrawerRow label="Home">{r.homeName}</DrawerRow>
                    <DrawerRow label="LLC">{r.llcName || '—'}</DrawerRow>
                    <DrawerRow label="Work date">{api.fmtDate(r.workDate)}</DrawerRow>
                    <DrawerRow label="Scheduled">
                      {/* Timecard-first rows can have no schedule row behind them
                          at all, or one belonging to another caregiver. Both are
                          said plainly — a span alone would read as a planned shift. */}
                      {r.noShift ? <span className="text-amber-700 dark:text-amber-400">Not scheduled</span> : api.schedSpan(r)}
                      {r.scheduledForName && (
                        <span className="block text-[11px] text-amber-700 dark:text-amber-400">Shift scheduled to {r.scheduledForName}</span>
                      )}
                    </DrawerRow>
                    <DrawerRow label="Actual clock in/out">
                      {api.submittedSpan(r)}
                      {r.attention?.edited && <span className="ml-2 text-[11px] text-amber-700 dark:text-amber-400">(edited vs scheduled)</span>}
                    </DrawerRow>
                    <DrawerRow label="Breaks">
                      {breaks.length === 0 ? (
                        <span className="text-muted-foreground">No breaks recorded</span>
                      ) : (
                        <div className="space-y-1">
                          {breaks.map(b => (
                            <div key={b.n} className="text-xs">
                              <span className="font-medium">Break {b.n}:</span> {api.fmtTime(b.out) || '—'} – {api.fmtTime(b.in) || '—'}
                              {b.std && <span className="text-muted-foreground"> · scheduled {b.std[0]}–{b.std[1]}</span>}
                            </div>
                          ))}
                        </div>
                      )}
                    </DrawerRow>
                    <DrawerRow label="Signature">
                      {r.signatureName
                        ? <span className="inline-flex items-center gap-1"><PenLine className="w-3.5 h-3.5 text-muted-foreground" />{r.signatureName}</span>
                        : <span className="text-muted-foreground">Not signed by caregiver</span>}
                    </DrawerRow>
                    <DrawerRow label="Signed at">{r.signedAt ? `${api.fmtDateTime(r.signedAt)} PT` : '—'}</DrawerRow>
                    <DrawerRow label="Certification">
                      {r.signatureName ? (() => {
                        // NEVER substitute another version's text — an unmirrored
                        // version renders an explicit notice, not a wrong attestation.
                        const pts = api.certificationPoints(tc.certification_version);
                        if (!pts) {
                          return (
                            <span className="text-amber-700 dark:text-amber-300">
                              Certification text unavailable for version {tc.certification_version || '(none)'} — showing no attestation rather than a possibly-incorrect one.
                            </span>
                          );
                        }
                        return (
                          <div className="space-y-1.5">
                            <div className="text-xs text-muted-foreground">
                              Signed electronically by <span className="font-medium text-foreground">{r.signatureName}</span>
                              {tc.certification_version ? ` · version ${tc.certification_version}` : ''}. By signing, the caregiver certified:
                            </div>
                            <ul className="list-disc pl-4 space-y-0.5 text-xs">
                              {pts.map((pt, i) => (
                                <li key={i}>{pt}</li>
                              ))}
                            </ul>
                          </div>
                        );
                      })() : (
                        <span className="text-muted-foreground">{tc.certification_version ? `Version ${tc.certification_version} (not signed by caregiver)` : '—'}</span>
                      )}
                    </DrawerRow>
                    <DrawerRow label="Sleep disclosure">
                      {tc.sleep_disclosure_ok === false
                        ? <span className="text-purple-700 dark:text-purple-300 inline-flex items-start gap-1"><Moon className="w-3.5 h-3.5 mt-0.5 shrink-0" /><span>Not OK{tc.sleep_disclosure_reason ? ` — ${tc.sleep_disclosure_reason}` : ''}{tc.sleep_reported_to ? ` (reported to ${tc.sleep_reported_to})` : ''}</span></span>
                        : tc.sleep_disclosure_reason
                          ? <span className="text-purple-700 dark:text-purple-300 inline-flex items-start gap-1"><Moon className="w-3.5 h-3.5 mt-0.5 shrink-0" /><span>{tc.sleep_disclosure_reason}{tc.sleep_reported_to ? ` (reported to ${tc.sleep_reported_to})` : ''}</span></span>
                          : tc.sleep_disclosure_ok === true
                            ? <span className="text-muted-foreground">Confirmed OK</span>
                            : <span className="text-muted-foreground">—</span>}
                    </DrawerRow>
                    <DrawerRow label="Caregiver note">{tc.caregiver_note ? tc.caregiver_note : <span className="text-muted-foreground">—</span>}</DrawerRow>
                    {tc.self_report_type || tc.self_report_reason ? (
                      <DrawerRow label="Self-report">
                        <span className="text-muted-foreground">Internal note{tc.self_report_type ? ` — ${tc.self_report_type}` : ''}{tc.expected_arrival ? ` · expected ${api.fmtTime(tc.expected_arrival)}` : ''}{tc.self_report_reason ? ` · ${tc.self_report_reason}` : ''}</span>
                      </DrawerRow>
                    ) : null}
                    {tc.dispute_note && <DrawerRow label="Dispute"><span className="text-red-700 dark:text-red-300">{tc.dispute_note}</span></DrawerRow>}
                    {tc.entry_source === 'admin_manual' && (
                      <DrawerRow label="Office entry">{tc.entered_by_llc_name || '—'}{tc.admin_entry_reason ? ` — ${tc.admin_entry_reason}` : ''}</DrawerRow>
                    )}
                    {tc.double_shift && (
                      <DrawerRow label="Double shift">Paid 2× daily rate{tc.double_shift_reason ? ` — ${tc.double_shift_reason}` : ''}</DrawerRow>
                    )}
                    <DrawerRow label="Submit IP">
                      {tc.submit_ip
                        ? <span className="inline-flex items-center gap-1 font-mono text-xs"><Fingerprint className="w-3.5 h-3.5 text-muted-foreground" />{tc.submit_ip}</span>
                        : <span className="text-muted-foreground">—</span>}
                    </DrawerRow>
                    <DrawerRow label="Source">
                      {sourceText}
                      {isUnlinkedMatch(r) && (
                        <span className="block text-xs text-muted-foreground mt-0.5">
                          Not linked to the scheduled shift — matched by caregiver, home and date.
                        </span>
                      )}
                      {r.attention?.noShift && (
                        <span className="block text-xs text-amber-700 dark:text-amber-400 mt-0.5">
                          No scheduled shift behind this timecard.
                        </span>
                      )}
                    </DrawerRow>
                    <DrawerRow label="Status"><StatusBadge statusKey={r.statusKey} label={r.statusLabel} /></DrawerRow>
                  </div>
                </div>
              )}
              {/* The approval block, in full, above the buttons it disables. */}
              {r?.boardCheck?.blocked && (
                <div className="mt-4"><BoardBlockNotice boardCheck={r.boardCheck} /></div>
              )}
            </div>

            <SheetFooter className="mt-5 gap-2">
              {tc && onDownloadDaily && (
                <Button variant="outline" onClick={() => onDownloadDaily(r)} disabled={dlBusy}>
                  {dlBusy ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <FileText className="w-4 h-4 mr-1" />}
                  Download PDF
                </Button>
              )}
              {tcId && (
                <>
                  <Button variant="outline" className="text-red-700 dark:text-red-400" onClick={() => onReject(tcId)}>
                    <XCircle className="w-4 h-4 mr-1" />Reject
                  </Button>
                  {/* Reject stays available on a blocked card — rejecting it is one
                      of the two resolutions the message names. Only Approve is
                      withheld, and the reason is on screen directly above. */}
                  <Button onClick={() => onApprove(tcId)} disabled={boardBlocked} title={boardBlocked ? r.boardCheck.message : undefined}>
                    <CheckCircle2 className="w-4 h-4 mr-1" />Approve
                  </Button>
                </>
              )}
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

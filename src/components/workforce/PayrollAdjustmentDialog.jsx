// ============================================================================
// Add a payroll adjustment for one caregiver.
//
// Reachable from the Adjustment row action on Timecard Approval and Timesheets.
// Writes ONE staff_payroll_adjustment row, which generate_disbursement_batch
// then folds into that worker's NET payout at the chosen LLC. Gross is never
// touched — see the migration header for why that distinction is load-bearing.
//
// FOUR MODES, TWO CODE PATHS
//   Deduction / Reimbursement / Bonus (dollars)  → adj.createAdjustment(), the
//     unchanged dollar path: the user types an amount and this client inserts.
//   Extra Days Payout                            → adj.createExtraDaysPayout(),
//     which calls the create_extra_days_payout RPC. The user types DAYS; the
//     SERVER resolves the rate and multiplies.
//
// The split exists because of who uses this dialog. Team Leads and Home
// Directors hold canCreatePayrollAdjustment but NOT canViewPayRates. They are
// the ones who tell a caregiver carrying a heavy load to take the weekend and
// get paid anyway — so they must be able to authorise it, in days, without any
// dollar figure appearing at any point. This component therefore never computes
// an amount from days, and never asks for one back.
//
// DIRECTION IS STATED, NOT INFERRED
// Every mode carries the words for which way the money moves, and a live preview
// names the resulting figure before save ("... will receive $50.00 more on this
// check"). This is not decoration: a gas reimbursement was once filed as a
// DEDUCTION of -$50, which would have taken the fuel money off the check instead
// of adding it — a $100 swing against the caregiver, caught in the database
// before payout. The words come from adj.ADJUSTMENT_MODES so the buttons, the
// preview and the tests cannot drift apart.
//
// Gas / Transportation is a REASON under Reimbursement, not a fifth type — see
// the payrollAdjustments.js header for why a new adjustment_type would have been
// the dangerous way to do it.
//
// Deliberate omissions:
//   • No taxable_1099 control. It is derived from the type in the database
//     (addition -> true, deduction/reimbursement -> false) and no UI may set it.
//   • No double-shift option. Double shift is timecard.pay_days, a RATE
//     MULTIPLIER on one work date, not a flat amount — it lives on the timecard
//     row action and does not belong in this menu.
// ============================================================================

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/AuthContext';
import { useToast } from '@/components/ui/use-toast';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  AlertTriangle, ArrowDownCircle, ArrowUpCircle, CalendarPlus, CheckCircle2, Loader2,
  Minus, Plus, Receipt, Wallet,
} from 'lucide-react';
import * as adj from '@/lib/payrollAdjustments';
import { fmtDate } from '@/lib/timesheetsData';

const money = (v) =>
  `$${Math.abs(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const signedMoney = (v) => `${Number(v) < 0 ? '−' : '+'}${money(v)}`;

// An amount the CURRENT viewer is allowed to see. A stripped row simply has no
// `amount` key (payRateVisibility.js removes it at fetch level), so "is it a
// finite number" is the whole test — there is nothing to decide about roles here.
const hasVisibleAmount = (a) =>
  a?.amount !== null && a?.amount !== undefined && Number.isFinite(Number(a.amount));

/**
 * What figure to print for one outstanding adjustment.
 *
 * A day-entered row shows its DAY COUNT. When the viewer also holds
 * canViewPayRates the dollars follow it; when they do not, the amount was never
 * sent to this browser and the day count stands alone. Dividing "2 days" by
 * nothing yields nothing, which is the point.
 */
function adjustmentFigure(a) {
  const dayText = adj.isDaysBased(a) ? adj.daysLabel(a.days_count) : null;
  const amountVisible = hasVisibleAmount(a);
  if (dayText && amountVisible) return `${dayText} · ${signedMoney(a.amount)}`;
  if (dayText) return dayText;
  if (amountVisible) return signedMoney(a.amount);
  return '—';
}

// The four choices, in order, with an icon each. Everything that carries meaning
// — the type written, the direction of the money, the wording — lives in
// adj.ADJUSTMENT_MODES; only the icon is a view concern.
const MODE_ICONS = {
  deduction: Minus,
  reimbursement: Receipt,
  bonus: Plus,
  extra_days: CalendarPlus,
};

const MODES = adj.ADJUSTMENT_MODES;
const modeMeta = adj.modeByKey;

/**
 * @param {object}   row       a Timesheets/TimecardApproval row (staffId, caregiverName, llcId)
 * @param {function} onClose
 * @param {function} onSaved
 */
export default function PayrollAdjustmentDialog({ row, onClose, onSaved }) {
  const { actualUser, isReadOnly } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const staffId = row?.staffId || null;

  const [mode, setMode] = useState('deduction');
  const [amount, setAmount] = useState('');
  const [days, setDays] = useState('');
  const [llcId, setLlcId] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [periodKey, setPeriodKey] = useState('current');
  const [saving, setSaving] = useState(false);
  // The RPC answers in its own words. Both halves are rendered on the form
  // rather than thrown or toasted — a refusal has to be readable next to the
  // field that caused it, and the success message names the period the payout
  // lands on, which the user needs to relay to the caregiver.
  const [payoutError, setPayoutError] = useState('');
  const [payoutResult, setPayoutResult] = useState(null);

  const isDays = mode === 'extra_days';
  const type = modeMeta(mode).type;

  const periodsQ = useQuery({
    queryKey: ['adjustment-periods'],
    queryFn: adj.getAdjustmentPeriods,
  });
  const current = periodsQ.data?.current || null;
  const next = periodsQ.data?.next || null;
  const period = periodKey === 'next' && next ? next : current;

  // Only LLCs this caregiver actually works in the current or next period. An
  // adjustment pinned anywhere else can never be taken by a batch.
  const llcQ = useQuery({
    queryKey: ['adjustment-llcs', staffId, current?.id, next?.id],
    queryFn: () => adj.getWorkedLlcOptions(staffId, { current, next }),
    enabled: !!staffId && !!current,
  });
  const llcOptions = llcQ.data || [];

  const outstandingQ = useQuery({
    queryKey: ['adjustment-outstanding', staffId],
    queryFn: () => adj.getOutstandingAdjustments(staffId),
    enabled: !!staffId,
  });
  const outstanding = outstandingQ.data || [];

  // Default the LLC to the one they work most, and to the row's own LLC when
  // that is among the options (the adjustment usually relates to the shift the
  // user was just looking at).
  React.useEffect(() => {
    if (llcId || !llcOptions.length) return;
    const fromRow = llcOptions.find(o => o.llcId === row?.llcId);
    setLlcId(fromRow ? fromRow.llcId : llcOptions[0].llcId);
  }, [llcOptions, llcId, row?.llcId]);

  // Picking a reason that clearly implies a direction flips the type for you —
  // unchanged for the two modes it always applied to. It does NOT fire once the
  // user has deliberately chosen Reimbursement or Extra Days: reimbursing a TB
  // test fee must not silently become a deduction for it.
  //
  // Gas / Transportation is the reason this mapping had to widen: it implies
  // 'reimbursement', which the old two-way mapping (deduction | bonus) had no way
  // to express, so it would have landed on Bonus — the right direction, but
  // taxable income on the 1099 for what is a repaid expense.
  const onReasonChange = (v) => {
    setReason(v);
    if (mode === 'reimbursement' || mode === 'extra_days') return;
    const implied = adj.modeForReason(v);
    if (implied) setMode(implied);
  };

  const onModeChange = (key) => {
    setMode(key);
    setPayoutError('');
  };

  const noteText = note.trim();
  const isGas = !isDays && reason === adj.GAS_REASON;
  // "Other" has no meaning without a description; Gas / Transportation has no
  // paper trail without the trip and the approver. Same gate, different reason.
  const reasonNeedsText = !isDays && adj.reasonRequiresNote(reason) && !noteText;
  // Blocks the save from the moment the mode is chosen; only SHOWN once they
  // have started filling the form, so switching to Extra Days does not greet
  // them with an error about a field they have not reached yet.
  const daysNeedsNote = isDays && !noteText;

  // The one combination that recreates the original defect: gas money filed as a
  // deduction takes the fuel off their check. Reachable only by choosing the
  // reason and THEN clicking Deduction, so it is refused loudly rather than
  // silently re-flipping the type under the user.
  const gasWrongDirection = reason === adj.GAS_REASON && type === 'deduction';

  const amountNum = Number(amount);
  const amountValid = Number.isFinite(amountNum) && amountNum > 0;

  const daysNum = Number(days);
  const daysValid =
    Number.isFinite(daysNum) && daysNum >= adj.EXTRA_DAYS_MIN && daysNum <= adj.EXTRA_DAYS_MAX;
  const daysOutOfRange = days !== '' && !daysValid;

  const noLlcAvailable = !llcQ.isLoading && llcOptions.length === 0;

  const canSubmit =
    !saving && !isReadOnly && !!staffId && !!period && !!llcId && (
      isDays
        ? daysValid && !daysNeedsNote
        : amountValid && !!reason && !reasonNeedsText && !gasWrongDirection
    );

  // Two totals, because a days row may have no amount in this browser at all.
  // Summing `Number(a.amount) || 0` over a stripped row would quietly report a
  // total that is short by the payout — so the hidden rows are counted in days
  // and shown as days.
  const totals = useMemo(() => {
    let dollars = 0;
    let dollarRows = 0;
    let hiddenDays = 0;
    for (const a of outstanding) {
      if (hasVisibleAmount(a)) { dollars += Number(a.amount); dollarRows += 1; }
      else if (adj.isDaysBased(a)) hiddenDays += Number(a.days_count) || 0;
    }
    return { dollars, dollarRows, hiddenDays };
  }, [outstanding]);

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setPayoutError('');
    try {
      if (isDays) {
        const result = await adj.createExtraDaysPayout({
          staffId,
          llcId,
          days: daysNum,
          note: noteText,
          period,
          createdBy: actualUser?.full_name || actualUser?.email || null,
        });
        if (!result?.ok) {
          setPayoutError(result?.error || 'Could not record the payout.');
          return;
        }
        // Refresh the outstanding list behind the success panel; the dialog
        // stays open so the landing-period message is actually read.
        qc.invalidateQueries({ queryKey: ['adjustment-outstanding'] });
        setPayoutResult(result);
        return;
      }

      await adj.createAdjustment({
        staffId,
        llcId,
        type,
        amount: amountNum,
        reason,
        note,
        period,
        approvedBy: actualUser?.full_name || actualUser?.email || null,
      });
      toast({
        title: `${modeMeta(mode).label.replace(' (dollars)', '')} added`,
        description:
          `${adj.previewLine({ name: row.caregiverName, mode, amount: amountNum })} ` +
          `Paid from ${llcOptions.find(o => o.llcId === llcId)?.llcName || llcId} on the next batch for that LLC — ` +
          `their gross (and 1099) is unchanged.`,
      });
      onSaved?.();
    } catch (e) {
      toast({ title: 'Could not add adjustment', description: String(e?.message || e), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const llcName = llcOptions.find(o => o.llcId === llcId)?.llcName || llcId;

  // The sentence that makes a wrong direction visible BEFORE it is committed,
  // rather than in the database afterwards. Null until there is a real figure to
  // talk about — "$0.00 more" would be worse than saying nothing.
  const preview = gasWrongDirection
    ? null
    : adj.previewLine({ name: row?.caregiverName, mode, amount, days });
  const previewIsDown = modeMeta(mode).direction === 'less';

  // ── Success state for the day path ────────────────────────────────────────
  // Deliberately replaces the form instead of toasting: result.message is the
  // only place the user learns which period this lands on, and — when the LLC
  // has already been paid for the period they chose — that it will NOT arrive
  // when the caregiver expects. That has to survive being read slowly.
  if (payoutResult?.ok) {
    const late = !!payoutResult.already_batched;
    return (
      <Dialog open onOpenChange={o => { if (!o) { onSaved?.(); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              Extra Days Payout recorded
            </DialogTitle>
            <DialogDescription>
              {payoutResult.staff || row?.caregiverName} · {adj.daysLabel(payoutResult.days)} at {llcName}
            </DialogDescription>
          </DialogHeader>

          <div
            className={
              late
                ? 'rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-4 py-3'
                : 'rounded-md border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-3'
            }
          >
            <div
              className={
                late
                  ? 'flex items-start gap-2 text-sm font-medium text-amber-900 dark:text-amber-200'
                  : 'flex items-start gap-2 text-sm font-medium text-emerald-900 dark:text-emerald-200'
              }
            >
              {late && <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />}
              <span>{payoutResult.message}</span>
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground">
            It is on their outstanding list until the batch for that LLC takes it. Nothing is lost if a period closes
            first — it rolls forward automatically.
          </p>

          <DialogFooter>
            <Button onClick={() => onSaved?.()}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={o => { if (!o && !saving) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wallet className="w-5 h-5" />Payroll adjustment — {row?.caregiverName}
          </DialogTitle>
          <DialogDescription>
            {period
              ? `Pay period ${fmtDate(period.period_start)} – ${fmtDate(period.period_end)}`
              : 'Loading pay period…'}
            {isDays
              ? ' · Adds to their NET payout, and to their 1099 as contractor income.'
              : ' · Changes their NET payout only. Gross earnings and their 1099 are unaffected.'}
          </DialogDescription>
        </DialogHeader>

        {/* Outstanding first — this is the duplicate guard. Somebody adding a
            Lyft deduction needs to see the one that is already sitting there. */}
        {outstanding.length > 0 && (
          <div className="rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2">
            <div className="flex items-center gap-1.5 text-sm font-medium text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4" />
              {outstanding.length} outstanding adjustment{outstanding.length === 1 ? '' : 's'} not yet paid out
              <span className="ml-auto tabular-nums">
                {totals.dollarRows > 0 && signedMoney(totals.dollars)}
                {totals.dollarRows > 0 && totals.hiddenDays > 0 && ' + '}
                {totals.hiddenDays > 0 && adj.daysLabel(totals.hiddenDays)}
              </span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {outstanding.map(a => (
                <li key={a.id} className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <span className="tabular-nums font-medium shrink-0">{adjustmentFigure(a)}</span>
                  <span className="shrink-0 opacity-70">{a.llc_id || 'no LLC'}</span>
                  <span className="break-words">{a.description}</span>
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-400">
              These carry forward to the next batch for their LLC. Check none of them is what you are about to add.
            </p>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <Label className="text-xs">Type</Label>
            {/* Every option states which way the money moves, not just the
                selected one — the choice is made by reading the four together,
                and "Reimbursement" on its own tells an office user nothing. */}
            <div className="grid grid-cols-2 gap-2 mt-1">
              {MODES.map(m => {
                const Icon = MODE_ICONS[m.key];
                const selected = mode === m.key;
                return (
                  <Button
                    key={m.key} type="button"
                    variant={selected ? 'default' : 'outline'}
                    className="h-auto py-2 px-2.5 justify-start items-start text-left whitespace-normal"
                    onClick={() => onModeChange(m.key)}
                  >
                    <Icon className="w-3.5 h-3.5 mr-1.5 mt-0.5 shrink-0" />
                    <span className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-xs font-medium leading-tight">{m.label}</span>
                      <span
                        className={`text-[10px] leading-tight ${
                          selected ? 'opacity-90' : 'text-muted-foreground'
                        }`}
                      >
                        {m.directionText}
                      </span>
                    </span>
                  </Button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{modeMeta(mode).help}</p>
          </div>

          {isDays ? (
            <div>
              <Label className="text-xs">Days</Label>
              <Input
                type="number" min={adj.EXTRA_DAYS_MIN} max={adj.EXTRA_DAYS_MAX} step={adj.EXTRA_DAYS_STEP}
                inputMode="decimal" className="mt-1"
                value={days} onChange={e => { setDays(e.target.value); setPayoutError(''); }}
                placeholder="e.g. 2"
                aria-label="Days to pay"
              />
              <p className="mt-1 text-[11px] text-muted-foreground">
                Half days are allowed ({adj.EXTRA_DAYS_MIN}–{adj.EXTRA_DAYS_MAX}). The system applies their daily rate
                for this LLC and works out the payout — you do not enter a dollar figure.
              </p>
              {daysOutOfRange && (
                <p className="mt-1 text-[11px] text-red-700 dark:text-red-400">
                  Enter between {adj.EXTRA_DAYS_MIN} and {adj.EXTRA_DAYS_MAX} days.
                </p>
              )}
            </div>
          ) : (
            <div>
              <Label className="text-xs">Amount</Label>
              <div className="relative mt-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                <Input
                  type="number" min="0" step="0.01" inputMode="decimal" className="pl-6"
                  value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00"
                  aria-label="Adjustment amount"
                />
              </div>
              {/* A HINT, not a menu. Gas is usually $50 or $65 and often
                  neither — the field stays free text, and these only prefill
                  it. Hard-coding the amount would be wrong more often than the
                  office would notice. */}
              {isGas && (
                <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] text-muted-foreground">Usually</span>
                  {adj.GAS_SUGGESTED_AMOUNTS.map(v => (
                    <Button
                      key={v} type="button" size="sm" variant="outline"
                      className="h-6 px-2 text-[11px] tabular-nums"
                      onClick={() => setAmount(String(v))}
                    >
                      ${v}
                    </Button>
                  ))}
                  <span className="text-[11px] text-muted-foreground">
                    — but type whatever the trip actually cost.
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Live direction preview — the countermeasure to a reimbursement
              filed as a deduction. Shown for all four modes; on the day path it
              names DAYS, never a dollar figure, because the seats that record
              those payouts may not see a rate. */}
          {preview && (
            <div
              className={
                previewIsDown
                  ? 'flex items-start gap-2 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2'
                  : 'flex items-start gap-2 rounded-md border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2'
              }
            >
              {previewIsDown
                ? <ArrowDownCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-700 dark:text-red-400" />
                : <ArrowUpCircle className="w-4 h-4 mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" />}
              <div className="min-w-0">
                <p
                  className={
                    previewIsDown
                      ? 'text-sm font-medium text-red-900 dark:text-red-200'
                      : 'text-sm font-medium text-emerald-900 dark:text-emerald-200'
                  }
                >
                  {preview}
                </p>
                {!isDays && amountValid && (
                  <p
                    className={
                      previewIsDown
                        ? 'text-[11px] text-red-800 dark:text-red-300'
                        : 'text-[11px] text-emerald-800 dark:text-emerald-300'
                    }
                  >
                    Stored as{' '}
                    <span className="tabular-nums font-medium">
                      {type === 'deduction' ? '−' : '+'}{money(amountNum)}
                    </span>
                    {' '}on their net payout at {llcName}.
                  </p>
                )}
              </div>
            </div>
          )}

          {gasWrongDirection && (
            <div className="rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-300">
              Gas / Transportation is money SSC owes them, so it cannot be a Deduction — that would take the fuel money
              off their check instead of paying it back. Choose Reimbursement, or pick a different reason.
            </div>
          )}

          <div>
            <Label className="text-xs">LLC (required)</Label>
            {noLlcAvailable ? (
              <div className="mt-1 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-300">
                This caregiver has no scheduled or worked days at any LLC in the current or next pay period, so there is
                no batch that could pay this out. Schedule them first, then add the adjustment.
              </div>
            ) : (
              <>
                <Select value={llcId} onValueChange={v => { setLlcId(v); setPayoutError(''); }} disabled={llcQ.isLoading}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder={llcQ.isLoading ? 'Loading…' : 'Choose an LLC'} />
                  </SelectTrigger>
                  <SelectContent>
                    {llcOptions.map(o => (
                      <SelectItem key={o.llcId} value={o.llcId}>
                        {o.llcName} · {o.days} day{o.days === 1 ? '' : 's'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Only LLCs they are scheduled at or worked in the current or next period. It comes off that LLC&apos;s
                  check, and it waits until they next work there.
                </p>
              </>
            )}
          </div>

          {/* No Reason list on the day path: the RPC composes the description
              from the day count plus the note, so a second free-text field
              would only compete with it. */}
          {!isDays && (
            <div>
              <Label className="text-xs">Reason</Label>
              <Select value={reason} onValueChange={onReasonChange}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Choose a reason" /></SelectTrigger>
                <SelectContent>
                  {adj.ADJUSTMENT_REASONS.map(r => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div>
            <Label className="text-xs">
              {isDays ? 'Note (required)'
                : isGas ? 'Trip and approver (required)'
                : reason === 'other' ? 'Describe the reason (required)'
                : 'Note (optional)'}
            </Label>
            <Textarea
              className="mt-1" rows={2} value={note}
              onChange={e => { setNote(e.target.value); setPayoutError(''); }}
              placeholder={
                isDays
                  ? 'Why — e.g. Weekend off, covered two homes last period.'
                  : isGas
                    ? 'Where they drove and who approved it — e.g. Took Mr. R to his cardiology appointment 8/14, approved by Mark.'
                    : reason === 'other' ? 'What is this adjustment for?' : 'e.g. ride on 7/12, check #2213'
              }
            />
            {isGas && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                Name the trip and the person who approved it. This note is the whole record of the expense — it is what
                makes the payment defensible months later.
              </p>
            )}
            {reasonNeedsText && (
              <p className="mt-1 text-[11px] text-red-700 dark:text-red-400">
                {isGas
                  ? 'Say what the trip was and who approved it.'
                  : '"Other" needs a description.'}
              </p>
            )}
            {daysNeedsNote && days !== '' && (
              <p className="mt-1 text-[11px] text-red-700 dark:text-red-400">
                A note is required — it is the only record of who authorised this and why.
              </p>
            )}
          </div>

          {next && (
            <div>
              <Label className="text-xs">Pay period</Label>
              <Select value={periodKey} onValueChange={v => { setPeriodKey(v); setPayoutError(''); }}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="current">
                    Current · {fmtDate(current.period_start)} – {fmtDate(current.period_end)}
                  </SelectItem>
                  <SelectItem value="next">
                    Next · {fmtDate(next.period_start)} – {fmtDate(next.period_end)}
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Choosing Next holds it back until that period. An adjustment is never lost by dating it early — if a
                period closes before it is taken, it rolls forward automatically.
              </p>
            </div>
          )}

          {/* The server's own refusal, verbatim and next to the form that caused
              it — "No pay rate on file for … at this LLC" is actionable; a
              thrown exception is not. */}
          {payoutError && (
            <div className="rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-300">
              {payoutError}
            </div>
          )}

          {isReadOnly && (
            <Badge variant="outline" className="text-amber-700 border-amber-300">
              Read-only while viewing as another user — cannot add adjustments.
            </Badge>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {saving
              ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Saving…</>
              : isDays ? 'Record payout' : 'Add adjustment'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

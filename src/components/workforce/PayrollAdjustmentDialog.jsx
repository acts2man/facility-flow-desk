// ============================================================================
// Add a payroll adjustment for one caregiver.
//
// Reachable from the Adjustment row action on Timecard Approval and Timesheets.
// Writes ONE staff_payroll_adjustment row, which generate_disbursement_batch
// then folds into that worker's NET payout at the chosen LLC. Gross is never
// touched — see the migration header for why that distinction is load-bearing.
//
// Deliberate omissions:
//   • No taxable_1099 control. It is derived from the type in the database
//     (addition -> true, deduction/reimbursement -> false) and no UI may set it.
//   • No double-shift option. Double shift is timecard.pay_days, a RATE
//     MULTIPLIER on one work date, not a flat amount — it lives on the timecard
//     row action and does not belong in this menu.
// ============================================================================

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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
import { AlertTriangle, Loader2, Minus, Plus, Wallet } from 'lucide-react';
import * as adj from '@/lib/payrollAdjustments';
import { fmtDate } from '@/lib/timesheetsData';

const money = (v) =>
  `$${Math.abs(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * @param {object}   row       a Timesheets/TimecardApproval row (staffId, caregiverName, llcId)
 * @param {function} onClose
 * @param {function} onSaved
 */
export default function PayrollAdjustmentDialog({ row, onClose, onSaved }) {
  const { actualUser, isReadOnly } = useAuth();
  const { toast } = useToast();

  const staffId = row?.staffId || null;

  const [type, setType] = useState('deduction');
  const [amount, setAmount] = useState('');
  const [llcId, setLlcId] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [periodKey, setPeriodKey] = useState('current');
  const [saving, setSaving] = useState(false);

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

  // Picking a reason that clearly implies a direction flips the type for you.
  const onReasonChange = (v) => {
    setReason(v);
    const meta = adj.ADJUSTMENT_REASONS.find(r => r.value === v);
    if (meta?.type) setType(meta.type);
  };

  const otherNeedsText = reason === 'other' && !note.trim();
  const amountNum = Number(amount);
  const amountValid = Number.isFinite(amountNum) && amountNum > 0;
  const noLlcAvailable = !llcQ.isLoading && llcOptions.length === 0;

  const canSubmit =
    !saving && !isReadOnly && !!staffId && !!period && !!llcId &&
    amountValid && !!reason && !otherNeedsText;

  const outstandingTotal = useMemo(
    () => outstanding.reduce((s, a) => s + (Number(a.amount) || 0), 0),
    [outstanding],
  );

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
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
        title: type === 'deduction' ? 'Deduction added' : 'Bonus added',
        description:
          `${row.caregiverName} · ${money(amountNum)} at ${llcOptions.find(o => o.llcId === llcId)?.llcName || llcId}. ` +
          `Applies to their net payout on the next batch for that LLC — their gross (and 1099) is unchanged.`,
      });
      onSaved?.();
    } catch (e) {
      toast({ title: 'Could not add adjustment', description: String(e?.message || e), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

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
            {' · Changes their NET payout only. Gross earnings and their 1099 are unaffected.'}
          </DialogDescription>
        </DialogHeader>

        {/* Outstanding first — this is the duplicate guard. Somebody adding a
            Lyft deduction needs to see the one that is already sitting there. */}
        {outstanding.length > 0 && (
          <div className="rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2">
            <div className="flex items-center gap-1.5 text-sm font-medium text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4" />
              {outstanding.length} outstanding adjustment{outstanding.length === 1 ? '' : 's'} not yet paid out
              <span className="ml-auto tabular-nums">{outstandingTotal < 0 ? '−' : '+'}{money(outstandingTotal)}</span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {outstanding.map(a => (
                <li key={a.id} className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                  <span className="tabular-nums font-medium shrink-0">
                    {Number(a.amount) < 0 ? '−' : '+'}{money(a.amount)}
                  </span>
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
            <div className="flex gap-2 mt-1">
              <Button
                type="button" variant={type === 'deduction' ? 'default' : 'outline'} size="sm"
                className="flex-1" onClick={() => setType('deduction')}
              >
                <Minus className="w-3.5 h-3.5 mr-1" />Deduction
              </Button>
              <Button
                type="button" variant={type === 'addition' ? 'default' : 'outline'} size="sm"
                className="flex-1" onClick={() => setType('addition')}
              >
                <Plus className="w-3.5 h-3.5 mr-1" />Bonus
              </Button>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {type === 'deduction'
                ? 'Recovers money SSC advanced. Reduces the check, not their earnings — it stays off the 1099.'
                : 'Extra pay. Counts as contractor income and goes on the 1099.'}
            </p>
          </div>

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
            {amountValid && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                Stored as <span className="tabular-nums font-medium">{type === 'deduction' ? '−' : '+'}{money(amountNum)}</span>.
              </p>
            )}
          </div>

          <div>
            <Label className="text-xs">LLC (required)</Label>
            {noLlcAvailable ? (
              <div className="mt-1 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-800 dark:text-red-300">
                This caregiver has no scheduled or worked days at any LLC in the current or next pay period, so there is
                no batch that could pay this out. Schedule them first, then add the adjustment.
              </div>
            ) : (
              <>
                <Select value={llcId} onValueChange={setLlcId} disabled={llcQ.isLoading}>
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

          <div>
            <Label className="text-xs">
              {reason === 'other' ? 'Describe the reason (required)' : 'Note (optional)'}
            </Label>
            <Textarea
              className="mt-1" rows={2} value={note} onChange={e => setNote(e.target.value)}
              placeholder={reason === 'other' ? 'What is this adjustment for?' : 'e.g. ride on 7/12, check #2213'}
            />
            {otherNeedsText && (
              <p className="mt-1 text-[11px] text-red-700 dark:text-red-400">
                &quot;Other&quot; needs a description.
              </p>
            )}
          </div>

          {next && (
            <div>
              <Label className="text-xs">Pay period</Label>
              <Select value={periodKey} onValueChange={setPeriodKey}>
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

          {isReadOnly && (
            <Badge variant="outline" className="text-amber-700 border-amber-300">
              Read-only while viewing as another user — cannot add adjustments.
            </Badge>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {saving ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Saving…</> : 'Add adjustment'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

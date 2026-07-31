import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Loader2, AlertTriangle } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { getPayPeriod } from "@/lib/schedulingData";
import {
  ADJUSTMENT_TYPES, ADJUSTMENT_REASONS,
  createAdjustment, listOutstandingAdjustments, llcOptionsForStaff,
  validateDraft, signedAmount, fmtAmount,
} from "@/lib/payrollAdjustments";

/**
 * Raise a payroll adjustment (Bonus / Deduction) against one caregiver.
 *
 * Deliberately absent: any taxable_1099 control. It is derived in the database
 * from the type — a bonus is 1099 income, a deduction/reimbursement is not —
 * so there is nothing here for a human to get wrong. The dialog states the
 * derived value rather than offering it.
 *
 * The LLC list is restricted to LLCs this caregiver is actually scheduled at in
 * the current or next period. An adjustment is matched to a payout batch on
 * (staff, LLC); one pinned to an LLC they never work can never be taken.
 *
 * @param {object}   props
 * @param {object}   props.row        timesheet/approval row (staffId, caregiverName, llcId, llcName)
 * @param {boolean}  props.open
 * @param {Function} props.onClose
 * @param {Function} [props.onCreated] called after a successful insert
 * @param {object}   [props.user]     signed-in user, for approved_by
 */
export default function PayrollAdjustmentDialog({ row, open, onClose, onCreated, user }) {
  const { toast } = useToast();
  const staffId = row?.staffId || null;

  const [adjustmentType, setAdjustmentType] = useState("deduction");
  const [amount, setAmount] = useState("");
  const [llcId, setLlcId] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [reasonOther, setReasonOther] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);

  // Reset every field when the dialog opens for a different caregiver, so a
  // previous entry can never leak onto the next person.
  useEffect(() => {
    if (!open) return;
    setAdjustmentType("deduction");
    setAmount("");
    setReasonCode("");
    setReasonOther("");
    setNote("");
    setTouched(false);
  }, [open, staffId]);

  // Current period + the one after it — the window an adjustment can target.
  const periodQ = useQuery({
    queryKey: ["adj-payperiod"],
    queryFn: () => getPayPeriod(),
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });
  const period = periodQ.data;
  // The next period starts the day after this one ends; 14 more days covers it.
  const windowEnd = useMemo(() => {
    if (!period?.period_end) return null;
    const [Y, M, D] = period.period_end.split("-").map(Number);
    const dt = new Date(Date.UTC(Y, M - 1, D + 14));
    const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
    const dd = `${dt.getUTCDate()}`.padStart(2, "0");
    return `${dt.getUTCFullYear()}-${mm}-${dd}`;
  }, [period]);

  const llcQ = useQuery({
    queryKey: ["adj-llcs", staffId, period?.period_start, windowEnd],
    queryFn: () => llcOptionsForStaff(staffId, period.period_start, windowEnd),
    enabled: !!(open && staffId && period?.period_start && windowEnd),
  });
  const llcOptions = llcQ.data || [];

  // Default to the LLC of the row the action was opened from, but only when the
  // caregiver really is scheduled there.
  useEffect(() => {
    if (!open) return;
    if (llcOptions.some((o) => o.llc_id === row?.llcId)) setLlcId(row.llcId);
    else if (llcOptions.length === 1) setLlcId(llcOptions[0].llc_id);
    else setLlcId("");
  }, [open, llcOptions, row?.llcId]);

  // Everything already queued for this caregiver — so nobody adds a duplicate.
  const outstandingQ = useQuery({
    queryKey: ["adj-outstanding", staffId],
    queryFn: () => listOutstandingAdjustments(staffId),
    enabled: !!(open && staffId),
  });
  const outstanding = outstandingQ.data || [];

  const draft = { adjustmentType, amount, llcId, reasonCode, reasonOther };
  const errors = validateDraft(draft);
  const showErr = (k) => (touched ? errors[k] : null);
  const preview = errors.amount ? null : signedAmount(adjustmentType, amount);
  const isTaxable = adjustmentType === "addition";

  const submit = async () => {
    setTouched(true);
    if (Object.keys(errors).length || !period) return;
    setSaving(true);
    try {
      await createAdjustment({
        staffId,
        periodStart: period.period_start,
        periodEnd: period.period_end,
        adjustmentType, amount, llcId, reasonCode, reasonOther, note,
        actor: user?.full_name || user?.name || user?.email || null,
      });
      toast({
        title: "Adjustment recorded",
        description: `${row?.caregiverName}: ${fmtAmount(signedAmount(adjustmentType, amount))} at ${llcId}. It will be applied to their next payout for that LLC.`,
      });
      onCreated?.();
      onClose?.();
    } catch (e) {
      toast({
        title: "Could not save the adjustment",
        description: String(e?.message || e),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose?.(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Payroll adjustment — {row?.caregiverName || "caregiver"}</DialogTitle>
          <DialogDescription>
            A flat amount on the next payout. This never changes what they earned
            (their 1099 figure) — only what the check is written for.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Already queued — read this before adding another. */}
          {outstanding.length > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/20 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4" />
                {outstanding.length} adjustment{outstanding.length === 1 ? "" : "s"} already
                outstanding for {row?.caregiverName} — check before adding another
              </div>
              <ul className="mt-2 space-y-1 text-xs text-amber-900 dark:text-amber-200">
                {outstanding.map((a) => (
                  <li key={a.id} className="flex gap-2">
                    <span className="font-semibold tabular-nums shrink-0">{fmtAmount(a.amount)}</span>
                    <span className="shrink-0">{a.llc_id || "(no LLC)"}</span>
                    <span className="text-amber-800/80 dark:text-amber-300/80 break-words">
                      {a.period_start} · {a.description}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="adj-type">Type</Label>
              <Select value={adjustmentType} onValueChange={setAdjustmentType}>
                <SelectTrigger id="adj-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ADJUSTMENT_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="adj-amount">Amount</Label>
              <Input
                id="adj-amount" type="number" min="0" step="0.01" inputMode="decimal"
                placeholder="0.00" value={amount}
                onChange={(e) => setAmount(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={!!showErr("amount")}
              />
              {showErr("amount")
                ? <p className="text-xs text-destructive mt-1">{errors.amount}</p>
                : preview != null && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Stored as <span className="font-medium tabular-nums">{fmtAmount(preview)}</span>
                  </p>
                )}
            </div>
          </div>

          <div>
            <Label htmlFor="adj-llc">LLC <span className="text-destructive">*</span></Label>
            <Select value={llcId} onValueChange={setLlcId} disabled={llcQ.isLoading}>
              <SelectTrigger id="adj-llc">
                <SelectValue placeholder={llcQ.isLoading ? "Loading…" : "Choose an LLC"} />
              </SelectTrigger>
              <SelectContent>
                {llcOptions.map((o) => (
                  <SelectItem key={o.llc_id} value={o.llc_id}>
                    {o.llc_id} · {o.days} scheduled day{o.days === 1 ? "" : "s"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!llcQ.isLoading && llcOptions.length === 0 ? (
              <p className="text-xs text-destructive mt-1">
                {row?.caregiverName} has no scheduled days at any LLC in the current or next
                period. An adjustment can only be taken from an LLC they actually work, so
                there is nothing to pin this to yet.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground mt-1">
                Only LLCs with scheduled days this period or next — the adjustment comes out
                of that LLC's payout.
              </p>
            )}
            {showErr("llcId") && <p className="text-xs text-destructive mt-1">{errors.llcId}</p>}
          </div>

          <div>
            <Label htmlFor="adj-reason">Reason <span className="text-destructive">*</span></Label>
            <Select value={reasonCode} onValueChange={setReasonCode}>
              <SelectTrigger id="adj-reason"><SelectValue placeholder="Choose a reason" /></SelectTrigger>
              <SelectContent>
                {ADJUSTMENT_REASONS.map((r) => (
                  <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {showErr("reasonCode") && <p className="text-xs text-destructive mt-1">{errors.reasonCode}</p>}
          </div>

          {reasonCode === "other" && (
            <div>
              <Label htmlFor="adj-other">Describe the reason <span className="text-destructive">*</span></Label>
              <Input
                id="adj-other" value={reasonOther}
                onChange={(e) => setReasonOther(e.target.value)}
                onBlur={() => setTouched(true)}
                placeholder="What is this for?"
                aria-invalid={!!showErr("reasonOther")}
              />
              {showErr("reasonOther") && <p className="text-xs text-destructive mt-1">{errors.reasonOther}</p>}
            </div>
          )}

          <div>
            <Label htmlFor="adj-note">Note <span className="text-muted-foreground font-normal">(optional)</span></Label>
            <Textarea
              id="adj-note" rows={2} value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Anything the payout reviewer should know"
            />
          </div>

          {/* Derived, never chosen. Stated so the reviewer knows what will be
              reported without being able to set it wrong. */}
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>1099 treatment:</span>
            <Badge variant="outline">
              {isTaxable ? "Counts as 1099 income" : "Not 1099 income"}
            </Badge>
            <span>— derived from the type.</span>
          </div>

          {period && (
            <p className="text-xs text-muted-foreground">
              Recorded against {period.period_start} – {period.period_end}. If that payout has
              already run, it carries forward to the next batch for this LLC.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving || !period || llcOptions.length === 0}>
            {saving ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Saving…</> : "Record adjustment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

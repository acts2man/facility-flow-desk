import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { ArrowLeft, CalendarClock, HandCoins, ShieldCheck, Split } from "lucide-react";
import { resolveCurrentActor } from "@/lib/billingAudit";
import { todayLA } from "@/lib/dateLA";
import {
  AGREED_DATE_NOTE,
  LATE_FEE_NOTE,
  PLAN_KIND_META,
  PLAN_KINDS,
  PROVENANCE_NOTE,
  emptyArrangementForm,
  validateArrangementForm,
} from "@/lib/paymentArrangements";
import { useArrangementMutations, useCaseArrangement } from "@/hooks/usePaymentArrangements";

/**
 * RecordArrangementDialog — write down what was actually agreed.
 *
 * THE FIRST QUESTION IS WHICH KIND, AND IT IS NOT COSMETIC.
 * One form carrying every field would let somebody file Linda — who pays in
 * full, on the 20th — as a payment plan, and turn "pays later" into "is on a
 * plan against arrears". The three kinds are different agreements with
 * different tests (an instalment arriving; a balance clearing; a date), so the
 * chooser comes first and each kind then asks only for what it needs.
 *
 * WHAT THIS DIALOG DELIBERATELY DOES NOT DO
 *   - It writes no `collection_effort`. Recording an agreement is not a
 *     collection contact, and a payment arriving under it is posted silently by
 *     a database trigger. The performance scoreboard must only ever show work
 *     somebody actually did.
 *   - It writes no billing flag. "Payment Plan" is applied and removed by a
 *     trigger on this very table; writing it here would fight that trigger.
 *   - It never touches the billing profile. `expected_payment_day` there is
 *     deprecated and stays unused: due dates and terms come from the payer alias
 *     by design, so nobody editing a resident's billing screen can change what
 *     is owed. An agreed later date lives here, as an ARRANGEMENT.
 */

const KIND_ICON = {
  pay_down: HandCoins,
  split_payment: Split,
  agreed_date: CalendarClock,
};

const KIND_CARD_CLASS = {
  amber: "hover:border-amber-400 hover:bg-amber-50/60",
  blue: "hover:border-blue-400 hover:bg-blue-50/60",
  slate: "hover:border-slate-400 hover:bg-slate-50/60",
};

/** The concession every kind grants, said out loud on every form. */
function LateFeeNote() {
  return (
    <p className="flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-2">
      <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
      <span>{LATE_FEE_NOTE}</span>
    </p>
  );
}

function FieldError({ message }) {
  if (!message) return null;
  return <p className="text-xs text-red-600 mt-1">{message}</p>;
}

export default function RecordArrangementDialog({
  open,
  onOpenChange,
  collectionCase,
  residentName,
  onRecorded,
}) {
  const { toast } = useToast();
  const today = todayLA();
  const caseId = collectionCase?.id || null;
  const { plan: existingPlan } = useCaseArrangement(caseId);
  const { record } = useArrangementMutations();

  const [kind, setKind] = useState(null);
  const [form, setForm] = useState(() => emptyArrangementForm("pay_down", today));
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open) {
      setKind(null);
      setForm(emptyArrangementForm("pay_down", today));
      setTouched(false);
    }
  }, [open, today]);

  const errors = useMemo(
    () => (kind ? validateArrangementForm(form) : {}),
    [kind, form]
  );
  const showError = (field) => (touched ? errors[field] : null);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const choose = (nextKind) => {
    setKind(nextKind);
    setForm({ ...emptyArrangementForm(nextKind, today) });
    setTouched(false);
  };

  const submit = async () => {
    setTouched(true);
    if (Object.keys(errors).length > 0) return;
    try {
      const actor = await resolveCurrentActor(base44);
      await record.mutateAsync({
        form,
        caseId,
        residentId: collectionCase?.resident_id || null,
        createdBy: actor?.email || null,
      });
      toast({ title: "Arrangement recorded" });
      onRecorded?.();
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Could not record the arrangement", description: err.message, variant: "destructive" });
    }
  };

  const meta = kind ? PLAN_KIND_META[kind] : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {kind ? meta.question : "Record a payment arrangement"}
          </DialogTitle>
          <DialogDescription>
            {kind
              ? meta.blurb
              : `What did ${residentName || "this payer"} actually agree to? These are three different agreements, not one form.`}
          </DialogDescription>
        </DialogHeader>

        {/* An arrangement already on file. The database enforces one active plan
            per case; saying so up front beats a constraint error on save. */}
        {existingPlan && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-2">
            This case already has an active arrangement. Cancel it on the arrangement card before
            recording a different one.
          </p>
        )}

        {/* ── Step 1: which kind ─────────────────────────────────────────── */}
        {!kind && (
          <div className="space-y-2">
            {PLAN_KINDS.map((k) => {
              const m = PLAN_KIND_META[k];
              const Icon = KIND_ICON[k];
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => choose(k)}
                  disabled={!!existingPlan}
                  className={`w-full text-left rounded-md border px-3 py-2.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${KIND_CARD_CLASS[m.accent] || ""}`}
                >
                  <span className="flex items-center gap-2 font-medium text-sm">
                    <Icon className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
                    {m.question}
                  </span>
                  <span className="block text-xs text-muted-foreground mt-0.5">{m.blurb}</span>
                  <span className="block text-xs text-muted-foreground/80 mt-0.5 italic">
                    e.g. {m.example}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* ── Step 2: only what this kind needs ──────────────────────────── */}
        {kind && (
          <div className="space-y-3">
            {/* pay_down — the one kind that carries an instalment figure. */}
            {kind === "pay_down" && (
              <>
                <div>
                  <Label className="text-xs">Amount per period</Label>
                  <div className="flex gap-2 mt-1">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="25.00"
                      className="h-8 text-xs"
                      disabled={form.amountMode === "whatever"}
                      value={form.expectedAmount}
                      onChange={(e) => set({ expectedAmount: e.target.value })}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant={form.amountMode === "whatever" ? "default" : "outline"}
                      className="h-8 text-xs shrink-0"
                      onClick={() =>
                        set({
                          amountMode: form.amountMode === "whatever" ? "fixed" : "whatever",
                          expectedAmount: "",
                        })
                      }
                    >
                      Whatever they can
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {form.amountMode === "whatever"
                      ? "No figure is recorded. The test each period is simply that something arrived."
                      : "The instalment they agreed to send each period."}
                  </p>
                  <FieldError message={showError("expectedAmount")} />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Expected day of month *</Label>
                    <Input
                      type="number"
                      min="1"
                      max="31"
                      className="mt-1 h-8 text-xs"
                      value={form.expectedDay}
                      onChange={(e) => set({ expectedDay: e.target.value })}
                    />
                    <FieldError message={showError("expectedDay")} />
                  </div>
                  <div>
                    <Label className="text-xs">How often</Label>
                    <Select value={form.frequency} onValueChange={(v) => set({ frequency: v })}>
                      <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="monthly">Monthly</SelectItem>
                        <SelectItem value="twice_monthly">Twice a month</SelectItem>
                        <SelectItem value="weekly">Weekly</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  A pay-down has no end date. How long it will take is shown on the arrangement card
                  as months to clear — a number leadership should be able to see, not a reason to chase.
                </p>
              </>
            )}

            {/* split_payment — the test is the BALANCE, never an amount. */}
            {kind === "split_payment" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Instalments per month *</Label>
                    <Input
                      type="number"
                      min="2"
                      max="31"
                      className="mt-1 h-8 text-xs"
                      value={form.installmentsPerPeriod}
                      onChange={(e) => set({ installmentsPerPeriod: e.target.value })}
                    />
                    <FieldError message={showError("installmentsPerPeriod")} />
                  </div>
                  <div>
                    <Label className="text-xs">Cleared in full by day *</Label>
                    <Input
                      type="number"
                      min="1"
                      max="31"
                      className="mt-1 h-8 text-xs"
                      value={form.expectFullByDay}
                      onChange={(e) => set({ expectFullByDay: e.target.value })}
                    />
                    <FieldError message={showError("expectFullByDay")} />
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  No instalment amount is recorded, deliberately. They clear the month in full, so the
                  test is the balance rather than the size of any one payment.
                </p>
              </>
            )}

            {/* agreed_date — a later date, and nothing else changes. */}
            {kind === "agreed_date" && (
              <>
                <p className="text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded px-2.5 py-2">
                  {AGREED_DATE_NOTE}
                </p>
                <div>
                  <Label className="text-xs">Day of month they pay *</Label>
                  <Input
                    type="number"
                    min="1"
                    max="31"
                    className="mt-1 h-8 text-xs"
                    value={form.expectedDay}
                    onChange={(e) => set({ expectedDay: e.target.value })}
                  />
                  <FieldError message={showError("expectedDay")} />
                </div>
              </>
            )}

            {/* Provenance — every kind. An arrangement nobody wrote down is folklore. */}
            <p className="text-[11px] text-muted-foreground pt-1">{PROVENANCE_NOTE}</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">
                  Agreed with {kind === "agreed_date" ? "*" : ""}
                </Label>
                <Input
                  placeholder="e.g. Resident's son, Payee service"
                  className="mt-1 h-8 text-xs"
                  value={form.agreedWith}
                  onChange={(e) => set({ agreedWith: e.target.value })}
                />
                <FieldError message={showError("agreedWith")} />
              </div>
              <div>
                <Label className="text-xs">Agreed on</Label>
                <Input
                  type="date"
                  className="mt-1 h-8 text-xs"
                  value={form.agreedOn}
                  onChange={(e) => set({ agreedOn: e.target.value })}
                />
              </div>
            </div>

            <div>
              <Label className="text-xs">Starts on *</Label>
              <Input
                type="date"
                className="mt-1 h-8 text-xs"
                value={form.startsOn}
                onChange={(e) => set({ startsOn: e.target.value })}
              />
              <FieldError message={showError("startsOn")} />
            </div>

            <div>
              <Label className="text-xs">
                Terms, in their own words {kind === "agreed_date" ? "*" : ""}
              </Label>
              <Textarea
                className="mt-1 text-xs min-h-[70px]"
                placeholder="What they said they would do, as they said it."
                value={form.termsNote}
                onChange={(e) => set({ termsNote: e.target.value })}
              />
              <FieldError message={showError("termsNote")} />
            </div>

            <LateFeeNote />
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          {kind ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setKind(null)} disabled={record.isPending}>
                <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />Change kind
              </Button>
              <Badge variant="outline" className="mr-auto self-center text-[10px]">
                {PLAN_KIND_META[kind].label}
              </Badge>
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={record.isPending}>
                Cancel
              </Button>
              <Button size="sm" onClick={submit} disabled={record.isPending || !!existingPlan}>
                {record.isPending ? "Saving…" : "Record arrangement"}
              </Button>
            </>
          ) : (
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

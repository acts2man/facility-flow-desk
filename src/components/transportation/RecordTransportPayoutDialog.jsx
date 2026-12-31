import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle } from "lucide-react";
import { BankAccountField } from "@/components/payments/BankAccountField";
import { getBankAccounts, getAchEnrollment } from "@/lib/paymentsData";
import { defaultBankAccount, payeeNotice, payeeNoticeUnknown } from "@/lib/paymentDecisions";
import { useAuth } from "@/lib/AuthContext";
import { canViewPayRates, hasFullPayrollGrant } from "@/lib/permissions";
import { PayeeNoticeBox } from "@/components/payments/PaymentContextNotes";
import { PAYOUT_METHODS, isCardLast4, payoutCategorySplit, ridePayAmount } from "@/lib/transportPayouts";
import { rideCategoryLabel, payerLabel } from "@/lib/transportRides";
import { fetchVendor1099Ytd, projectVendor1099, yearOf } from "@/lib/vendor1099";
import { todayLA } from "@/lib/dateLA";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (n) => Math.round(Number(n || 0) * 100) / 100;

/**
 * Record Payment for ONE driver at ONE LLC for the rides that are due now.
 *
 * Calls record_transport_payout() — one transaction that writes the check
 * register row (one allocation line per home: 240 for LLC-paid rides, 960 for
 * backbilled rides), the 1099 ledger row (contractor_payment, transportation)
 * and marks the selected rides paid. The amount must equal the selected rides'
 * total; the database refuses anything else. Gated in Postgres by
 * can_run_payout() — the same seats as Payout Runs.
 *
 * group.llc_id / llc_name is the PAYING company (the driver's paying-company
 * override, else the ride company): the bank list, the ACH payee notice, the
 * check and the 1099 all use it. Each ride's own llc_id is the COST company;
 * the cost lines land on the resident's home in that company.
 *
 * Props: open, onOpenChange, group ({ llc_id, llc_name, cost_llc_names, staff_id,
 * driver_name, vendor_id, unpaid[], period_start, period_end }),
 * residentName(id), onRecorded(result). period_start / period_end are the earliest /
 * latest ride dates in the group; the payment date defaults to today (Pacific).
 */
export default function RecordTransportPayoutDialog({ open, onOpenChange, group, residentName, onRecorded }) {
  const rides = useMemo(() => group?.unpaid || [], [group]);
  const [selected, setSelected] = useState(new Set());
  const [payDate, setPayDate] = useState("");
  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [method, setMethod] = useState("ach");
  const [reference, setReference] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const bankQ = useQuery({
    queryKey: ["transport-payout-banks", group?.llc_id],
    queryFn: () => getBankAccounts(group.llc_id),
    enabled: open && !!group?.llc_id,
  });

  // The driver's bank payee AT THE PAYING COMPANY (per person per company).
  // Only drivers linked to a staff member have one; a failed read shows nothing.
  // Only the payroll tier can read ACH enrolments; for a login granted just this page
  // (payout_page_grant) an empty read would wrongly say "no payee", so it says "can't tell".
  const { functionalRole, tabAccess } = useAuth();
  // The full-Payroll grant reads ACH enrolments too (its own SELECT policy, migration 20270103010000).
  const canReadAch = canViewPayRates(functionalRole) || hasFullPayrollGrant(tabAccess);
  const enrolQ = useQuery({
    queryKey: ["payments-ach-enrolment", group?.staff_id, group?.llc_id],
    queryFn: () => getAchEnrollment(group.staff_id, group.llc_id),
    enabled: open && canReadAch && !!group?.staff_id && !!group?.llc_id,
    retry: false,
  });

  useEffect(() => {
    if (!open || !group) return;
    setSelected(new Set(rides.map((r) => r.id)));
    setPayDate(todayLA());
    setAmountTouched(false);
    setMethod("ach");
    setReference("");
    setNotes("");
    setError(null);
    setSaving(false);
    setBankAccountId("");
  }, [open, group, rides]);

  useEffect(() => {
    const d = defaultBankAccount(bankQ.data);
    if (d.single && !bankAccountId) setBankAccountId(d.account.id);
  }, [bankQ.data, bankAccountId]);

  // Phase 5: the driver's calendar-year total (live, same math as the 1099
  // report) so the W-9 / 1099 warning shows BEFORE recording. It never blocks.
  const payYear = yearOf(payDate);
  const ytdQ = useQuery({
    queryKey: ["vendor-1099-ytd", payYear, group?.vendor_id],
    queryFn: () => fetchVendor1099Ytd(payYear, [group.vendor_id]),
    enabled: open && !!group?.vendor_id && !!payYear,
  });

  const payeeWho = { workerName: group?.payee_name || group?.driver_name, companyName: group?.llc_name };
  const payee = method === "ach" && group?.staff_id
    ? (!canReadAch
        ? payeeNoticeUnknown(payeeWho)
        : enrolQ.isSuccess ? payeeNotice({ enrolment: enrolQ.data || null, ...payeeWho }) : null)
    : null;

  const chosen = rides.filter((r) => selected.has(r.id));
  const total = money(chosen.reduce((s, r) => s + ridePayAmount(r), 0));
  const split = payoutCategorySplit(chosen);
  const ytd = payYear && ytdQ.isSuccess ? projectVendor1099(ytdQ.data?.[group?.vendor_id] || null, total, payYear) : null;
  useEffect(() => { if (!amountTouched) setAmount(total ? total.toFixed(2) : ""); }, [total, amountTouched]);

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const amountMismatch = amount !== "" && money(amount) !== total;
  const isCard = method === "card";
  const canSave = chosen.length > 0 && payDate && method && !amountMismatch && !saving
    && (method !== "check" || reference.trim())
    && (isCard ? isCardLast4(reference) : (bankAccountId || defaultBankAccount(bankQ.data).single));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc("record_transport_payout", {
        p_llc_id: group.llc_id,
        p_vendor_id: group.vendor_id,
        p_ride_ids: chosen.map((r) => r.id),
        p_pay_date: payDate,
        p_amount: money(amount),
        p_method: method,
        p_reference: reference.trim() || null,
        p_bank_account_id: isCard ? null : (bankAccountId || null),
        p_period_start: group.period_start,
        p_period_end: group.period_end,
        p_notes: notes.trim() || null,
        p_dry_run: false,
      });
      if (rpcError) throw rpcError;
      if (!data?.ok) throw new Error(data?.error || "The payment could not be recorded.");
      onRecorded?.(data);
      onOpenChange(false);
    } catch (err) {
      setError(/42501|not authorized/i.test(err?.message || err?.code || "")
        ? "Only the payout team (app manager, executive director, office manager) can record payouts."
        : err?.message || String(err));
    } finally {
      setSaving(false);
    }
  };

  if (!group) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Record payment — {group.driver_name}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          Paid from {group.llc_name} · rides {group.period_start} to {group.period_end}
        </p>
        {group.payee_name && (
          <p className="text-sm">
            Paid to <b>{group.payee_name}</b> (vendor on file). The check, the 1099 and the resident's PNI charge all use this name.
          </p>
        )}

        <div className="rounded border divide-y text-sm">
          {rides.map((r) => (
            <label key={r.id} className="flex items-center gap-3 px-3 py-2 cursor-pointer">
              <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} />
              <span className="w-20 shrink-0 text-xs sm:text-sm">{r.appointment_date}</span>
              <span className="flex-1 truncate">{residentName(r.resident_id)} · {rideCategoryLabel(r)}</span>
              <span className="text-xs text-muted-foreground shrink min-w-0 max-w-[9rem] truncate">{payerLabel(r)}</span>
              <span className="w-20 text-right font-medium shrink-0">{USD.format(ridePayAmount(r))}</span>
            </label>
          ))}
        </div>

        <div className="text-xs text-muted-foreground space-y-0.5">
          <div>
            Booked to each resident's home in {(group.cost_llc_names?.length ? group.cost_llc_names : [group.llc_name]).join(", ")}
            {group.cost_llc_names?.some((n) => n !== group.llc_name) ? ` (paid from ${group.llc_name})` : ""}:
          </div>
          {split.llc > 0 && <div>• {USD.format(split.llc)} to <b>240 Transportation</b> (LLC pays)</div>}
          {split.backbill > 0 && <div>• {USD.format(split.backbill)} to <b>960 Reimbursable – Resident</b> (backbilled; the resident repays through PNI)</div>}
        </div>

        {ytd && !isCard && (
          <div className={`rounded border px-3 py-2 text-xs ${ytd.needsW9 ? "border-amber-300 bg-amber-50 text-amber-900" : "text-muted-foreground"}`}>
            <div>
              {group.driver_name} — paid in {ytd.year} so far: <b>{USD.format(ytd.ytd)}</b>; after this payment: <b>{USD.format(ytd.after)}</b>
              {" "}(1099 threshold {USD.format(ytd.threshold)}).
            </div>
            {ytd.needsW9 && (
              <div className="mt-1 flex items-start gap-1.5 font-medium">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                At or over the 1099 threshold and no W-9 is on file. Get a W-9 before year-end. This does not stop the payment.
              </div>
            )}
            {ytd.willMarkRequired && (
              <div className="mt-1">This payment will mark {group.driver_name} as "1099 required".</div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Payment date *</Label>
            <Input type="date" className="mt-1" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </div>
          <div>
            <Label>Amount *</Label>
            <Input type="number" step="0.01" min="0" className="mt-1" value={amount}
              onChange={(e) => { setAmountTouched(true); setAmount(e.target.value); }} />
            {amountMismatch && (
              <p className="text-[11px] text-destructive mt-1">Must equal the selected rides: {USD.format(total)}.</p>
            )}
          </div>
          <div>
            <Label>Method *</Label>
            <Select value={method} onValueChange={(m) => {
              // Card last 4 and a check / ACH reference are different things: never carry one into the other.
              if ((m === "card") !== (method === "card")) setReference("");
              setMethod(m);
            }}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PAYOUT_METHODS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>{method === "check" ? "Check number *" : isCard ? "Card last 4 digits *" : "Reference number"}</Label>
            <Input className="mt-1" value={reference} onChange={(e) => setReference(e.target.value)}
              inputMode={isCard ? "numeric" : undefined} maxLength={isCard ? 4 : undefined}
              placeholder={method === "check" ? "e.g. 4112" : isCard ? "e.g. 1234" : method === "zelle" ? "Zelle confirmation" : "ACH trace / confirmation"} />
            {isCard && reference.trim() !== "" && !isCardLast4(reference) && (
              <p className="text-[11px] text-destructive mt-1">Enter exactly the last 4 digits.</p>
            )}
          </div>
        </div>

        {payee && <PayeeNoticeBox notice={payee} />}

        {isCard ? (
          <p className="rounded border px-3 py-2 text-xs text-muted-foreground">
            Paid by card: the rides are marked paid and kept in the payout history, but no bank account is charged
            in the CRM and it does not count toward the driver's 1099-NEC (the card company reports it). Code the
            card statement line to 240 / 960 when it posts.
          </p>
        ) : (
          <BankAccountField accounts={bankQ.data || []} value={bankAccountId} onChange={setBankAccountId}
            loading={bankQ.isLoading} emptyText={`${group.llc_name || "This company"} has no active bank account on file.`} />
        )}

        <div>
          <Label>Note (optional)</Label>
          <Input className="mt-1" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {error && (
          <p className="text-sm text-destructive flex items-start gap-1.5">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{error}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!canSave}>
            {saving ? "Recording..." : `Record ${USD.format(total)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

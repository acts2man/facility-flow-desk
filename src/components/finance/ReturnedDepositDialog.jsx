import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { RETURN_REASONS, RETURNED_CHECK_FEE } from "@/lib/returnedPayment";
import { defaultPaymentPick, fetchReturnedItemCandidates, recordReturnedItem } from "@/lib/returnedDeposit";

const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const AUTO_HOME = "__auto__";

/**
 * Returned deposit: the bank's returned-item debit recorded in one step. The user picks the deposit it reverses and
 * ticks the payment(s) that bounced. The database then records each payment as returned (same rules as Payments >
 * Payment returned: the same invoice reopens for the unpaid amount, optional fee, queued once to resend), codes the
 * returned line to 985 Returned Deposit Items, and, when the deposit was never posted to an invoice and is the same
 * amount, codes the deposit to 985 too so the two cancel.
 */
export default function ReturnedDepositDialog({ transaction, facilities = [], onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const open = !!transaction;
  const [depositId, setDepositId] = useState(null);
  const [picked, setPicked] = useState([]);
  const [form, setForm] = useState({});
  const [preview, setPreview] = useState(null);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setPreview(null); };

  const { data, isLoading, error } = useQuery({
    queryKey: ["returned-item-candidates", transaction?.id],
    queryFn: () => fetchReturnedItemCandidates(transaction.id),
    enabled: open,
  });
  const candidates = data?.candidates || [];
  const deposit = candidates.find((c) => c.deposit_txn_id === depositId) || null;
  const homes = useMemo(
    () => facilities.filter((f) => f.llc_id && f.llc_id === (data?.llc_id || transaction?.llc_id)),
    [facilities, data?.llc_id, transaction?.llc_id],
  );

  useEffect(() => {
    if (!open) return;
    setForm({
      returnDate: transaction.transaction_date && transaction.transaction_date <= todayLA() ? transaction.transaction_date : todayLA(),
      reasonCode: "nsf", note: "", chargeFee: true, queueResend: true, recodeDeposit: true, facilityId: AUTO_HOME,
    });
    setPreview(null);
    setDepositId(null);
    setPicked([]);
  }, [open, transaction]);

  // Pre-pick the first exact-amount deposit once the list arrives.
  useEffect(() => {
    if (!depositId && candidates.length) {
      const first = candidates.find((c) => c.exact) || candidates[0];
      setDepositId(first.deposit_txn_id);
      setPicked(defaultPaymentPick(first, data?.amount));
    }
  }, [candidates, depositId, data?.amount]);

  const chooseDeposit = (id) => {
    const c = candidates.find((x) => x.deposit_txn_id === id);
    setDepositId(id);
    setPicked(defaultPaymentPick(c, data?.amount));
    setPreview(null);
  };
  const togglePayment = (id, on) => {
    setPicked((p) => (on ? [...new Set([...p, id])] : p.filter((x) => x !== id)));
    setPreview(null);
  };

  const args = {
    returnTxnId: transaction?.id, depositTxnId: depositId, paymentIds: picked,
    ...form, facilityId: form.facilityId === AUTO_HOME ? null : form.facilityId,
  };
  const previewMutation = useMutation({
    mutationFn: () => recordReturnedItem({ ...args, dryRun: true }),
    onSuccess: setPreview,
    onError: (err) => toast({ title: "Can't record it", description: err.message, variant: "destructive" }),
  });
  const saveMutation = useMutation({
    mutationFn: () => recordReturnedItem({ ...args, dryRun: false }),
    onSuccess: (res) => {
      // Bank lines, allocations, payments and invoices all change: refresh everything on screen.
      qc.invalidateQueries();
      const n = (res?.payments_returned || []).length;
      toast({
        title: "Returned deposit recorded",
        description: `${money(res?.amount)} coded to 985${res?.deposit_recoded ? ", deposit recoded to 985" : ""}${n ? `, ${n} payment(s) recorded as returned` : ""}.`,
      });
      onClose();
    },
    onError: (err) => toast({ title: "Not saved", description: err.message, variant: "destructive" }),
  });

  const hasPayments = (deposit?.payments || []).length > 0;
  // Payments that still count (not voided, or voided because they were recorded as returned). A deposit whose
  // payments were all voided by hand needs no tick; the server codes the return line and leaves the deposit alone.
  const hasLivePayments = (deposit?.payments || []).some((p) => !p.voided || p.already_returned);
  const anyNewPicked = (deposit?.payments || []).some((p) => picked.includes(p.payment_id) && !p.already_returned);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Returned deposit</DialogTitle>
          <DialogDescription>
            {money(transaction?.amount && Math.abs(transaction.amount))} on {transaction?.transaction_date} · {transaction?.description}
          </DialogDescription>
        </DialogHeader>

        {isLoading && <p className="text-sm text-muted-foreground">Looking for the deposit…</p>}
        {error && <p className="text-sm text-red-700">{error.message}</p>}
        {data?.already_recorded && (
          <p className="text-sm text-amber-700">This returned item is already recorded.</p>
        )}

        {data && !data.already_recorded && (
          <div className="space-y-4 text-sm">
            <div>
              <Label>Which deposit did the bank return?</Label>
              {candidates.length === 0 ? (
                <p className="text-muted-foreground mt-1">
                  No deposit of at least this amount on this bank account in the 60 days before. Code the line by hand instead.
                </p>
              ) : (
                <div className="mt-1 space-y-1">
                  {candidates.map((c) => (
                    <label key={c.deposit_txn_id} className={`flex items-start gap-2 rounded border p-2 cursor-pointer ${c.deposit_txn_id === depositId ? "border-primary bg-primary/5" : ""}`}>
                      <input type="radio" className="mt-1" checked={c.deposit_txn_id === depositId} onChange={() => chooseDeposit(c.deposit_txn_id)} />
                      <span>
                        <b>{money(c.amount)}</b> on {c.transaction_date} ({c.days_before} days before){c.exact ? " · same amount" : ""}
                        <span className="block text-xs text-muted-foreground">
                          {c.description} · {c.payments.length ? `${c.payments.length} payment(s) posted` : "not posted to any invoice"}
                          {c.coding.length ? ` · coded ${c.coding.map((x) => x.category).join(", ")}` : ""}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {deposit && hasPayments && (
              <div>
                <Label>Which payment(s) bounced?</Label>
                <div className="mt-1 space-y-1">
                  {deposit.payments.map((p) => (
                    <label key={p.payment_id} className="flex items-center gap-2">
                      <Checkbox
                        checked={picked.includes(p.payment_id)}
                        disabled={p.voided && !p.already_returned}
                        onCheckedChange={(v) => togglePayment(p.payment_id, !!v)}
                      />
                      <span>
                        {p.resident_name || "Resident"} · {money(p.amount)} · invoice {p.invoice_number || "—"}
                        {p.reference_number ? ` · #${p.reference_number}` : ""}
                        {p.already_returned ? " · already recorded as returned (it will only be linked)" : p.voided ? " · voided" : ""}
                      </span>
                    </label>
                  ))}
                </div>
                {!hasLivePayments && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    These payments were already voided by hand, so nothing is reversed. Saving codes the return line only.
                    Check that each invoice was reopened.
                  </p>
                )}
              </div>
            )}

            {deposit && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Date the bank returned it</Label>
                    <Input type="date" max={todayLA()} value={form.returnDate || ""} onChange={(e) => set("returnDate", e.target.value)} />
                  </div>
                  <div>
                    <Label>Reason</Label>
                    <Select value={form.reasonCode || ""} onValueChange={(v) => set("reasonCode", v)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {RETURN_REASONS.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label>Home</Label>
                  <Select value={form.facilityId || AUTO_HOME} onValueChange={(v) => set("facilityId", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={AUTO_HOME}>From the deposit or the invoice</SelectItem>
                      {homes.map((f) => <SelectItem key={f.id} value={f.id}>{f.home_number ? `#${f.home_number} ` : ""}{f.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Note (optional)</Label>
                  <Textarea rows={2} maxLength={500} value={form.note || ""} onChange={(e) => set("note", e.target.value)} />
                </div>
                {anyNewPicked && (
                  <>
                    <label className="flex items-center gap-2">
                      <Checkbox checked={!!form.chargeFee} onCheckedChange={(v) => set("chargeFee", !!v)} />
                      Add the {money(RETURNED_CHECK_FEE)} returned-check fee (once, on the first bounced payment's invoice)
                    </label>
                    <label className="flex items-center gap-2">
                      <Checkbox checked={!!form.queueResend} onCheckedChange={(v) => set("queueResend", !!v)} />
                      Resend the reopened invoice to the resident / responsible party (once)
                    </label>
                  </>
                )}
                {!hasPayments && (
                  <label className="flex items-center gap-2">
                    <Checkbox checked={form.recodeDeposit !== false} onCheckedChange={(v) => set("recodeDeposit", !!v)} />
                    Also code the deposit to 985 so the two cancel (the deposit was not posted to an invoice)
                  </label>
                )}
              </>
            )}

            {preview && (
              <div className="rounded-md border bg-muted/40 p-3 space-y-1">
                <p>The returned line ({money(preview.amount)}) is coded to 985 Returned Deposit Items.</p>
                {preview.deposit_recoded && <p>The deposit ({money(preview.deposit_amount)}) is recoded to 985, so the pair does not count as income.</p>}
                {(preview.payment_results || []).flatMap((r) => r.invoices || []).map((i, n) => (
                  <p key={`${i.invoice_id}-${n}`}>Invoice {i.number || "—"}: balance {money(i.balance_before)} → <b>{money(i.balance_after)}</b></p>
                ))}
                {(preview.payment_results || []).filter((r) => r.fee).map((r) => (
                  <p key={`fee-${r.payment_id}`}>{money(r.fee)} returned-check fee added to invoice {r.fee_invoice || "—"}.</p>
                ))}
                {(preview.payment_results || []).some((r) => r.resend_queued) && <p>The reopened invoice is queued to email once.</p>}
                {(preview.payments_already_returned || []).length > 0 && (
                  <p className="text-muted-foreground">{preview.payments_already_returned.length} payment(s) were already recorded as returned; they are linked only.</p>
                )}
                {[...(preview.warnings || []), ...(preview.payment_results || []).flatMap((r) => r.warnings || [])].map((w) => (
                  <p key={w} className="text-amber-700">{w}</p>
                ))}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {!preview ? (
            <Button
              disabled={!deposit || !form.returnDate || (hasLivePayments && picked.length === 0) || previewMutation.isPending || data?.already_recorded}
              onClick={() => previewMutation.mutate()}
            >
              {previewMutation.isPending ? "Checking…" : "Preview"}
            </Button>
          ) : (
            <Button variant="destructive" disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              {saveMutation.isPending ? "Saving…" : "Record returned deposit"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

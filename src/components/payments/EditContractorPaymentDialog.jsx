import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import {
  PAYMENT_METHODS,
  methodLabel,
  getBankAccounts,
  getContractorPaymentEditContext,
  editContractorPayment,
} from "@/lib/paymentsData";
import {
  referenceLabelFor,
  referenceAfterMethodChange,
  validateEdit,
  describePayment,
} from "@/lib/paymentEdit";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring";

/**
 * Change HOW one recorded payment was paid: method, check / reference number,
 * pay date, bank account. Typical use: the payout was recorded as ACH, but a
 * live check was written instead.
 *
 * It never changes the amount, worker, company or pay period, and it never
 * un-pays the days the payment settled (that is what Void is for). Like Void it
 * runs a dry run first (Review) and only writes on the second click. The check
 * number is typed by the operator and never filled in for them.
 */
export default function EditContractorPaymentDialog({ payment, onClose, onDone }) {
  const { toast } = useToast();
  const [form, setForm] = useState(null); // { method, reference, payDate, bankAccountId, reason }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState(null);

  const ctxQ = useQuery({
    queryKey: ["contractor-payment-edit-context", payment.id],
    queryFn: () => getContractorPaymentEditContext(payment.id),
    staleTime: 0,
    gcTime: 0,
  });
  const ctx = ctxQ.data;

  const banksQ = useQuery({
    queryKey: ["payment-edit-banks", ctx?.llc_id],
    queryFn: () => getBankAccounts(ctx.llc_id),
    enabled: !!ctx?.llc_id,
  });
  const banks = banksQ.data || [];

  // Start the form from what is on file, once.
  useEffect(() => {
    if (ctx?.ok && ctx.editable && !form) {
      setForm({
        method: ctx.method || "check",
        reference: ctx.reference || "",
        payDate: ctx.pay_date || "",
        bankAccountId: ctx.bank_account_id || "",
        reason: "",
      });
    }
  }, [ctx, form]);

  const problem = useMemo(() => (ctx && form ? validateEdit(ctx, form) : null), [ctx, form]);

  function patch(p) {
    setForm((f) => ({ ...f, ...p }));
    setPreview(null);
    setError(null);
  }

  function changeMethod(next) {
    setForm((f) => ({
      ...f,
      method: next,
      // ACH <-> Check clears the number: a trace number must never become a check #.
      reference: referenceAfterMethodChange(f.method, next, f.reference),
    }));
    setPreview(null);
    setError(null);
  }

  const args = () => ({
    method: form.method,
    reference: form.reference.trim(),
    payDate: form.payDate,
    bankAccountId: form.bankAccountId,
    reason: form.reason.trim(),
  });

  async function runDryRun() {
    setBusy(true); setError(null);
    try {
      const res = await editContractorPayment(payment.id, args(), { dryRun: true });
      if (res?.ok) setPreview(res);
      else setError(res?.error || "The change could not be checked.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await editContractorPayment(payment.id, args(), { dryRun: false });
      if (!res?.ok) { setError(res?.error || "The payment could not be changed."); return; }
      toast({
        title: `Payment updated · ${money(res.net_amount)}`,
        description: `${describePayment(res.before)} → ${describePayment(res.after)}`,
      });
      await onDone?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  const blocked = ctx && (!ctx.ok || !ctx.editable);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Edit how this was paid</DialogTitle></DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div className="text-lg font-semibold tabular-nums">{money(payment.net_amount)}</div>
            <div className="text-muted-foreground">
              {payment.worker} · {payment.llcName} · {methodLabel(payment.method)}
              {payment.reference ? ` ${payment.reference}` : ""}
            </div>
          </div>

          {ctxQ.isLoading && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking…
            </div>
          )}
          {ctxQ.error && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              {ctxQ.error.message || String(ctxQ.error)}
            </div>
          )}
          {blocked && (
            <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900">
              {ctx.blocked_reason || ctx.error || "This payment cannot be edited."}
            </div>
          )}

          {form && !blocked && (
            <>
              <div className="rounded-md border border-border p-3 text-xs text-muted-foreground">
                Changes only how it was paid. The amount, the worker, the pay period and the days it
                settled stay exactly as they are. To change those, void the payment and record it again.
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Paid by</Label>
                  <select className={SELECT_CLASS} value={form.method} onChange={(e) => changeMethod(e.target.value)}>
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">{referenceLabelFor(form.method)}</Label>
                  <Input
                    value={form.reference}
                    onChange={(e) => patch({ reference: e.target.value })}
                    placeholder={form.method === "check" ? "Type the check number" : ""}
                    autoComplete="off"
                  />
                </div>
                <div>
                  <Label className="text-xs">Date paid</Label>
                  <Input type="date" value={form.payDate} onChange={(e) => patch({ payDate: e.target.value })} />
                </div>
                <div>
                  <Label className="text-xs">Bank account</Label>
                  <select
                    className={SELECT_CLASS}
                    value={form.bankAccountId}
                    onChange={(e) => patch({ bankAccountId: e.target.value })}
                  >
                    <option value="">{ctx.bank_account_id ? "Keep current" : "None on file"}</option>
                    {banks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.account_name || b.bank_name}{b.last_four ? ` …${b.last_four}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <Label className="text-xs">Reason <span className="text-red-600">*</span></Label>
                <Textarea
                  value={form.reason}
                  onChange={(e) => patch({ reason: e.target.value })}
                  rows={2}
                  placeholder="e.g. Paid by live check instead of ACH"
                />
              </div>

              {preview && (
                <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                  <div className="font-semibold">This will change:</div>
                  <div className="mt-1">
                    {describePayment(preview.before)} → <span className="font-semibold">{describePayment(preview.after)}</span>
                  </div>
                  {preview.before?.pay_date !== preview.after?.pay_date && (
                    <div>Date: {preview.before?.pay_date} → {preview.after?.pay_date}</div>
                  )}
                  {(preview.warnings || []).map((w, i) => (
                    <div key={i} className="mt-2 flex gap-1.5 text-xs text-amber-900">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
                    </div>
                  ))}
                </div>
              )}

              {!preview && problem && form.reason.trim() && (
                <p className="text-xs text-muted-foreground">{problem}</p>
              )}
            </>
          )}

          {error && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          {form && !blocked && (preview ? (
            <Button onClick={save} disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save change
            </Button>
          ) : (
            <Button onClick={runDryRun} disabled={busy || !!problem}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Review
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import {
  getContractorPaymentCorrectionContext,
  correctContractorPaymentAmount,
} from "@/lib/paymentsData";
import { validateCorrection, pickedTotal, describeCorrection } from "@/lib/paymentEdit";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (d) => {
  const [y, m, day] = String(d || "").split("-");
  return y ? `${m}/${day}` : "";
};

/**
 * Correct the AMOUNT of one recorded payment by adding approved, unpaid days
 * (same worker, paying company and pay period) and/or unapplied adjustments to
 * it. It stays ONE payment: the days, the amount, the check and the notes all
 * change together in one transaction. It can only raise an amount, never lower
 * it (that is Void + record again), and it never changes the worker, company,
 * home, period, method, number or date.
 *
 * Like Edit and Void it runs a dry run first (Review) and only writes on the
 * second click. The amount is never typed: the database works it out.
 */
export default function CorrectContractorPaymentDialog({ payment, onClose, onDone }) {
  const { toast } = useToast();
  const [timecardIds, setTimecardIds] = useState([]);
  const [adjustmentIds, setAdjustmentIds] = useState([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState(null);

  const ctxQ = useQuery({
    queryKey: ["contractor-payment-correction-context", payment.id],
    queryFn: () => getContractorPaymentCorrectionContext(payment.id),
    staleTime: 0,
    gcTime: 0,
  });
  const ctx = ctxQ.data;
  const blocked = ctx && (!ctx.ok || !ctx.correctable);
  const form = { timecardIds, adjustmentIds, reason };
  const problem = useMemo(() => (ctx?.correctable ? validateCorrection(ctx, form) : null), [ctx, timecardIds, adjustmentIds, reason]);
  const totals = useMemo(() => pickedTotal(ctx, timecardIds, adjustmentIds), [ctx, timecardIds, adjustmentIds]);

  function toggle(list, setList, id) {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
    setPreview(null);
    setError(null);
  }

  const args = () => ({ timecardIds, adjustmentIds, reason: reason.trim() });

  async function runDryRun() {
    setBusy(true); setError(null);
    try {
      const res = await correctContractorPaymentAmount(payment.id, args(), { dryRun: true });
      if (res?.ok) setPreview(res);
      else setError(res?.error || "The correction could not be checked.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await correctContractorPaymentAmount(payment.id, args(), { dryRun: false });
      if (!res?.ok) { setError(res?.error || "The payment could not be corrected."); return; }
      toast({ title: `Payment corrected · ${money(res.after?.net_amount)}`, description: res.summary });
      await onDone?.(res);
      onClose?.();
    } catch (e) {
      setError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  const timecards = ctx?.timecards || [];
  const adjustments = ctx?.adjustments || [];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Correct amount</DialogTitle></DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div className="text-lg font-semibold tabular-nums">{money(payment.net_amount)}</div>
            <div className="text-muted-foreground">
              {payment.worker} · {payment.llcName}
              {ctx?.period_start ? ` · ${fmtDate(ctx.period_start)}–${fmtDate(ctx.period_end)}` : ""}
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
              {ctx.blocked_reason || ctx.error || "This payment's amount cannot be corrected."}
            </div>
          )}

          {ctx?.correctable && (
            <>
              <div className="rounded-md border border-border p-3 text-xs text-muted-foreground">
                Adds approved days or adjustments to this same payment, so it stays one payment and the
                check amount follows. It can only raise the amount. To lower a payment, void it and
                record it again.
              </div>

              <div>
                <Label className="text-xs">Approved days not yet paid ({fmtDate(ctx.period_start)}–{fmtDate(ctx.period_end)})</Label>
                {timecards.length === 0 ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    None. There is no approved, unpaid day for this worker in this pay period under this company.
                  </p>
                ) : (
                  <div className="mt-1 space-y-1">
                    {timecards.map((t) => (
                      <label key={t.id} className="flex items-center gap-2 rounded-md border border-border p-2 text-sm">
                        <Checkbox
                          checked={timecardIds.includes(t.id)}
                          disabled={!t.addable}
                          onCheckedChange={() => toggle(timecardIds, setTimecardIds, t.id)}
                        />
                        <span className="flex-1">{fmtDate(t.work_date)} · {t.home}</span>
                        <span className="tabular-nums">{t.addable ? money(t.amount) : "no pay rate"}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {adjustments.length > 0 && (
                <div>
                  <Label className="text-xs">Adjustments not yet applied</Label>
                  <div className="mt-1 space-y-1">
                    {adjustments.map((a) => (
                      <label key={a.id} className="flex items-center gap-2 rounded-md border border-border p-2 text-sm">
                        <Checkbox
                          checked={adjustmentIds.includes(a.id)}
                          onCheckedChange={() => toggle(adjustmentIds, setAdjustmentIds, a.id)}
                        />
                        <span className="flex-1">{a.description}</span>
                        <span className="tabular-nums">{money(a.signed_amount)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <Label className="text-xs">Reason <span className="text-red-600">*</span></Label>
                <Textarea
                  value={reason}
                  onChange={(e) => { setReason(e.target.value); setPreview(null); setError(null); }}
                  rows={2}
                  placeholder="e.g. Time report approved after the payment was recorded; the bank ACH includes it"
                />
              </div>

              {preview && (
                <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                  <div className="font-semibold">This will change:</div>
                  <div className="mt-1 font-semibold">{describeCorrection(preview)}</div>
                  <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                    {(preview.added_timecards || []).map((t) => (
                      <li key={t.id}>Adds {fmtDate(t.work_date)} · {t.home} · {money(t.amount)}</li>
                    ))}
                    {(preview.added_adjustment_lines || []).map((a) => (
                      <li key={a.id}>Adds adjustment "{a.description}" · {money(a.signed_amount)}</li>
                    ))}
                    <li>The check for this payment changes to {money(preview.after?.net_amount)} too.</li>
                  </ul>
                  {(preview.warnings || []).map((w, i) => (
                    <div key={i} className="mt-2 flex gap-1.5 text-xs text-amber-900">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
                    </div>
                  ))}
                </div>
              )}

              {!preview && (timecardIds.length > 0 || adjustmentIds.length > 0) && (
                <p className="text-xs text-muted-foreground">
                  Adds {money(totals.total)} to this payment.{problem && reason.trim() ? ` ${problem}` : ""}
                </p>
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
          {ctx?.correctable && (preview ? (
            <Button onClick={save} disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save correction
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

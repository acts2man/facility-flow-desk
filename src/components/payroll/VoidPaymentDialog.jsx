import React, { useState } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { voidPayoutRunPayment, reissuePayoutRunPayment } from "@/lib/payoutRunsData";
import { PAYMENT_METHODS, paymentMethodLabel, defaultMethodForEntry } from "@/lib/payoutRunState";
import { methodConfig, validateMarkPaid } from "@/lib/payoutRun";
import { todayLA } from "@/lib/dateLA";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Void a recorded payout, or void it and write a replacement.
 *
 * VOID cascades. The database trigger carries it to the check_register row and
 * the contractor_payment ledger row, so a void issued here and a void typed
 * straight into /check-register behave identically — there is no "UI-only" void
 * that leaves the register saying money went out.
 *
 * REISSUE never edits a voided row back to life. It voids both sides and writes
 * a NEW entry that points back through reissued_from_entry_id, so the year-end
 * summary still sees exactly one live payout for the period.
 */
export default function VoidPaymentDialog({ row, mode, companyName, onClose, onDone }) {
  const { toast } = useToast();
  const reissue = mode === "reissue";

  const [reason, setReason] = useState("");
  const [method, setMethod] = useState(() => defaultMethodForEntry(row) || "");
  const [reference, setReference] = useState("");
  const [paidDate, setPaidDate] = useState(() => todayLA());
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const refLabel = methodConfig(method).referenceLabel;
  const methodError = reissue ? validateMarkPaid({ method, reference }) : null;
  const canSave = reason.trim().length > 0 && !methodError && !submitting;

  async function handleSave() {
    if (!canSave) return;
    setSubmitting(true);
    try {
      if (reissue) {
        const result = await reissuePayoutRunPayment({
          entryId: row.entry_id,
          reason: reason.trim(),
          method,
          reference: reference.trim(),
          paidDate,
          bankAccountId: row.bank_account_id || null,
          note: note.trim(),
        });
        toast({
          title: `Reissued ${row.staff_name}'s payout`,
          description: `The earlier payment and its register row are voided. New reference ${result?.check_number || "—"}.`,
        });
      } else {
        await voidPayoutRunPayment({ entryId: row.entry_id, reason: reason.trim() });
        toast({
          title: `Voided ${row.staff_name}'s payout`,
          description: "The check-register row and the 1099 ledger row were voided with it.",
        });
      }
      await onDone?.();
    } catch (err) {
      toast({
        title: reissue ? "Couldn't reissue that payout" : "Couldn't void that payout",
        description: err?.message || String(err),
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {reissue ? "Reissue payout" : "Void payout"} · {row.staff_name}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <div className="font-semibold">{companyName} · {money(row.net_disbursement)}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              Currently {paymentMethodLabel(row.payment_method)}
              {row.paid_date ? ` on ${row.paid_date}` : ""}
              {row.payment_reference ? ` · ${row.payment_reference}` : ""}
            </div>
          </div>

          <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5" /> This voids the bank record too
            </div>
            <p className="mt-1">
              The check-register row and the 1099 ledger row are voided along with this
              payout{reissue ? ", and a replacement pair is written" : ""}. Voided payouts
              drop out of the year-end payout summary.
            </p>
          </div>

          <div>
            <Label className="text-xs">Reason <span className="text-red-600">*</span></Label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Lost in the mail, wrong amount, wrong account…"
            />
            {reason.trim().length === 0 && (
              <p className="mt-1 text-xs text-muted-foreground">A void needs a reason — it is carried onto both records.</p>
            )}
          </div>

          {reissue && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">New method</Label>
                  <Select value={method} onValueChange={setMethod}>
                    <SelectTrigger><SelectValue placeholder="Choose a method" /></SelectTrigger>
                    <SelectContent>
                      {PAYMENT_METHODS.map((m) => (
                        <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Date paid</Label>
                  <Input type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
                </div>
              </div>
              <div>
                <Label className="text-xs">{refLabel}</Label>
                <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={refLabel} />
                {methodError && <p className="mt-1 text-xs text-red-600">{methodError}</p>}
              </div>
              <div>
                <Label className="text-xs">Note (optional)</Label>
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button variant={reissue ? "default" : "destructive"} onClick={handleSave} disabled={!canSave}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {reissue ? "Void and reissue" : "Void payout"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

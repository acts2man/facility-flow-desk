import React, { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { RETURN_REASONS, RETURNED_CHECK_FEE, recordReturnedPayment } from "@/lib/returnedPayment";

const money = (n) => `$${Number(n || 0).toFixed(2)}`;

/**
 * Payment returned (TKT-01068): one step for a bounced check. Reverses the payment (and any rows it was cascaded
 * into), adds the returned-check fee to the same invoice once, and queues the updated invoice to resend. The $100
 * late fee is NOT charged here: the daily late-fee job adds it once the reopened invoice is past its grace period.
 */
export default function ReturnedPaymentDialog({ payment, onOpenChange }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({});
  const [preview, setPreview] = useState(null);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setPreview(null); };

  useEffect(() => {
    if (payment) {
      setForm({ returnDate: todayLA(), reasonCode: "nsf", note: "", chargeFee: !!payment.invoice_id, queueResend: true });
      setPreview(null);
    }
  }, [payment]);

  const args = { paymentId: payment?.id, ...form };
  const previewMutation = useMutation({
    mutationFn: () => recordReturnedPayment({ ...args, dryRun: true }),
    onSuccess: setPreview,
    onError: (err) => toast({ title: "Can't record it", description: err.message, variant: "destructive" }),
  });
  const saveMutation = useMutation({
    mutationFn: () => recordReturnedPayment({ ...args, dryRun: false }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["invoice-line-items"] });
      toast({
        title: "Payment recorded as returned",
        description: `${money(data?.amount)} reversed${data?.fee ? `, ${money(data.fee)} fee added` : ""}${data?.resend_queued ? ", invoice queued to resend" : ""}.`,
      });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Not saved", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={!!payment} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Payment returned</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            {money(payment?.amount)} {payment?.method || ""}{payment?.reference_number ? ` #${payment.reference_number}` : ""}. The payment is reversed and shows on the statement as returned. The bank deposit stays matched. When the bank's returned-item line comes in, use Returned deposit on it in Expense Coding (it links to this return and codes the line to 985).
          </p>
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
            <Label>Note (optional)</Label>
            <Textarea rows={2} maxLength={500} value={form.note || ""} onChange={(e) => set("note", e.target.value)} />
          </div>
          <label className="flex items-center gap-2">
            <Checkbox checked={!!form.chargeFee} disabled={!payment?.invoice_id} onCheckedChange={(v) => set("chargeFee", !!v)} />
            Add the {money(RETURNED_CHECK_FEE)} returned-check fee to this invoice
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={!!form.queueResend} onCheckedChange={(v) => set("queueResend", !!v)} />
            Resend the updated invoice to the resident / responsible party
          </label>
          {preview && (
            <div className="rounded-md border bg-muted/40 p-3 space-y-1">
              {(preview.invoices || []).map((i) => (
                <p key={i.invoice_id}>Invoice {i.number || "—"}: balance {money(i.balance_before)} → <b>{money(i.balance_after)}</b>{preview.fee && i.number === preview.fee_invoice ? ` + ${money(preview.fee)} fee` : ""}</p>
              ))}
              {preview.rows_reversed > 1 && <p className="text-muted-foreground">This check was spread over {preview.rows_reversed} invoices; all of them are reversed.</p>}
              <p className="text-muted-foreground">
                {preview.late_fee_already_applied
                  ? "The $100 late fee is already on this invoice; it is not charged again."
                  : "The $100 late fee is not added here. The daily late-fee job adds it if the invoice is past its grace period."}
              </p>
              {(preview.warnings || []).map((w) => <p key={w} className="text-amber-700">{w} Consider leaving the fee off.</p>)}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {!preview ? (
            <Button disabled={!form.returnDate || previewMutation.isPending} onClick={() => previewMutation.mutate()}>
              {previewMutation.isPending ? "Checking…" : "Preview"}
            </Button>
          ) : (
            <Button variant="destructive" disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              {saveMutation.isPending ? "Saving…" : "Record returned payment"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

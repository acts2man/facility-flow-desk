import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { REFUND_METHODS, heldCashByLlc, refundFormError } from "@/lib/cashRefund";
import { refundCashOnAccount } from "@/lib/cashRefundApi";

/**
 * Refund Cash on Account (TKT-01057). Records the refund check AND takes the money off the resident's cash on
 * account in one step, oldest payments first. The database previews first (dry run) and repeats every rule; voiding
 * the refund check in the Check Register puts the money back on account.
 */
export default function RefundCashDialog({ open, onOpenChange, residentId, heldPayments = [] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const pools = useMemo(() => heldCashByLlc(heldPayments), [heldPayments]);
  const [form, setForm] = useState({});
  const [preview, setPreview] = useState(null);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setPreview(null); };

  useEffect(() => {
    if (open) {
      setForm({ llcId: pools[0]?.llc_id || "", amount: "", bankAccountId: "", checkNumber: "", checkDate: todayLA(), method: "live_check", note: "" });
      setPreview(null);
    }
  }, [open]);

  const { data: banks = [] } = useQuery({
    queryKey: ["bank-accounts-for-refund"],
    queryFn: () => base44.entities.BankAccount.list("account_name", 500),
    enabled: open,
  });
  const llcBanks = useMemo(
    () => banks.filter((b) => b.llc_id === form.llcId && b.active !== false),
    [banks, form.llcId]
  );
  useEffect(() => {
    if (llcBanks.length === 1 && !form.bankAccountId) setForm((f) => ({ ...f, bankAccountId: llcBanks[0].id }));
  }, [llcBanks, form.bankAccountId]);

  const maxAmount = pools.find((p) => p.llc_id === form.llcId)?.amount || 0;
  const formError = refundFormError({ ...form, maxAmount });
  const args = { residentId, ...form };

  const previewMutation = useMutation({
    mutationFn: () => refundCashOnAccount({ ...args, dryRun: true }),
    onSuccess: (data) => setPreview(data),
    onError: (err) => toast({ title: "Can't refund", description: err.message, variant: "destructive" }),
  });
  const saveMutation = useMutation({
    mutationFn: () => refundCashOnAccount({ ...args, dryRun: false }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      qc.invalidateQueries({ queryKey: ["check-register"] });
      qc.invalidateQueries({ queryKey: ["billing-audit-log"] });
      toast({ title: "Refund recorded", description: `$${Number(data?.amount || 0).toFixed(2)} refunded. Cash on account is now $${Number(data?.held_after || 0).toFixed(2)}.` });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Refund not saved", description: err.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Refund Cash on Account</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          {pools.length === 0 ? (
            <p className="text-muted-foreground">There is no cash on account to refund.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Company paying the refund</Label>
                  <Select value={form.llcId || ""} onValueChange={(v) => { set("llcId", v); set("bankAccountId", ""); }}>
                    <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                    <SelectContent>
                      {pools.map((p) => (
                        <SelectItem key={p.llc_id} value={p.llc_id}>{p.llc_id} · ${p.amount.toFixed(2)} on account</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Amount (up to ${maxAmount.toFixed(2)})</Label>
                  <Input type="number" min="0" step="0.01" value={form.amount || ""} onChange={(e) => set("amount", e.target.value)} />
                </div>
                <div>
                  <Label>Paid from bank account</Label>
                  <Select value={form.bankAccountId || ""} onValueChange={(v) => set("bankAccountId", v)}>
                    <SelectTrigger><SelectValue placeholder={llcBanks.length ? "Choose" : "No account for this company"} /></SelectTrigger>
                    <SelectContent>
                      {llcBanks.map((b) => (
                        <SelectItem key={b.id} value={b.id}>{b.account_name || b.bank_name}{b.last_four ? ` ••${b.last_four}` : ""}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>How it was paid</Label>
                  <Select value={form.method || ""} onValueChange={(v) => set("method", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {REFUND_METHODS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Check / reference #</Label>
                  <Input value={form.checkNumber || ""} onChange={(e) => set("checkNumber", e.target.value)} />
                </div>
                <div>
                  <Label>Date</Label>
                  <Input type="date" value={form.checkDate || ""} onChange={(e) => set("checkDate", e.target.value)} />
                </div>
              </div>
              <div>
                <Label>Note (optional)</Label>
                <Textarea rows={2} maxLength={500} value={form.note || ""} onChange={(e) => set("note", e.target.value)} />
              </div>
              {formError && form.amount !== "" && <p className="text-amber-700">{formError}</p>}
              {preview && (
                <div className="rounded-md border bg-muted/40 p-3 space-y-1">
                  <p>Refund <b>${Number(preview.amount).toFixed(2)}</b> to {preview.resident || "the resident"}.</p>
                  <p>Cash on account: ${Number(preview.held_before).toFixed(2)} → <b>${Number(preview.held_after).toFixed(2)}</b></p>
                  <p className="text-muted-foreground">Uses {preview.payments?.length || 0} payment(s), oldest first. A refund check is added to the Check Register; voiding it puts the money back on account.</p>
                </div>
              )}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {!preview ? (
            <Button disabled={!!formError || previewMutation.isPending} onClick={() => previewMutation.mutate()}>
              {previewMutation.isPending ? "Checking…" : "Preview refund"}
            </Button>
          ) : (
            <Button disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              {saveMutation.isPending ? "Saving…" : "Record refund"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

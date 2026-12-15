import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, Mail } from "lucide-react";
import { format, parseISO } from "date-fns";
import { todayLA } from "@/lib/dateLA";
import { resolveCurrentActor, displayActor } from "@/lib/billingAudit";
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { overdueWarningMessages } from "@/lib/overdueReminder";
import { useCollectionCaseInvoices } from "@/hooks/useCollectionCaseInvoices";

/**
 * SendReminderDialog — send an OVERDUE REMINDER for the invoices behind a case
 * to the payer, and log that we did.
 *
 * IT DOES NOT RE-SEND THE INVOICE. It calls the SAME audited sender the invoice
 * screens use — `resendInvoice` with `overdueReminder: true`, which routes to
 * the send-invoices edge function in its overdue-reminder mode (reminder-only:
 * the invoice's delivery status, attempts, delivered_at and resend_id are left
 * exactly as they were; the email says the invoice is N days past due and has
 * no late-fee text; a copy is attached). It never sends confirm_resend or
 * force_real. Consequences that matter and are surfaced in the UI:
 *   - the send respects app_config.email_sandbox exactly like every other send
 *     path, so while the sandbox is on the reminder goes to bookkeeping, NOT
 *     the payer;
 *   - an invoice that was never emailed is refused (422), and the server refuses
 *     with a plain reason any invoice that is not past due, has no balance, is
 *     paid / void / deleted, or already had an email go out today. Those reasons
 *     are shown in the "These did not send" box.
 * Building a second outbound mail path here would put invoice delivery in two
 * places; there is exactly one, and this is a caller of it.
 *
 * The effort note below deliberately keeps its "Invoice reminder resent" prefix:
 * src/lib/collectionsReview.js (isResendEffort) recognises it so that a
 * reminder never counts as a recovery effort. Do not reword the prefix.
 *
 * After the sends, ONE collection_effort is logged for the case (method
 * 'email') naming the invoices that went out, so the cadence advances — a
 * reminder that leaves no trace is a reminder the ladder will ask for again
 * tomorrow.
 */
export default function SendReminderDialog({
  open,
  onOpenChange,
  collectionCase,
  residentName,
  onSent,
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();

  const { data: invoices = [], isLoading } = useCollectionCaseInvoices(
    open ? collectionCase?.id : null,
    "in_collections"
  );

  const [selected, setSelected] = useState({});
  const [followUpDate, setFollowUpDate] = useState("");
  const [submitError, setSubmitError] = useState(null);
  const [results, setResults] = useState(null);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setResults(null);
    setFollowUpDate("");
  }, [open]);

  // Default to every overdue invoice on the case — that is what a reminder is.
  useEffect(() => {
    if (!open) return;
    setSelected(Object.fromEntries(invoices.map((i) => [i.invoice_id, true])));
  }, [open, invoices]);

  const chosen = useMemo(
    () => invoices.filter((i) => selected[i.invoice_id]),
    [invoices, selected]
  );

  const mutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);
      if (chosen.length === 0) throw new Error("Pick at least one invoice to remind.");

      const sent = [];
      const failed = [];
      // Sent, but a person needs to look (the invoice record could not be reset,
      // or the delivery log could not be written). Not a failure, not plain success.
      const warned = [];
      let sandboxed = false;

      for (const inv of chosen) {
        const res = await base44.functions.invoke("resendInvoice", {
          invoice_id: inv.invoice_id,
          overdueReminder: true,
        });
        if (res?.data?.success) {
          sent.push(inv);
          if (res.data.sandbox) sandboxed = true;
          for (const message of overdueWarningMessages(res.data.warnings)) {
            warned.push({ number: inv.number || "Draft", message });
          }
        } else {
          failed.push({ number: inv.number || "Draft", reason: String(res?.data?.error || "send failed") });
        }
      }

      // Only log an effort if something actually went out. Logging a contact for
      // a send that failed would advance the cadence on a reminder the payer
      // never received.
      if (sent.length > 0) {
        const actor = await resolveCurrentActor(base44);
        const numbers = sent.map((i) => i.number || "Draft").join(", ");
        const resp = await base44.functions.invoke("logCollectionEffort", {
          collection_case_id: collectionCase.id,
          contact_method: "email",
          // A resend is recorded on the account but is not a collection attempt:
          // it does not move the follow-up date or close the queue item.
          outcome: "reminder_resent",
          notes: `Invoice reminder resent: ${numbers}.${sandboxed ? " Email sandbox was ON — delivered to bookkeeping, not the payer." : ""}`,
          follow_up_date: followUpDate || undefined,
          performed_by: displayActor(actor),
          contact_date: today,
          dry_run: false,
        });
        resolveLoggedEffort(resp);
      }

      return { sent, failed, warned, sandboxed };
    },
    onSuccess: ({ sent, failed, warned, sandboxed }) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      setResults({ sent, failed, warned, sandboxed });

      if (failed.length > 0) {
        toast({
          title: `${sent.length} of ${sent.length + failed.length} reminders sent`,
          description: "See the dialog for what failed.",
          variant: "destructive",
        });
        return;
      }
      if (warned.length > 0) {
        // The email went out, so the case is updated, but the dialog stays open:
        // plain success would hide a record a person has to fix.
        toast({
          title: `${sent.length === 1 ? "Reminder" : `${sent.length} reminders`} sent, but needs attention`,
          description: "See the dialog for what to do.",
          variant: "destructive",
        });
        onSent?.({ sent, failed });
        return;
      }
      toast({
        title: sent.length === 1 ? "Reminder sent" : `${sent.length} reminders sent`,
        description:
          (sandboxed ? "Email sandbox is on — sent to bookkeeping, not the payer. " : "") +
          "A resend is not a collection attempt, so the item stays on your list until you reach out.",
      });
      onSent?.({ sent, failed });
      onOpenChange(false);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  const fmtDate = (v) => {
    if (!v) return null;
    try { return format(parseISO(v), "MMM d, yyyy"); } catch { return String(v); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Send reminder{residentName ? ` — ${residentName}` : ""}</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <p className="text-xs text-muted-foreground">
            Sends an overdue reminder for each selected invoice, with a copy of the invoice
            attached. It does not re-send the invoice itself or change its delivery status.
            An invoice that was never emailed, is not past due, has no balance, or already had
            an email go out today is not sent, and the reason is shown here.
          </p>

          {isLoading ? (
            <p className="text-sm text-muted-foreground py-3">Loading invoices…</p>
          ) : invoices.length === 0 ? (
            <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
              Nothing past due on this case — there is no invoice to remind about.
            </div>
          ) : (
            <div className="space-y-1.5">
              {invoices.map((inv) => (
                <label
                  key={inv.invoice_id}
                  className="flex items-center gap-3 rounded-md border px-3 py-2 text-sm cursor-pointer hover:bg-muted/30"
                >
                  <Checkbox
                    checked={!!selected[inv.invoice_id]}
                    onCheckedChange={(v) =>
                      setSelected((s) => ({ ...s, [inv.invoice_id]: v === true }))
                    }
                  />
                  <span className="flex-1 min-w-0">
                    <span className="font-medium">{inv.number || "Draft"}</span>
                    <span className="block text-xs text-muted-foreground">
                      {inv.payer_name}
                      {fmtDate(inv.collections_due_date) ? ` · due ${fmtDate(inv.collections_due_date)}` : ""}
                      {(inv.days_overdue ?? 0) > 0 ? ` · ${inv.days_overdue}d overdue` : ""}
                    </span>
                  </span>
                  <span className="text-sm font-semibold shrink-0">
                    ${(Number(inv.balance) || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  </span>
                </label>
              ))}
            </div>
          )}

          <div>
            <Label className="text-sm">Next follow-up (optional)</Label>
            <Input
              type="date"
              className="mt-1 w-48"
              min={today}
              value={followUpDate}
              onChange={(e) => setFollowUpDate(e.target.value)}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Leave blank to let the cadence ladder pick the next contact date.
            </p>
          </div>

          {results?.warned?.length > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-1">
              <p className="font-medium">Sent, but needs your attention:</p>
              <ul className="list-disc pl-5 text-xs space-y-0.5">
                {results.warned.map((w, i) => (
                  <li key={`${w.number}-${i}`}>{w.number} — {w.message}</li>
                ))}
              </ul>
            </div>
          )}

          {results?.failed?.length > 0 && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 space-y-1">
              <p className="font-medium">These did not send:</p>
              <ul className="list-disc pl-5 text-xs space-y-0.5">
                {results.failed.map((f, i) => (
                  <li key={`${f.number}-${i}`}>{f.number} — {f.reason}</li>
                ))}
              </ul>
            </div>
          )}

          {submitError && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => mutation.mutate()}
            disabled={chosen.length === 0 || mutation.isPending}
          >
            <Mail className="w-3.5 h-3.5 mr-1.5" />
            {mutation.isPending ? "Sending…" : `Send ${chosen.length || ""}`.trim()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useMutation, useQueryClient, useQueries } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, Mail, Info } from "lucide-react";
import { format, parseISO } from "date-fns";
import { todayLA } from "@/lib/dateLA";
import { resolveCurrentActor, displayActor } from "@/lib/billingAudit";
import { resolveLoggedEffort } from "@/lib/collectionEffort";
import { overdueWarningMessages } from "@/lib/overdueReminder";
import { collectionCaseInvoicesQueryKey } from "@/hooks/useCollectionCaseInvoices";

/**
 * SendGroupReminderDialog — send overdue reminders to ONE recipient about
 * everything they owe today, in one action.
 *
 * WHAT "IN ONE ACTION" HONESTLY MEANS
 * The accountant performs one action instead of opening six rows and
 * hand-copying the same message six times. It is NOT one email message: the
 * only audited outbound path in this app, `send-invoices` (reached through
 * `resendInvoice`), sends one email per invoice, each carrying its own PDF.
 * Collapsing six invoices into a single digest message would need a new edge
 * function, and inventing a second mail path here would put invoice delivery in
 * two places. So the dialog states the real message count before sending and
 * the button counts messages, not recipients. Do not relabel it "send one
 * email" without building that digest first.
 *
 * It is the SAME sender and the SAME mode as the per-case dialog
 * (`resendInvoice` with `overdueReminder: true`: reminder-only, the invoice's
 * delivery state is left exactly as it was, overdue wording, no late-fee text,
 * never confirm_resend or force_real), with the same consequences, all
 * surfaced here:
 *   - `app_config.email_sandbox` is respected, so while the sandbox is on the
 *     mail goes to bookkeeping, NOT the payer;
 *   - an invoice never emailed before is refused (422) rather than quietly
 *     first-sent from a collections screen;
 *   - the server refuses, with a plain reason shown in "These did not send",
 *     any invoice that is not past due, has no balance, is paid / void /
 *     deleted, or already had an email go out today.
 *
 * The effort note below keeps its "Invoice reminder resent" prefix on purpose:
 * collectionsReview.js (isResendEffort) matches it. Do not reword the prefix.
 *
 * ONE collection_effort is logged per CASE that actually sent — a reminder that
 * leaves no trace is one the ladder asks for again tomorrow — and only for
 * cases whose sends succeeded.
 */

function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d, yyyy"); } catch { return String(v); }
}

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function SendGroupReminderDialog({ open, onOpenChange, group, onSent }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();

  const caseIds = useMemo(() => (open && group ? group.caseIds || [] : []), [open, group]);

  // The invoices behind every case in the group, from the same RPC the case
  // detail pane uses — the authority on what constitutes the case.
  const invoiceQueries = useQueries({
    queries: caseIds.map((caseId) => ({
      queryKey: collectionCaseInvoicesQueryKey(caseId, "in_collections"),
      queryFn: async () => {
        const { data, error } = await supabase.rpc("get_collection_case_invoices", {
          p_case_id: caseId,
          p_scope: "in_collections",
        });
        if (error) throw error;
        return data || [];
      },
      enabled: open && !!caseId,
      staleTime: 30_000,
    })),
  });

  const isLoading = invoiceQueries.some((q) => q.isLoading);

  /**
   * Every invoice in the group, tagged with the case AND the resident it
   * belongs to. `get_collection_case_invoices` returns no resident name — with
   * several residents behind one recipient, an unlabelled invoice list is
   * unreadable, so the name comes off the worklist item for that case.
   *
   * Computed plainly rather than memoised: `useQueries` hands back a NEW array
   * every render, so a useMemo keyed on it would produce a new `invoices`
   * reference every render, and the "select everything by default" effect below
   * would set state on every render — an infinite loop. The effect is keyed on
   * a stable id string instead.
   */
  const residentByCase = useMemo(() => {
    const map = {};
    for (const it of group?.items || []) {
      if (it.caseId && it.residentName) map[it.caseId] = it.residentName;
    }
    return map;
  }, [group]);

  const invoices = [];
  caseIds.forEach((caseId, idx) => {
    for (const inv of invoiceQueries[idx]?.data || []) {
      invoices.push({ ...inv, case_id: caseId, resident_name: residentByCase[caseId] || null });
    }
  });
  const invoiceKey = invoices.map((i) => i.invoice_id).join(",");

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

  // Default to everything the group owes — that is what a reminder to this
  // recipient is. Keyed on the invoice ids, NOT on the array: see above.
  useEffect(() => {
    if (!open) return;
    setSelected(
      Object.fromEntries(invoiceKey ? invoiceKey.split(",").map((id) => [id, true]) : [])
    );
  }, [open, invoiceKey]);

  const chosen = invoices.filter((i) => selected[i.invoice_id]);
  const chosenTotal = chosen.reduce((s, i) => s + (Number(i.balance) || 0), 0);

  /** Residents in the group, in one line, so the operator sees who this covers. */
  const residentLine = (group?.residentNames || []).join(", ");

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
          failed.push({
            key: inv.invoice_id,
            number: inv.number || "Draft",
            reason: String(res?.data?.error || "send failed"),
          });
        }
      }

      // One effort per CASE that actually sent something. A case whose every
      // send failed gets no effort, so the ladder still asks for it tomorrow.
      const sentByCase = new Map();
      for (const inv of sent) {
        if (!sentByCase.has(inv.case_id)) sentByCase.set(inv.case_id, []);
        sentByCase.get(inv.case_id).push(inv);
      }

      const actor = await resolveCurrentActor(base44);
      const performedBy = displayActor(actor);
      const loggedCaseIds = [];

      for (const [caseId, invs] of sentByCase.entries()) {
        const numbers = invs.map((i) => i.number || "Draft").join(", ");
        try {
          const resp = await base44.functions.invoke("logCollectionEffort", {
            collection_case_id: caseId,
            contact_method: "email",
            // Recorded, but not a collection attempt (see SendReminderDialog).
            outcome: "reminder_resent",
            notes:
              `Invoice reminder resent to ${group.recipientEmail} as part of a recipient batch: ${numbers}.` +
              (sandboxed ? " Email sandbox was ON — delivered to bookkeeping, not the payer." : ""),
            follow_up_date: followUpDate || undefined,
            performed_by: performedBy,
            contact_date: today,
            dry_run: false,
          });
          resolveLoggedEffort(resp);
          loggedCaseIds.push(caseId);
        } catch (err) {
          failed.push({
            key: `effort:${caseId}`,
            number: "Contact log",
            reason: `Sent, but the contact note failed: ${err?.message || String(err)}`,
          });
        }
      }

      return { sent, failed, warned, sandboxed, loggedCaseIds };
    },
    onSuccess: ({ sent, failed, warned, sandboxed, loggedCaseIds }) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      qc.invalidateQueries({ queryKey: ["collections-worklist"] });
      setResults({ sent, failed, warned, sandboxed });

      if (failed.length > 0) {
        toast({
          title: `${sent.length} of ${sent.length + failed.length} sent`,
          description: "See the dialog for what failed.",
          variant: "destructive",
        });
        // Still close out what DID land, so the operator does not redo it.
        onSent?.({ sent, failed, loggedCaseIds });
        return;
      }

      if (warned.length > 0) {
        // The email went out, so the cases are updated, but the dialog stays open:
        // plain success would hide a record a person has to fix.
        toast({
          title: `${sent.length} reminder${sent.length === 1 ? "" : "s"} sent, but needs attention`,
          description: "See the dialog for what to do.",
          variant: "destructive",
        });
        onSent?.({ sent, failed, loggedCaseIds });
        return;
      }

      toast({
        title: `${sent.length} reminder${sent.length === 1 ? "" : "s"} sent to ${group.recipientEmail}`,
        description:
          (sandboxed ? "Email sandbox is on — sent to bookkeeping, not the payer. " : "") +
          "A resend is not a collection attempt, so these items stay on your list until you reach out.",
      });
      onSent?.({ sent, failed, loggedCaseIds });
      onOpenChange(false);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  if (!group) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Email {group.recipientEmail}</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {/* Scope — who this covers, read-only. */}
          <div className="rounded-md border bg-muted/30 p-3 space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Recipient
            </p>
            <p className="text-sm font-medium break-all">{group.recipientEmail}</p>
            <p className="text-xs text-muted-foreground">
              {group.itemCount} item{group.itemCount === 1 ? "" : "s"} · {money(group.totalAmount)} ·{" "}
              {group.caseIds.length} case{group.caseIds.length === 1 ? "" : "s"}
            </p>
            {residentLine && <p className="text-xs text-muted-foreground">{residentLine}</p>}
            {group.llcNames.length > 1 && (
              <p className="text-xs text-muted-foreground">
                Across {group.llcNames.length} LLCs: {group.llcNames.join(", ")}
              </p>
            )}
          </div>

          {/* The message count, said plainly BEFORE the send. */}
          <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-2.5 text-xs text-blue-900">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              This sends <strong>{chosen.length} separate overdue-reminder email{chosen.length === 1 ? "" : "s"}</strong> to{" "}
              {group.recipientEmail} — the invoice sender attaches one PDF per invoice, so one
              message per invoice. It is one action for you, not one message for them. It does not
              re-send the invoice itself or change its delivery status. An invoice that was never
              emailed, is not past due, has no balance, or already had an email go out today is not
              sent (the reason is shown after), and while the email sandbox is on the mail goes to
              bookkeeping, not the payer.
            </span>
          </div>

          {isLoading ? (
            <p className="text-sm text-muted-foreground py-3">Loading invoices…</p>
          ) : invoices.length === 0 ? (
            <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
              Nothing past due on these cases — there is no invoice to remind about.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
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
                    <span className="block text-xs text-muted-foreground truncate">
                      {inv.resident_name ? `${inv.resident_name} · ` : ""}
                      {inv.payer_name}
                      {fmtDate(inv.collections_due_date) ? ` · due ${fmtDate(inv.collections_due_date)}` : ""}
                      {(inv.days_overdue ?? 0) > 0 ? ` · ${inv.days_overdue}d overdue` : ""}
                    </span>
                  </span>
                  <span className="text-sm font-semibold shrink-0">{money(inv.balance)}</span>
                </label>
              ))}
            </div>
          )}

          {chosen.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {chosen.length} selected · {money(chosenTotal)}
            </p>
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
              Applied to every case that sends. Leave blank to let the cadence ladder pick the next
              contact date.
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
                {results.failed.map((f) => (
                  <li key={f.key}>{f.number} — {f.reason}</li>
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
          <Button onClick={() => mutation.mutate()} disabled={chosen.length === 0 || mutation.isPending}>
            <Mail className="w-3.5 h-3.5 mr-1.5" />
            {mutation.isPending
              ? `Sending… (${chosen.length})`
              : `Send ${chosen.length} email${chosen.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

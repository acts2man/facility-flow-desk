import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQueries, useMutation, useQueryClient } from "@tanstack/react-query";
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
import { collectionCaseInvoicesQueryKey } from "@/hooks/useCollectionCaseInvoices";

/**
 * GroupReminderDialog — resend every overdue invoice a RECIPIENT is holding,
 * from one place.
 *
 * ⚠️ THE ACTION IS ONE, THE MESSAGES ARE MANY — AND THE DIALOG SAYS SO.
 * The only audited outbound path in this app is `send-invoices`, reached through
 * `resendInvoice`, and it sends ONE EMAIL PER INVOICE, each carrying its own
 * PDF. It has no digest mode. A genuine single message to a payer holding six
 * invoices would need a new edge function; building a second mail path here
 * instead would put invoice delivery in two places, which is how delivery
 * status and sandbox handling drift apart. So this is one action for the
 * accountant, not one message for the payer, and the confirm button counts
 * messages rather than pretending otherwise.
 *
 * It is the SAME sender `SendReminderDialog` calls, so both of its existing
 * consequences still hold and are surfaced here:
 *   - `app_config.email_sandbox` is respected — while the sandbox is on the
 *     mail goes to bookkeeping, NOT the payer;
 *   - `require_prior_send: true` refuses an invoice that was never emailed in
 *     the first place, rather than quietly first-sending it from a collections
 *     screen.
 *
 * ONE `collection_effort` IS LOGGED PER CASE THAT ACTUALLY SENT. A case whose
 * sends all failed gets no effort and stays on today's list — logging a contact
 * for a reminder the payer never received would advance the cadence on nothing.
 */

const money = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d, yyyy"); } catch { return String(v); }
}

export default function GroupReminderDialog({ open, onOpenChange, group, onSent }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todayLA();

  const [selected, setSelected] = useState({});
  const [followUpDate, setFollowUpDate] = useState("");
  const [submitError, setSubmitError] = useState(null);
  const [results, setResults] = useState(null);

  // The cases behind this recipient's items, with the resident each one is for.
  // `get_collection_case_invoices` does not return a resident name, so a
  // multi-resident group's invoice list would otherwise be unlabelled — the name
  // comes off the worklist item that put the case on today's list.
  const caseEntries = useMemo(() => {
    if (!open || !group) return [];
    const seen = new Map();
    for (const item of group.items || []) {
      if (!item.caseId || seen.has(item.caseId)) continue;
      seen.set(item.caseId, { caseId: item.caseId, residentName: item.residentName });
    }
    return Array.from(seen.values());
  }, [open, group]);

  const invoiceQueries = useQueries({
    queries: caseEntries.map((entry) => ({
      queryKey: collectionCaseInvoicesQueryKey(entry.caseId, "in_collections"),
      queryFn: async () => {
        const { data, error } = await supabase.rpc("get_collection_case_invoices", {
          p_case_id: entry.caseId,
          p_scope: "in_collections",
        });
        if (error) throw error;
        return data || [];
      },
      enabled: open && !!entry.caseId,
      staleTime: 30_000,
    })),
  });

  const isLoading = invoiceQueries.some((q) => q.isLoading);
  const loadError = invoiceQueries.find((q) => q.error)?.error || null;

  // One flat list of every invoice this recipient is holding, each carrying the
  // case and resident it belongs to.
  const invoices = useMemo(() => {
    const out = [];
    caseEntries.forEach((entry, idx) => {
      for (const inv of invoiceQueries[idx]?.data || []) {
        out.push({ ...inv, caseId: entry.caseId, residentName: entry.residentName });
      }
    });
    return out;
  }, [caseEntries, invoiceQueries]);

  // `useQueries` hands back a NEW array every render, so an effect depending on
  // `invoices` would set state on every render — an infinite loop. It is keyed
  // on a stable id string instead, which only changes when the invoice set does.
  const invoiceIdKey = useMemo(
    () => invoices.map((i) => i.invoice_id).sort().join(","),
    [invoices]
  );

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setResults(null);
    setFollowUpDate("");
  }, [open]);

  // Default to everything overdue for this recipient — that is what "email the
  // recipient" means. Deselecting is the exception, not the rule.
  useEffect(() => {
    if (!open) return;
    const ids = invoiceIdKey ? invoiceIdKey.split(",") : [];
    setSelected(Object.fromEntries(ids.map((id) => [id, true])));
  }, [open, invoiceIdKey]);

  const chosen = useMemo(
    () => invoices.filter((i) => selected[i.invoice_id]),
    [invoices, selected]
  );

  const mutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);
      if (chosen.length === 0) throw new Error("Pick at least one invoice to resend.");

      const sent = [];
      const failed = [];
      let sandboxed = false;

      for (const inv of chosen) {
        const res = await base44.functions.invoke("resendInvoice", {
          invoice_id: inv.invoice_id,
          resend: true,
        });
        if (res?.data?.success) {
          sent.push(inv);
          if (res.data.sandbox) sandboxed = true;
        } else {
          failed.push({
            key: inv.invoice_id,
            number: inv.number || "Draft",
            reason: String(res?.data?.error || "send failed"),
          });
        }
      }

      // One effort per CASE that actually sent something, naming its invoices.
      const byCase = new Map();
      for (const inv of sent) {
        if (!inv.caseId) continue;
        if (!byCase.has(inv.caseId)) byCase.set(inv.caseId, []);
        byCase.get(inv.caseId).push(inv);
      }

      const loggedCaseIds = [];
      const effortFailures = [];
      if (byCase.size > 0) {
        const actor = await resolveCurrentActor(base44);
        for (const [caseId, list] of byCase.entries()) {
          const numbers = list.map((i) => i.number || "Draft").join(", ");
          try {
            const resp = await base44.functions.invoke("logCollectionEffort", {
              collection_case_id: caseId,
              contact_method: "email",
              outcome: "other",
              notes: `Invoice reminder resent to ${group.label}: ${numbers}.${
                sandboxed ? " Email sandbox was ON — delivered to bookkeeping, not the payer." : ""
              }`,
              follow_up_date: followUpDate || undefined,
              performed_by: displayActor(actor),
              contact_date: today,
              dry_run: false,
            });
            resolveLoggedEffort(resp);
            loggedCaseIds.push(caseId);
          } catch (err) {
            effortFailures.push({
              key: `effort:${caseId}`,
              number: numbers,
              reason: `sent, but the contact log failed: ${err.message || String(err)}`,
            });
          }
        }
      }

      return { sent, failed: [...failed, ...effortFailures], sandboxed, loggedCaseIds };
    },
    onSuccess: ({ sent, failed, sandboxed, loggedCaseIds }) => {
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      setResults({ sent, failed, sandboxed });

      if (failed.length > 0) {
        toast({
          title: `${sent.length} of ${sent.length + failed.length} messages sent`,
          description: "See the dialog for what did not go out.",
          variant: "destructive",
        });
        // The cases that DID send are still closed out — the work happened.
        if (loggedCaseIds.length > 0) onSent?.({ caseIds: loggedCaseIds, sent, failed });
        return;
      }

      toast({
        title: sent.length === 1 ? "Reminder sent" : `${sent.length} reminders sent`,
        description: sandboxed
          ? "Email sandbox is on — sent to bookkeeping, not the payer."
          : undefined,
      });
      onSent?.({ caseIds: loggedCaseIds, sent, failed });
      onOpenChange(false);
    },
    onError: (err) => setSubmitError(err.message || String(err)),
  });

  if (!group) return null;

  const total = chosen.reduce((s, i) => s + (Number(i.balance) || 0), 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Email recipient — {group.label}</DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <p className="text-xs text-muted-foreground">
            Resends each invoice through the normal invoice sender, which attaches its own PDF.
            An invoice that has never been emailed is refused rather than first-sent from here.
          </p>

          {group.recipientEmails.length > 0 && (
            <p className="text-xs">
              <span className="text-muted-foreground">To: </span>
              <span className="font-medium">{group.recipientEmails.join(", ")}</span>
            </p>
          )}

          {chosen.length > 1 && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>
                This sends <strong>{chosen.length} separate emails</strong> to{" "}
                {group.recipientEmails.join(", ") || "this recipient"} — one per invoice. The
                sender has no combined-statement mode.
              </span>
            </div>
          )}

          {loadError ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              Could not load this recipient&apos;s invoices: {loadError.message || String(loadError)}
            </div>
          ) : isLoading ? (
            <p className="text-sm text-muted-foreground py-3">Loading invoices…</p>
          ) : invoices.length === 0 ? (
            <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
              Nothing past due for this recipient — there is no invoice to remind about.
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
                    <span className="block text-xs text-muted-foreground truncate">
                      {inv.residentName || "Unknown resident"}
                      {inv.payer_name ? ` · ${inv.payer_name}` : ""}
                      {fmtDate(inv.collections_due_date) ? ` · due ${fmtDate(inv.collections_due_date)}` : ""}
                      {(inv.days_overdue ?? 0) > 0 ? ` · ${inv.days_overdue}d overdue` : ""}
                    </span>
                  </span>
                  <span className="text-sm font-semibold shrink-0">{money(inv.balance)}</span>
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
              Applied to every case that sends. Leave blank to let the cadence ladder pick the
              next contact date.
            </p>
          </div>

          {results?.failed?.length > 0 && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 space-y-1">
              <p className="font-medium">These did not go out cleanly:</p>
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

        <DialogFooter className="items-center">
          {chosen.length > 0 && (
            <span className="text-xs text-muted-foreground mr-auto">{money(total)} selected</span>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => mutation.mutate()} disabled={chosen.length === 0 || mutation.isPending}>
            <Mail className="w-3.5 h-3.5 mr-1.5" />
            {mutation.isPending
              ? "Sending…"
              : `Send ${chosen.length} message${chosen.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

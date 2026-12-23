import { listAll } from "@/lib/paginatedFetch";
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { FULL_ACCESS_ROLES } from "@/lib/permissions";
import { RECEIPTS_REQUIRED_FROM } from "@/lib/receiptRequired";
import { createReceiptRequestForTransaction, parseCardLast4, sendTestReceiptEmail, BACKFILL_IMPORTED_ON_OR_AFTER, importedPacificDate } from "@/lib/cardReceiptMatch";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/components/ui/use-toast";
import { Receipt, Loader2 } from "lucide-react";

// One-time admin backfill for CARD #### charges imported BEFORE the ingest
// parser set card_last_four. It repairs the column and runs each candidate
// through the SAME idempotent path the live import uses
// (createReceiptRequestForTransaction, PR #256): skips rows that already have a
// ReceiptPending, creates the request, and pings the card's contacts via
// crmSendMessage — which keeps the server-side TEST_MODE sandbox intact (pings
// go to the bookkeeping inbox). Safe to click more than once.
//
// Two-step flow: clicking the button only SCANS and counts candidates — no
// writes happen yet. The count is shown in a confirmation dialog before any
// BankTransaction.update() or receipt-request/ping goes out, so an admin never
// triggers a write of unknown size sight-unseen. A scan of zero shows "Nothing
// to backfill" and never opens the confirmation (nothing to confirm).
const CARD_RE = /CARD\s+(\d{4})/i;

function findCandidates(transactions) {
  return transactions.filter(t => {
    if (t.status === "reconciled") return false;
    const imported = importedPacificDate(t);
    if (!imported || imported < BACKFILL_IMPORTED_ON_OR_AFTER) return false;
    // Fresh start (Dec 23 2026): only charges DATED on/after this day get a receipt request.
    const dated = String(t.transaction_date || "").slice(0, 10);
    if (!dated || dated < RECEIPTS_REQUIRED_FROM) return false;
    const isOutflow = Number(t.amount) < 0 || t.direction === "debit";
    if (!isOutflow) return false;
    return !!t.card_last_four || CARD_RE.test(t.description || "");
  });
}

export default function BackfillCardReceiptsButton() {
  // Gate on the ACTUAL (non-impersonated) identity per the AuthContext gating
  // convention. Admin / full-access roles only — never regular users.
  const { actualUser, actualFunctionalRole } = useAuth();
  const { toast } = useToast();
  const [scanning, setScanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [candidates, setCandidates] = useState(null); // null = no scan pending confirmation
  const [result, setResult] = useState(null);

  const isAdmin = actualUser?.role === "admin" || FULL_ACCESS_ROLES.has(actualFunctionalRole);
  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">This tool is restricted to administrators.</p>;
  }

  // Step 1: scan only — no writes. Candidate card charges: outflow (money
  // out), description carries "CARD ####" OR card_last_four is already set,
  // and not yet reconciled. base44 .filter can't regex on description, so
  // fetch + filter locally.
  const scan = async () => {
    setScanning(true);
    setResult(null);
    try {
      const all = await listAll("BankTransaction", "-transaction_date");
      const found = findCandidates(all);
      if (found.length === 0) {
        toast({ title: "Nothing to backfill", description: "No card charges are missing a receipt request." });
        setCandidates(null);
        return;
      }
      setCandidates(found); // opens the confirmation dialog
    } catch (err) {
      toast({ title: "Scan failed", description: err.message, variant: "destructive" });
    } finally {
      setScanning(false);
    }
  };

  // Step 2: the actual writes, only reachable via the confirmation dialog's
  // Proceed action.
  const run = async () => {
    const toProcess = candidates || [];
    setCandidates(null); // close the dialog
    setRunning(true);
    try {
      let created = 0, skipped = 0, errors = 0;
      for (const row of toProcess) {
        try {
          // Repair card_last_four first for rows imported before the parser fix.
          let txn = row;
          if (!txn.card_last_four) {
            const last4 = parseCardLast4(txn.description);
            if (last4) {
              await base44.entities.BankTransaction.update(txn.id, { card_last_four: last4 }).catch(() => {});
              txn = { ...txn, card_last_four: last4 };
            }
          }
          // Single source of truth (#256): idempotent create + sandboxed ping.
          const res = await createReceiptRequestForTransaction(txn);
          if (res?.matched) created += 1;
          else if (res?.error) errors += 1;
          else skipped += 1; // already_exists / no_card / no_card_holder / not_outflow / recurring_bill
        } catch {
          errors += 1;
        }
      }

      const summary = { scanned: toProcess.length, created, skipped, errors };
      setResult(summary);
      toast({
        title: "Backfill complete",
        description: `${created} receipt request${created === 1 ? "" : "s"} created, ${skipped} skipped, ${errors} error${errors === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      toast({ title: "Backfill failed", description: err.message, variant: "destructive" });
    } finally {
      setRunning(false);
    }
  };

  const sendTest = async () => {
    try {
      const name = [actualUser?.first_name, actualUser?.last_name].filter(Boolean).join(" ") || actualUser?.full_name;
      await sendTestReceiptEmail({ to: actualUser?.email, name });
      toast({ title: "Test email sent", description: `Sent to ${actualUser?.email}.` });
    } catch (err) {
      toast({ title: "Test email failed", description: err?.message || "Unknown error", variant: "destructive" });
    }
  };

  const candidateCount = candidates?.length || 0;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Opens a receipt request, and emails the card holder, for each card charge
        dated on or after {RECEIPTS_REQUIRED_FROM} that has none yet. Older charges are never chased.
        These are REAL emails. Charges on a card with no card holder, charges
        that already have a request, and recurring bills (rent, utilities,
        insurance, subscriptions) are skipped. Safe to run more than once.
      </p>
      <Button onClick={sendTest} disabled={scanning || running} variant="outline" className="gap-2 mr-2">
        <Receipt className="w-4 h-4" />
        Send test email to me
      </Button>
      <Button
        onClick={scan}
        disabled={scanning || running}
        variant="outline"
        className="gap-2 border-amber-300 text-amber-800 hover:bg-amber-50"
      >
        {(scanning || running) ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4" />}
        {scanning ? "Scanning…" : running ? "Backfilling…" : "Backfill card receipts"}
      </Button>
      {result && (
        <Alert className="bg-slate-50 border-slate-200">
          <AlertDescription className="text-slate-800 text-sm">
            Scanned {result.scanned} card charge{result.scanned === 1 ? "" : "s"} ·{" "}
            <strong className="text-emerald-700">{result.created} created</strong> ·{" "}
            {result.skipped} skipped · {result.errors} error{result.errors === 1 ? "" : "s"}.
          </AlertDescription>
        </Alert>
      )}

      <AlertDialog open={candidateCount > 0} onOpenChange={(open) => { if (!open) setCandidates(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Backfill card receipts?</AlertDialogTitle>
            <AlertDialogDescription>
              {candidateCount} card charge{candidateCount === 1 ? "" : "s"} dated on or after{" "}
              {RECEIPTS_REQUIRED_FROM} found. Each one on a card with a card holder that has no
              request yet gets a request and a real email to that card holder. Proceed?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setCandidates(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={run}>Proceed</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

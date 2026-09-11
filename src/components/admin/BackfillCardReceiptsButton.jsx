import { listAll } from "@/lib/paginatedFetch";
import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { FULL_ACCESS_ROLES } from "@/lib/permissions";
import { createReceiptRequestForTransaction, parseCardLast4 } from "@/lib/cardReceiptMatch";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/components/ui/use-toast";
import { Receipt, Loader2 } from "lucide-react";

// One-time admin backfill for CARD #### charges imported BEFORE the ingest
// parser set card_last_four. It repairs the column and runs each candidate
// through the SAME idempotent path the live import uses
// (createReceiptRequestForTransaction, PR #256): skips rows that already have a
// ReceiptPending, creates the request, and pings the card's contacts via
// crmSendMessage — which keeps the server-side TEST_MODE sandbox intact (pings
// go to the bookkeeping inbox). Safe to click more than once.
const CARD_RE = /CARD\s+(\d{4})/i;

export default function BackfillCardReceiptsButton() {
  // Gate on the ACTUAL (non-impersonated) identity per the AuthContext gating
  // convention. Admin / full-access roles only — never regular users.
  const { actualUser, actualFunctionalRole } = useAuth();
  const { toast } = useToast();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);

  const isAdmin = actualUser?.role === "admin" || FULL_ACCESS_ROLES.has(actualFunctionalRole);
  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">This tool is restricted to administrators.</p>;
  }

  const run = async () => {
    setRunning(true);
    setResult(null);
    try {
      // Candidate card charges: outflow (money out), description carries
      // "CARD ####" OR card_last_four is already set, and not yet reconciled.
      // base44 .filter can't regex on description, so fetch + filter locally.
      const all = await listAll("BankTransaction", "-transaction_date");
      const candidates = all.filter(t => {
        if (t.status === "reconciled") return false;
        const isOutflow = Number(t.amount) < 0 || t.direction === "debit";
        if (!isOutflow) return false;
        return !!t.card_last_four || CARD_RE.test(t.description || "");
      });

      let created = 0, skipped = 0, errors = 0;
      for (const row of candidates) {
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
          else skipped += 1; // already_exists / no_card / no_card_holder / not_outflow
        } catch {
          errors += 1;
        }
      }

      const summary = { scanned: candidates.length, created, skipped, errors };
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

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Scans imported card charges missing a receipt request and creates them
        (sends sandboxed pings to bookkeeping while in test mode). Safe to run more
        than once — charges that already have a request are skipped.
      </p>
      <Button
        onClick={run}
        disabled={running}
        variant="outline"
        className="gap-2 border-amber-300 text-amber-800 hover:bg-amber-50"
      >
        {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Receipt className="w-4 h-4" />}
        {running ? "Backfilling…" : "Backfill card receipts"}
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
    </div>
  );
}

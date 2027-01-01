import React, { useState, useMemo, useCallback, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { format, parseISO } from "date-fns";
import { Wallet, ArrowDownCircle, ArrowUpCircle, ExternalLink, Loader2, FileText, AlertCircle, Ban, Pencil, Trash2, Landmark, Clock } from "lucide-react";
import { resolvePniRecipient, pniRecipientStatus } from "@/lib/pniRecipient";
import { computeOwedCycle, buildPniStatementPdf, buildPniLedgerPdf, uploadPniStatementPdf } from "@/lib/pniStatement";
import { fetchPniPayLinkForStatement } from "@/lib/pniPayLink";
import GetPniPayLinkButton from "./GetPniPayLinkButton";
import BillingFlagsSection from "./BillingFlagsSection";
import PniTransactionDialog from "./PniTransactionDialog";
import PniRemoveEntryDialog from "./PniRemoveEntryDialog";
import { pniDepositBankState } from "@/lib/pniDepositState";
import { isPniRemoved, computePniTotals, pniBalanceTone } from "@/lib/pniStatement";
import { todayLA } from "@/lib/dateLA";
import StorageLink from "@/components/ui/StorageLink";
import { openStorageFile } from "@/lib/storageUrls";

// A voided or soft-deleted entry is removed from the account entirely — it never
// counts toward any balance/owed total or lands on a statement.
const isRemoved = isPniRemoved;

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function fmtDate(d) {
  if (!d) return "—";
  try { return format(parseISO(d), "MMM d, yyyy"); } catch { return d; }
}

// Authoritative owed from a raw transaction list. Written-off (non-reimbursable)
// purchases are excluded; `reimbursable !== false` keeps legacy/null rows counted.
function computeCurrentOwed(txns = []) {
  let dep = 0, spent = 0;
  for (const t of txns) {
    if (isRemoved(t)) continue; // voided/soft-deleted never count
    const a = Number(t.amount) || 0;
    if (t.txn_type === "deposit") dep += a;
    else if (t.txn_type === "purchase" && t.reimbursable !== false) spent += a;
  }
  return Math.max(0, spent - dep);
}

const STATUS_BADGE = {
  ready_to_send: { label: "Ready", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  sent: { label: "Sent", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  reimbursed: { label: "Reimbursed", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
};

/**
 * PNI (personal-needs / resident trust) ledger tab. Per-resident account of
 * deposits (money in) and purchases (money out, with receipts). Completely
 * decoupled from invoices/payments/credits — reads/writes only PniTransaction
 * and PniStatement.
 */
export default function PniTab({ residentId, resident }) {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useToast();
  const { actualUser } = useAuth();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState("deposit");
  // Prefill handed to the ADD dialog. Set by the ?pni_new deep link the invoice
  // forms use when an operator answers "Record as PNI purchase" on the PNI
  // advisory; null for a plain Add Deposit / Add Purchase click.
  const [dialogPrefill, setDialogPrefill] = useState(null);
  const [generating, setGenerating] = useState(false);
  // Informational ledger view (owed <= 0 case) — renders a PDF but creates no
  // pni_statement record. Separate from the reimbursement `generating` flag.
  const [viewingLedger, setViewingLedger] = useState(false);
  // Row being edited (opens the transaction dialog in edit mode). Separate from
  // the Add flow above.
  const [editEntry, setEditEntry] = useState(null);
  // Row being voided/deleted (opens the remove-entry dialog).
  const [removeEntry, setRemoveEntry] = useState(null);

  const { data: transactions = [], isLoading } = useQuery({
    queryKey: ["pni-transactions", residentId],
    queryFn: () => base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date"),
    enabled: !!residentId,
  });

  // Bank-side state of the deposits on this ledger. A PNI deposit is RECORDED
  // when it is entered here, but it has only CLEARED THE BANK once a bank
  // deposit has been reconciled to it (pni_transaction.bank_transaction_id).
  // Those are two different facts and the ledger showed only the first — a
  // recorded repayment that never actually hit the bank looked identical to one
  // that did. Fetch the linked bank_transaction rows to show which, and when.
  const linkedBankTxIds = useMemo(() => {
    const ids = new Set();
    for (const t of transactions) if (t.bank_transaction_id) ids.add(t.bank_transaction_id);
    return [...ids];
  }, [transactions]);

  const { data: bankTxns = [] } = useQuery({
    queryKey: ["pni-bank-transactions", residentId, [...linkedBankTxIds].sort().join(",")],
    queryFn: () => base44.entities.BankTransaction.filter(
      { id: { $in: linkedBankTxIds } },
      "-transaction_date",
      500,
    ),
    enabled: linkedBankTxIds.length > 0,
    staleTime: 30000,
  });

  const bankTxById = useMemo(() => {
    const map = {};
    for (const b of bankTxns) map[b.id] = b;
    return map;
  }, [bankTxns]);

  const { data: statements = [] } = useQuery({
    queryKey: ["pni-statements", residentId],
    queryFn: () => base44.entities.PniStatement.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });

  // Billing profiles + payer aliases (to resolve the private-pay billing contact).
  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
    staleTime: 60000,
  });

  // Facility (letterhead) — derived from the resident's assigned facility.
  const { data: facility = null } = useQuery({
    queryKey: ["facility", resident?.assigned_facility_id],
    queryFn: () =>
      resident?.assigned_facility_id
        ? base44.entities.Facility.filter({ id: resident.assigned_facility_id }).then(r => r[0] || null)
        : null,
    enabled: !!resident?.assigned_facility_id,
  });

  // The resident's row from get_pni_outstanding — the SAME source get_pni_pay_link
  // reads, so the button's client-side eligibility mirror can never disagree with
  // the server about the balance or the LLC. Deliberately NOT assembled from
  // `facility` above: that comes off resident.assigned_facility_id, a denormalized
  // convenience copy, whereas get_pni_outstanding derives llc_id from the
  // placement chain (CLAUDE.md rule #3).
  //
  // The RPC filters to owed >= 0.01, so a resident who owes nothing simply has no
  // row — which is the same condition that hides the button below.
  const { data: pniOutstandingRow = null, refetch: refetchPniRow } = useQuery({
    queryKey: ["pni-outstanding-row", residentId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_pni_outstanding");
      if (error) throw error;
      return (Array.isArray(data) ? data : []).find(r => r.resident_id === residentId) || null;
    },
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { totalDeposited, totalSpent, balance } = useMemo(
    () => computePniTotals(transactions),
    [transactions],
  );

  // Authoritative amount owed = how far the account is negative.
  const owed = Math.max(0, totalSpent - totalDeposited);

  // Running balance per row, displayed newest-first. Soft-deleted entries are
  // hidden from the ledger entirely; voided and written-off entries stay visible
  // but do not move the running balance and carry no per-row balance ("—").
  const rows = useMemo(() => {
    const visible = transactions.filter(t => !t.deleted_at);
    const oldestFirst = [...visible].reverse();
    let run = 0;
    const balById = {};
    for (const t of oldestFirst) {
      const amt = Number(t.amount) || 0;
      const voided = !!t.voided_at;
      const writtenOff = t.txn_type === "purchase" && t.reimbursable === false;
      const inactive = voided || writtenOff;
      if (!inactive) {
        if (t.txn_type === "deposit") run += amt;
        else if (t.txn_type === "purchase" && t.reimbursable !== false) run -= amt;
      }
      balById[t.id] = inactive ? null : run;
    }
    return visible.map(t => ({ ...t, runningBalance: balById[t.id] }));
  }, [transactions]);

  // Private-pay billing contact (recipient of the reimbursement statement).
  // ONLY an active private-pay profile, never MasterCare / charity / any other
  // payer: valid email first, then primary, then oldest. Same rule as
  // public.pni_recipient_email, which feeds the PNI report. See src/lib/pniRecipient.js.
  const recipient = useMemo(
    () => resolvePniRecipient(profiles, payerAliases),
    [profiles, payerAliases]
  );
  const recipientStatus = pniRecipientStatus(recipient);

  const readyStatement = useMemo(
    () => statements.find(s => s.status === "ready_to_send") || null,
    [statements]
  );

  // Voided statements stay in the DB for audit but are hidden from this list —
  // only actionable statuses (ready_to_send, sent, reimbursed) are shown.
  const visibleStatements = useMemo(
    () => statements.filter(s => s.status !== "voided"),
    [statements]
  );

  // Generate + upload a statement PDF and create the pni_statement record.
  const generateStatement = useCallback(async (txns, owedAmount, trigger) => {
    const { cyclePurchases, cycleTransactionIds } = computeOwedCycle(txns);
    // Pacific calendar date, never the browser's own clock (CLAUDE.md §3 rule 10).
    const statementDate = todayLA();
    // The pay URL printed on the statement. Best-effort and never awaited for
    // its failure: fetchPniPayLinkForStatement resolves to null rather than
    // throwing when the resident has no placement, the LLC is not enabled for
    // online payment, or the RPC is unreachable — so a missing link costs the
    // statement a line, never the statement itself.
    //
    // It also mints for a resident with NO EMAIL on file, which is the case that
    // matters here: a printed PDF needs no address to carry a URL, and Lindsay
    // Crabb owes $299.41 with an empty recipient_email.
    //
    // The token is reused, not re-minted, so every statement this resident ever
    // receives carries the SAME URL. Two live links for one running account
    // would be two things for a family to get wrong.
    const payUrl = await fetchPniPayLinkForStatement(base44, residentId);
    const { blob } = await buildPniStatementPdf({
      resident,
      facility,
      owed: owedAmount,
      cyclePurchases,
      statementDate,
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      payUrl,
    });
    const pdf_url = await uploadPniStatementPdf(blob, { residentId, resident });
    await base44.entities.PniStatement.create({
      resident_id: residentId,
      owed_amount: owedAmount,
      statement_date: statementDate,
      recipient_email: recipient.email,
      status: "ready_to_send",
      trigger,
      transaction_ids: cycleTransactionIds,
      pdf_url,
      created_by_email: actualUser?.email ?? null,
      ...(recipient.email ? {} : { notes: "no payer email on file" }),
    });
    qc.invalidateQueries({ queryKey: ["pni-statements", residentId] });
    return pdf_url;
  }, [resident, facility, recipient, residentId, actualUser, qc]);

  // Manual "Generate PNI Statement".
  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const txns = await base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date");
      const currentOwed = computeCurrentOwed(txns);
      if (currentOwed <= 0) { toast({ title: "Nothing owed", description: "The PNI balance is not owing." }); return; }
      const pdf_url = await generateStatement(txns, currentOwed, "manual");
      openStorageFile(pdf_url);
      toast({ title: "PNI statement generated", description: `Resident owes ${USD.format(currentOwed)}.` });
    } catch (e) {
      toast({ title: "Error generating statement", description: e.message, variant: "destructive" });
    } finally {
      setGenerating(false);
    }
  };

  // "View PNI Ledger" — informational account ledger for the owed <= 0 case
  // (deposits-only or fully-reimbursed residents). Renders the SAME data as a
  // PDF via buildPniLedgerPdf, but is NOT a reimbursement request: it creates NO
  // pni_statement row and sets no recipient / status / ready_to_send state. CEPS
  // requires a ledger for every resident regardless of balance.
  const handleViewLedger = async () => {
    setViewingLedger(true);
    try {
      const txns = await base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date");
      const { blob } = await buildPniLedgerPdf({
        resident,
        facility,
        transactions: txns,
        statementDate: todayLA(),
        recipientEmail: recipient.email,
        recipientName: recipient.name,
      });
      const pdf_url = await uploadPniStatementPdf(blob, { residentId, resident, label: "Ledger" });
      openStorageFile(pdf_url);
      toast({ title: "PNI ledger generated", description: "Informational account ledger — no reimbursement record created." });
    } catch (e) {
      toast({ title: "Error generating ledger", description: e.message, variant: "destructive" });
    } finally {
      setViewingLedger(false);
    }
  };

  // Close the resident's open (ready_to_send / sent) statements with a given
  // status + optional note. Deposits that zero the balance use "reimbursed" (a
  // payment came in); write-offs that zero it use "voided" (no payment). Returns
  // the number of statements closed.
  const closeActiveStatements = useCallback(async (statusValue, note) => {
    const existing = (await base44.entities.PniStatement.filter({ resident_id: residentId }, "-created_date")) || [];
    const active = existing.filter(s => s.status === "ready_to_send" || s.status === "sent");
    for (const s of active) {
      await base44.entities.PniStatement.update(s.id, { status: statusValue, ...(note ? { notes: note } : {}) });
    }
    if (active.length) qc.invalidateQueries({ queryKey: ["pni-statements", residentId] });
    return active.length;
  }, [residentId, qc]);

  // Fired by the dialog after a transaction is recorded — runs auto owed-increase
  // detection (purchase) and reimbursement reset (deposit). Non-blocking.
  const handleRecorded = useCallback(async (mode) => {
    try {
      const txns = await base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date");
      const currentOwed = computeCurrentOwed(txns);

      if (mode === "deposit") {
        // Reimbursement reset: balance no longer owing → mark active statements reimbursed.
        if (currentOwed <= 0) {
          const n = await closeActiveStatements("reimbursed");
          if (n) toast({ title: "PNI reimbursed", description: `${n} statement${n === 1 ? "" : "s"} marked reimbursed.` });
        }
        return;
      }

      // Purchase: auto-generate if owed increased beyond the most recent active baseline.
      if (currentOwed <= 0) return;
      const existing = (await base44.entities.PniStatement.filter({ resident_id: residentId }, "-created_date")) || [];
      const active = existing.filter(s => s.status === "ready_to_send" || s.status === "sent");
      const baseline = active.length ? (Number(active[0].owed_amount) || 0) : 0; // active is newest-first
      if (!(currentOwed > baseline)) return;
      await generateStatement(txns, currentOwed, "auto");
      toast({ title: "PNI statement generated", description: `Owed increased to ${USD.format(currentOwed)} — statement ready to send.` });
    } catch (e) {
      console.warn("[PniTab] auto statement detection failed (non-blocking):", e?.message);
    }
  }, [residentId, generateStatement, closeActiveStatements, toast]);

  // Recompute owed after a write-off and, if it zeroed the balance, void the
  // resident's open statements (no payment came in — distinct from deposits).
  const recomputeAfterWriteOff = useCallback(async () => {
    qc.invalidateQueries({ queryKey: ["pni-transactions", residentId] });
    try {
      const txns = await base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date");
      const currentOwed = computeCurrentOwed(txns);
      if (currentOwed <= 0) {
        const n = await closeActiveStatements("voided", "closed by write-off");
        if (n) toast({ title: "PNI statements voided", description: `${n} open statement${n === 1 ? "" : "s"} closed by write-off.` });
      }
    } catch (e) {
      console.warn("[PniTab] post write-off recompute failed (non-blocking):", e?.message);
    }
  }, [residentId, qc, closeActiveStatements, toast]);

  // Fired after the remove-entry dialog voids/deletes a transaction. Refetch the
  // ledger + statements, and if the entry sat on draft statements, prompt to
  // regenerate them (the entry no longer counts toward any total).
  const handleEntryRemoved = useCallback(({ action, affectedDraftStatements }) => {
    qc.invalidateQueries({ queryKey: ["pni-transactions", residentId] });
    qc.invalidateQueries({ queryKey: ["pni-statements", residentId] });
    toast({ title: action === "delete" ? "Entry deleted" : "Entry voided" });
    const n = (affectedDraftStatements || []).length;
    if (n > 0) {
      toast({
        title: "Draft statement affected",
        description: `This entry appears on ${n} draft statement${n === 1 ? "" : "s"} — regenerate ${n === 1 ? "it" : "them"} before sending.`,
        variant: "destructive",
      });
    }
  }, [qc, residentId, toast]);

  // Write off a single purchase as non-reimbursable (confirm + capture reason).
  const handleWriteOffRow = useCallback(async (txn) => {
    const amt = Number(txn.amount) || 0;
    const reason = window.prompt(
      `Write off this ${USD.format(amt)} purchase as non-reimbursable?\n\nEnter a reason (required):`
    );
    if (reason == null) return; // cancelled
    const trimmed = reason.trim();
    if (!trimmed) { toast({ title: "Reason required", description: "A write-off reason is required.", variant: "destructive" }); return; }
    try {
      await base44.entities.PniTransaction.update(txn.id, {
        reimbursable: false,
        written_off_at: new Date().toISOString(),
        written_off_by: actualUser?.email ?? null,
        write_off_reason: trimmed,
      });
      await recomputeAfterWriteOff();
      toast({ title: "Purchase written off", description: `${USD.format(amt)} marked non-reimbursable.` });
    } catch (e) {
      toast({ title: "Error writing off purchase", description: e.message, variant: "destructive" });
    }
  }, [actualUser, recomputeAfterWriteOff, toast]);

  // Write off the entire currently-owed balance — flips every owed-cycle purchase
  // (from computeOwedCycle, which already excludes already-written-off rows) to
  // non-reimbursable under one shared reason.
  const handleWriteOffAll = useCallback(async () => {
    const reason = window.prompt(
      `Write off the entire owed balance of ${USD.format(owed)} as non-reimbursable?\n\nEnter a reason (required):`
    );
    if (reason == null) return; // cancelled
    const trimmed = reason.trim();
    if (!trimmed) { toast({ title: "Reason required", description: "A write-off reason is required.", variant: "destructive" }); return; }
    try {
      const txns = await base44.entities.PniTransaction.filter({ resident_id: residentId }, "-transaction_date");
      const { cyclePurchases } = computeOwedCycle(txns);
      if (!cyclePurchases.length) { toast({ title: "Nothing to write off", description: "No owed purchases found." }); return; }
      const stamp = new Date().toISOString();
      const by = actualUser?.email ?? null;
      for (const p of cyclePurchases) {
        await base44.entities.PniTransaction.update(p.id, {
          reimbursable: false,
          written_off_at: stamp,
          written_off_by: by,
          write_off_reason: trimmed,
        });
      }
      await recomputeAfterWriteOff();
      toast({ title: "Owed balance written off", description: `${cyclePurchases.length} purchase${cyclePurchases.length === 1 ? "" : "s"} marked non-reimbursable.` });
    } catch (e) {
      toast({ title: "Error writing off balance", description: e.message, variant: "destructive" });
    }
  }, [owed, residentId, actualUser, recomputeAfterWriteOff, toast]);

  const openDeposit = () => { setDialogPrefill(null); setDialogMode("deposit"); setDialogOpen(true); };
  const openPurchase = () => { setDialogPrefill(null); setDialogMode("purchase"); setDialogOpen(true); };

  // ?pni_new=purchase&pni_amount=&pni_date=&pni_description= — the hand-off from
  // the invoice forms' PNI advisory (see src/lib/invoiceFormGuards.js). Opens the
  // Add dialog prefilled, then strips the params so a refresh or a later
  // navigation doesn't reopen it.
  useEffect(() => {
    const requested = searchParams.get("pni_new");
    if (requested !== "purchase" && requested !== "deposit") return;
    setDialogMode(requested);
    setDialogPrefill({
      amount: searchParams.get("pni_amount") || "",
      date: searchParams.get("pni_date") || "",
      description: searchParams.get("pni_description") || "",
    });
    setDialogOpen(true);
    const next = new URLSearchParams(searchParams);
    for (const key of ["pni_new", "pni_amount", "pni_date", "pni_description"]) next.delete(key);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  return (
    <div className="space-y-4">
      {/* Read-only echo of the resident's BILLING FLAGS. Same chips as the
          Billing tab, no add/remove here — the label stays visible so these are
          never mistaken for health flags. */}
      <div className="bg-card border rounded-lg p-3">
        <BillingFlagsSection residentId={residentId} variant="compact" />
      </div>

      {/* Ready-to-send banner */}
      {owed > 0 && readyStatement && (
        <div className="flex items-start gap-3 p-3 rounded-lg border border-amber-300 bg-amber-50">
          <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-semibold text-amber-800">
              PNI statement ready to send — resident owes {USD.format(readyStatement.owed_amount ?? owed)} to{" "}
              {recipientStatus.state === "ok"
                ? recipientStatus.email
                : recipientStatus.state === "invalid"
                  ? `the private-pay contact ("${recipientStatus.email}" on the billing profile is not an email address)`
                  : recipientStatus.state === "no_profile"
                    ? "the private-pay contact (Not sent — no billing profile: this resident has no active private-pay billing profile)"
                    : "the private-pay contact (No email on the private-pay billing profile)"}
            </p>
            <p className="text-xs text-amber-700 mt-0.5">Email delivery is not enabled yet — review the statement and send manually.</p>
          </div>
          {readyStatement.pdf_url && (
            <Button asChild size="sm" variant="outline" className="border-amber-300 text-amber-800 hover:bg-amber-100">
              <StorageLink value={readyStatement.pdf_url} target="_blank" rel="noopener noreferrer">
                <FileText className="w-3.5 h-3.5 mr-1.5" />View
              </StorageLink>
            </Button>
          )}
        </div>
      )}

      {/* Balance card + actions */}
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Wallet className="w-4 h-4 text-indigo-600" />
                PNI Balance
              </CardTitle>
              {(() => {
                // Green = money on the resident's account, red = money owed.
                // Same rule and words as the ledger PDF (pniBalanceTone).
                const tone = pniBalanceTone(balance);
                const cls = tone.tone === "credit" ? "text-emerald-600" : tone.tone === "owed" ? "text-rose-600" : "";
                return (
                  <p className="mt-1" data-testid="pni-balance">
                    <span className={`text-3xl font-bold ${cls}`}>{USD.format(balance)}</span>
                    {tone.label && <span className={`ml-2 text-sm font-medium ${cls}`}>{tone.label}</span>}
                  </p>
                );
              })()}
              <p className="text-xs text-muted-foreground mt-1">
                <span className="text-emerald-600 font-medium">Total deposited: {USD.format(totalDeposited)}</span>
                <span className="mx-2">·</span>
                <span className="text-rose-600 font-medium">Total spent: {USD.format(totalSpent)}</span>
                {owed > 0 && (
                  <>
                    <span className="mx-2">·</span>
                    <span className="text-amber-700 font-semibold">Owed: {USD.format(owed)}</span>
                  </>
                )}
              </p>
            </div>
            <div className="flex gap-2 flex-wrap">
              <Button size="sm" onClick={openDeposit} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                <ArrowDownCircle className="w-3.5 h-3.5 mr-1.5" />Add Deposit
              </Button>
              <Button size="sm" onClick={openPurchase} className="bg-rose-600 hover:bg-rose-700 text-white">
                <ArrowUpCircle className="w-3.5 h-3.5 mr-1.5" />Add Purchase
              </Button>
              {owed > 0 && (
                <Button size="sm" variant="outline" onClick={handleGenerate} disabled={generating} className="text-indigo-700 border-indigo-200 hover:bg-indigo-50">
                  {generating
                    ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Generating...</>
                    : <><FileText className="w-3.5 h-3.5 mr-1.5" />Generate PNI Statement</>}
                </Button>
              )}
              {/* Owed <= 0: informational account ledger (no reimbursement record).
                  Shown exactly when "Generate PNI Statement" is hidden, so one of
                  the two is always available. */}
              {owed <= 0 && (
                <Button size="sm" variant="outline" onClick={handleViewLedger} disabled={viewingLedger} className="text-indigo-700 border-indigo-200 hover:bg-indigo-50">
                  {viewingLedger
                    ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Generating...</>
                    : <><FileText className="w-3.5 h-3.5 mr-1.5" />View PNI Ledger</>}
                </Button>
              )}
              {/* Pay Link — the same component the PNI Outstanding report uses,
                  with the same role gate and the same copy-only behaviour, just
                  wearing this row's styling instead of the report's table-cell
                  styling. Shown on exactly the same condition as "Generate PNI
                  Statement" above (owed > 0), and only once the outstanding row
                  has loaded, so it never flashes a wrong disabled reason while
                  the LLC is still unknown. */}
              {owed > 0 && pniOutstandingRow && (
                <GetPniPayLinkButton
                  row={pniOutstandingRow}
                  triggerVariant="outline"
                  triggerClassName="text-indigo-700 border-indigo-200 hover:bg-indigo-50"
                  iconClassName="w-3.5 h-3.5 mr-1.5"
                  onEmailSaved={() => {
                    // recipient_email lives on the resident row the RPC reads;
                    // re-pull so the nudge stops asking and any statement
                    // generated next carries the address.
                    refetchPniRow();
                    qc.invalidateQueries({ queryKey: ["billing-profiles", residentId] });
                  }}
                />
              )}
              {owed > 0 && (
                <Button size="sm" variant="outline" onClick={handleWriteOffAll} className="text-slate-700 border-slate-300 hover:bg-slate-50">
                  <Ban className="w-3.5 h-3.5 mr-1.5" />Write off owed balance
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {isLoading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin mr-2" />Loading PNI activity...
            </div>
          ) : rows.length === 0 ? (
            <div className="text-center py-10">
              <p className="text-2xl font-bold">{USD.format(0)}</p>
              <p className="text-sm text-muted-foreground mt-1">No PNI activity yet.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Description</th>
                    <th className="py-2 pr-3 font-medium">Source / Reference</th>
                    <th className="py-2 pr-3 font-medium text-right">Amount</th>
                    <th className="py-2 pr-3 font-medium text-right">Balance</th>
                    <th className="py-2 pr-3 font-medium">Bank</th>
                    <th className="py-2 pr-3 font-medium">Receipt</th>
                    <th className="py-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(t => {
                    const isDeposit = t.txn_type === "deposit";
                    const amt = Number(t.amount) || 0;
                    const voided = !!t.voided_at;
                    const writtenOff = t.reimbursable === false;
                    // Voided or written-off entries render struck-through / greyed.
                    const struck = voided || writtenOff;
                    // "none" | "cash_kept" | "reconciled" | "electronic" | "pending"
                    const bankState = pniDepositBankState(t);
                    return (
                      <tr key={t.id} className={`border-b last:border-0 align-top ${voided ? "opacity-60" : ""}`}>
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(t.transaction_date)}</td>
                        <td className="py-2 pr-3">
                          <div className="flex flex-col items-start gap-1">
                            {isDeposit ? (
                              <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">Deposit</Badge>
                            ) : (
                              <Badge variant="outline" className="text-xs bg-rose-50 text-rose-700 border-rose-200">Purchase</Badge>
                            )}
                            {voided ? (
                              <Badge
                                variant="outline"
                                className="text-xs bg-red-50 text-red-700 border-red-200"
                                title={t.void_reason || "Voided — removed from all balances"}
                              >
                                <Ban className="w-3 h-3 mr-1" />Voided
                              </Badge>
                            ) : writtenOff && (
                              <Badge
                                variant="outline"
                                className="text-xs bg-slate-100 text-slate-600 border-slate-300"
                                title={t.write_off_reason || "Written off — non-reimbursable"}
                              >
                                <Ban className="w-3 h-3 mr-1" />Written off
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="py-2 pr-3">
                          <span className={struck ? "line-through text-muted-foreground" : ""}>{t.description || "—"}</span>
                          {voided && t.void_reason && (
                            <span className="block text-xs text-muted-foreground italic mt-0.5">
                              Voided: {t.void_reason}
                            </span>
                          )}
                          {!voided && writtenOff && t.write_off_reason && (
                            <span className="block text-xs text-muted-foreground italic mt-0.5">
                              Write-off: {t.write_off_reason}
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-muted-foreground">
                          {isDeposit
                            ? [t.source_name, t.reference_number ? `#${t.reference_number}` : null].filter(Boolean).join(" · ") || "—"
                            : "—"}
                        </td>
                        <td className={`py-2 pr-3 text-right font-medium whitespace-nowrap ${struck ? "text-muted-foreground line-through" : isDeposit ? "text-emerald-600" : "text-rose-600"}`}>
                          {isDeposit ? "+" : "−"}{USD.format(amt)}
                        </td>
                        <td className="py-2 pr-3 text-right whitespace-nowrap">
                          {t.runningBalance == null ? <span className="text-muted-foreground">—</span> : USD.format(t.runningBalance)}
                        </td>
                        {/* Bank state — deposits only. A purchase is money out of
                            the PNI account and never reconciles to a bank credit.
                            Driven by pniDepositBankState so an online settlement
                            and cash that was kept stop masquerading as cash still
                            waiting to be carried to the bank. */}
                        <td className="py-2 pr-3">
                          {bankState === "none" ? (
                            <span className="text-muted-foreground text-xs">—</span>
                          ) : bankState === "reconciled" ? (
                            <Badge
                              variant="outline"
                              className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200 whitespace-nowrap"
                              title="Reconciled to a bank deposit"
                            >
                              <Landmark className="w-3 h-3 mr-1" />
                              Deposited
                              {bankTxById[t.bank_transaction_id]?.transaction_date
                                ? ` ${fmtDate(bankTxById[t.bank_transaction_id].transaction_date)}`
                                : ""}
                            </Badge>
                          ) : bankState === "electronic" ? (
                            <Badge
                              variant="outline"
                              className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200 whitespace-nowrap"
                              title="Paid online — settled electronically into the LLC's account. No cash was handled, so there is nothing to deposit."
                            >
                              <Landmark className="w-3 h-3 mr-1" />
                              Deposited electronically
                            </Badge>
                          ) : bankState === "cash_kept" ? (
                            <Badge
                              variant="outline"
                              className="text-xs bg-slate-100 text-slate-600 border-slate-300 whitespace-nowrap"
                              title="Cash was cashed and kept — it never reaches the bank. Tracked on the Cash Not Deposited report, not awaiting a deposit."
                            >
                              <Ban className="w-3 h-3 mr-1" />
                              Cash — not deposited
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-xs bg-slate-50 text-slate-600 border-slate-200 whitespace-nowrap"
                              title="Recorded on the ledger, but no bank deposit has been reconciled to it yet"
                            >
                              <Clock className="w-3 h-3 mr-1" />
                              Not yet deposited
                            </Badge>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          {t.receipt_url ? (
                            <StorageLink
                              value={t.receipt_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline text-xs"
                            >
                              <ExternalLink className="w-3 h-3" />{isDeposit ? "Check" : "Receipt"}
                            </StorageLink>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </td>
                        <td className="py-2 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            {voided ? (
                              // Voided entries are terminal — no further actions.
                              <span className="text-muted-foreground text-xs">—</span>
                            ) : (
                              <>
                                {/* Edit — all rows except written-off (frozen) ones. */}
                                {!t.written_off_at && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 px-2 text-xs text-slate-600 hover:text-indigo-700 hover:bg-indigo-50"
                                    onClick={() => setEditEntry(t)}
                                  >
                                    <Pencil className="w-3 h-3 mr-1" />Edit
                                  </Button>
                                )}
                                {/* Write off — purchases that are not already written off. */}
                                {!isDeposit && !writtenOff && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 px-2 text-xs text-slate-600 hover:text-rose-700 hover:bg-rose-50"
                                    onClick={() => handleWriteOffRow(t)}
                                  >
                                    <Ban className="w-3 h-3 mr-1" />Write off
                                  </Button>
                                )}
                                {/* Remove entry — void (any) or soft-delete (untouched entries). */}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-slate-600 hover:text-red-700 hover:bg-red-50"
                                  onClick={() => setRemoveEntry(t)}
                                >
                                  <Trash2 className="w-3 h-3 mr-1" />Remove
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Statements list (voided hidden — retained in DB for audit) */}
      {visibleStatements.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="w-4 h-4 text-indigo-600" />
              PNI Reimbursement Statements
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium text-right">Owed</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Recipient</th>
                    <th className="py-2 font-medium">PDF</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleStatements.map(s => {
                    const badge = STATUS_BADGE[s.status] || { label: s.status, cls: "bg-muted text-muted-foreground" };
                    return (
                      <tr key={s.id} className="border-b last:border-0">
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(s.statement_date)}</td>
                        <td className="py-2 pr-3 text-right whitespace-nowrap">{USD.format(s.owed_amount || 0)}</td>
                        <td className="py-2 pr-3">
                          <Badge variant="outline" className={`text-xs ${badge.cls}`}>{badge.label}</Badge>
                        </td>
                        <td className="py-2 pr-3 text-muted-foreground">{s.recipient_email || "—"}</td>
                        <td className="py-2">
                          {s.pdf_url ? (
                            <StorageLink value={s.pdf_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline text-xs">
                              <ExternalLink className="w-3 h-3" />Download
                            </StorageLink>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <PniTransactionDialog
        open={dialogOpen}
        onOpenChange={(o) => { setDialogOpen(o); if (!o) setDialogPrefill(null); }}
        mode={dialogMode}
        residentId={residentId}
        prefill={dialogPrefill}
        onRecorded={handleRecorded}
      />

      {/* Edit dialog — reuses the transaction dialog in edit mode. Balance is
          computed-on-read, so an amount edit recomputes automatically on save. */}
      <PniTransactionDialog
        open={!!editEntry}
        onOpenChange={(o) => { if (!o) setEditEntry(null); }}
        mode={editEntry?.txn_type || "purchase"}
        residentId={residentId}
        editEntry={editEntry}
      />

      {/* Void / Delete a PNI entry — separate from the reimbursable/write-off
          control, which is left as-is. */}
      <PniRemoveEntryDialog
        open={!!removeEntry}
        onOpenChange={(o) => { if (!o) setRemoveEntry(null); }}
        entry={removeEntry}
        actorEmail={actualUser?.email ?? null}
        onDone={handleEntryRemoved}
      />
    </div>
  );
}

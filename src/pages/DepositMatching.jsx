import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Search, ArrowDownToLine, Building2, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import PostPaymentSplitDialog from "@/components/billing/PostPaymentSplitDialog";
import { isDepositTransaction } from "@/lib/financeUtils";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// The deposit's best human-readable reference, mirroring the prefill order the
// PostPaymentSplitDialog uses for reference_number (#252).
function depositReference(t) {
  return t.check_number || t.external_id || t.description || "—";
}

export default function DepositMatching() {
  const qc = useQueryClient();

  const [search, setSearch] = useState("");
  // Two-step match flow: pick a deposit → pick the resident/payer → post via the
  // shared PostPaymentSplitDialog engine (#252) which does the actual matching.
  const [matchDeposit, setMatchDeposit] = useState(null);
  const [residentId, setResidentId] = useState("");

  // Unmatched incoming deposits. The list is the still-uncoded queue
  // (status='pending_coding'); once a deposit is matched, #252 flips it to
  // 'reconciled' + has_matched_payments=true, so both guards drop it from here.
  const { data: pending = [], isLoading } = useQuery({
    // Distinct subkey from ExpenseCoding's "coding-queue" (which now returns
    // debits only) so the two filtered caches never collide. Prefix
    // invalidation on ["bank-transactions"] still refreshes both.
    queryKey: ["bank-transactions", "deposit-queue"],
    queryFn: () => base44.entities.BankTransaction.filter({ status: "pending_coding" }, "-transaction_date"),
  });

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: payerAliases = [] } = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });
  const { data: bankAccounts = [] } = useQuery({ queryKey: ["bank-accounts", "all"], queryFn: () => base44.entities.BankAccount.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["llcs"], queryFn: () => base44.entities.LLC.list() });

  // Open invoices for the resident chosen in the match flow. Enabled only once a
  // resident is selected; PostPaymentSplitDialog filters these to open/overdue.
  const { data: residentInvoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const bankAccountById = useMemo(() => Object.fromEntries(bankAccounts.map(b => [b.id, b])), [bankAccounts]);
  // bank_transaction.llc_id is the canonical custom code (LLC-NNNN); match on
  // that first, fall back to entity id, so the column shows a readable name.
  const llcLabel = useMemo(() => {
    const byCode = new Map();
    llcs.forEach(l => { byCode.set(l.llc_id, l); byCode.set(l.id, l); });
    return (id) => byCode.get(id)?.name || id || "—";
  }, [llcs]);

  const sortedResidents = useMemo(
    () => [...residents].sort((a, b) =>
      `${a.last_name || ""} ${a.first_name || ""}`.trim().localeCompare(`${b.last_name || ""} ${b.first_name || ""}`.trim())
    ),
    [residents]
  );

  // Deposits only (credits / money-in), still unmatched, optionally text-filtered.
  const deposits = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pending
      .filter(t => isDepositTransaction(t) && !t.has_matched_payments)
      .filter(t => !q
        || (t.description || "").toLowerCase().includes(q)
        || (t.vendor_name || "").toLowerCase().includes(q)
        || (t.check_number || "").toLowerCase().includes(q));
  }, [pending, search]);

  const totalPending = useMemo(() => deposits.reduce((s, t) => s + Math.abs(t.amount || 0), 0), [deposits]);

  const selectedResident = useMemo(
    () => residents.find(r => r.id === residentId) || null,
    [residents, residentId]
  );

  const startMatch = (deposit) => {
    setMatchDeposit(deposit);
    setResidentId("");
  };

  const closeMatch = () => {
    setMatchDeposit(null);
    setResidentId("");
    // Refresh so a just-matched (now reconciled) deposit leaves the list.
    qc.invalidateQueries({ queryKey: ["bank-transactions"] });
  };

  return (
    <div>
      <PageHeader
        title="Deposit Matching"
        description={`${deposits.length} unmatched deposit${deposits.length === 1 ? "" : "s"} · ${fmt(totalPending)} incoming`}
      />

      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-48">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search description, vendor, or check #..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : deposits.length === 0 ? (
            <EmptyState
              icon={ArrowDownToLine}
              title="No deposits to match"
              description="Incoming deposits that need to be matched to resident invoices will appear here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Description / Reference</TableHead>
                  <TableHead>Source Account</TableHead>
                  <TableHead>LLC</TableHead>
                  <TableHead className="w-36">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {deposits.map(t => {
                  const ba = bankAccountById[t.bank_account_id];
                  return (
                    <TableRow key={t.id}>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {t.transaction_date ? format(parseISO(t.transaction_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-sm text-emerald-600">
                        +{fmt(t.amount)}
                      </TableCell>
                      <TableCell className="text-sm max-w-xs">
                        <div className="truncate">{t.description || "—"}</div>
                        {(t.check_number || t.external_id) && (
                          <div className="text-xs text-muted-foreground truncate">
                            Ref: {t.check_number || t.external_id}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {ba?.account_name || ba?.account_number || "—"}
                      </TableCell>
                      <TableCell className="text-sm">{llcLabel(t.llc_id)}</TableCell>
                      <TableCell>
                        <Button
                          size="sm"
                          className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                          onClick={() => startMatch(t)}
                        >
                          Match to Invoice
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Step 1 — choose the resident/payer this deposit belongs to. A
          bank_transaction carries no resident link, so selection is manual. */}
      <Dialog open={!!matchDeposit && !residentId} onOpenChange={(o) => { if (!o) closeMatch(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowDownToLine className="w-4 h-4 text-emerald-600" />
              Match Deposit — Select Resident
            </DialogTitle>
          </DialogHeader>
          {matchDeposit && (
            <div className="space-y-4 py-1">
              <div className="flex items-center gap-2 text-xs text-muted-foreground bg-slate-50 border rounded px-3 py-2">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  <strong className="text-emerald-700">{fmt(matchDeposit.amount)}</strong>
                  {" · "}{matchDeposit.transaction_date ? format(parseISO(matchDeposit.transaction_date), "MMM d, yyyy") : "—"}
                  {" · "}{depositReference(matchDeposit)}
                </span>
              </div>
              <div>
                <Label>Resident</Label>
                <Select value={residentId} onValueChange={setResidentId}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select the resident this deposit pays..." />
                  </SelectTrigger>
                  <SelectContent>
                    {sortedResidents.map(r => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.last_name}, {r.first_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1.5">
                  Next, allocate the full deposit across this resident's open invoices.
                </p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeMatch}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Step 2 — the shared posting engine. Passing bankTransaction makes #252
          prefill+lock the amount, stamp bank_transaction_id on every payment row
          (incl. the cash-on-account remainder), and reconcile the deposit. */}
      {matchDeposit && residentId && (
        <PostPaymentSplitDialog
          open={!!matchDeposit && !!residentId}
          onOpenChange={(o) => { if (!o) closeMatch(); }}
          residentId={residentId}
          resident={selectedResident}
          invoices={residentInvoices}
          facilityMap={facilityMap}
          payerAliases={payerAliases}
          bankTransaction={matchDeposit}
        />
      )}
    </div>
  );
}

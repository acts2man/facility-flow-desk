// ManualBankTransactionDialog — shared single-row entry dialog for B.3.
//
// Two entry points reuse this component:
//   - /transaction-reconciliation toolbar (mid-month "I forgot to import this row" path).
//   - /bank-import page (sibling to the CSV wizard for one-off entries).
//
// Both surface paths sit behind the same role gate as the CSV import
// wizard (per src/lib/permissions.js BANK_IMPORT_ROLES; locked in PR #34).
// The dialog itself is unguarded — its parent pages handle access control.
//
// Submit routes through base44.functions.invoke('importBankTransaction'), so
// dedup, sign convention enforcement, llc_id resolution from BankAccount,
// and best-effort autoCodeTransaction all behave identically to the CSV
// path. UX: positive Amount field + Direction radio (Inflow/Outflow) →
// sign is computed at submit, not typed by the user. This is more typo-
// resistant than a single signed field, which matters more for manual
// entry (no source-of-truth file backs the row).

import React, { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/components/ui/use-toast";
import { ArrowDownToLine, ArrowUpFromLine, AlertCircle, Loader2 } from "lucide-react";
import { handleImportedTransactionForReceipt } from "@/lib/cardReceiptMatch";

/**
 * Props:
 *   open                — dialog visibility
 *   onOpenChange(boolean) — visibility setter
 *   bankAccountIdLock?  — when set, hides the BankAccount picker and uses this account.
 *                         Used by callers that already know the account (rare today).
 *   llcIdFilter?        — when set, the BankAccount picker only lists accounts in this LLC.
 *                         Used by /transaction-reconciliation (already scoped to a single LLC).
 *   onCreated?(result)  — fires after a successful (non-duplicate) create.
 */
export default function ManualBankTransactionDialog({
  open,
  onOpenChange,
  bankAccountIdLock = null,
  llcIdFilter = null,
  onCreated,
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  // Form state
  const [bankAccountId, setBankAccountId] = useState(bankAccountIdLock || "");
  const [transactionDate, setTransactionDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [direction, setDirection] = useState("outflow"); // most manual entries are corrections to expenses
  const [amountInput, setAmountInput] = useState("");
  const [description, setDescription] = useState("");
  const [vendorName, setVendorName] = useState("");
  const [externalId, setExternalId] = useState("");
  const [checkNumber, setCheckNumber] = useState("");
  const [serverError, setServerError] = useState(null);

  // Reset state every time the dialog opens — avoids stale fields from a prior open.
  useEffect(() => {
    if (open) {
      setBankAccountId(bankAccountIdLock || "");
      setTransactionDate(format(new Date(), "yyyy-MM-dd"));
      setDirection("outflow");
      setAmountInput("");
      setDescription("");
      setVendorName("");
      setExternalId("");
      setCheckNumber("");
      setServerError(null);
    }
  }, [open, bankAccountIdLock]);

  // BankAccount choices
  const { data: allAccounts = [], isLoading: accountsLoading } = useQuery({
    queryKey: ["bank-accounts-active"],
    queryFn: () => base44.entities.BankAccount.filter({ active: true }),
    enabled: open && !bankAccountIdLock,
  });
  const eligibleAccounts = useMemo(() => {
    let list = allAccounts;
    if (llcIdFilter) list = list.filter(a => a.llc_id === llcIdFilter);
    return [...list].sort((a, b) => (a.account_name || "").localeCompare(b.account_name || ""));
  }, [allAccounts, llcIdFilter]);

  // Validation
  const amountParsed = parseAmount(amountInput);
  const amountValid = amountParsed !== null && amountParsed > 0;
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(transactionDate);
  const formValid =
    !!bankAccountId &&
    dateValid &&
    amountValid &&
    description.trim().length > 0;

  const submitMutation = useMutation({
    mutationFn: async () => {
      const signedAmount = direction === "outflow" ? -Math.abs(amountParsed) : Math.abs(amountParsed);
      const res = await base44.functions.invoke("importBankTransaction", {
        bank_account_id: bankAccountId,
        transaction_date: transactionDate,
        amount: signedAmount,
        description: description.trim(),
        vendor_name: vendorName.trim() || null,
        external_id: externalId.trim() || null,
        check_number: checkNumber.trim() || null,
        // Standalone single row: occurrence ordinal is always 0. An accidental
        // re-submit of the identical charge then dedups server-side, as intended.
        import_seq: 0,
      });
      const data = res?.data ?? res;
      if (!data?.success) {
        throw new Error(data?.error || "Could not create transaction");
      }
      // Card-charge -> receipt-request loop. Only for newly-created rows (not
      // server-deduped). Best-effort; never blocks the create.
      if (!data.duplicate) {
        await handleImportedTransactionForReceipt({
          import_batch_id: data.import_batch_id,
          bank_account_id: bankAccountId,
          transaction_date: transactionDate,
          amount: signedAmount,
          description: description.trim(),
          external_id: externalId.trim() || null,
        });
      }
      return data;
    },
    onSuccess: (data) => {
      // Hierarchical-prefix invalidation cascades to every BankTransaction
      // view (all, uncoded, coding-queue, coded, ops, missing-receipts,
      // reconciliation, import-existing).
      qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      if (data.duplicate) {
        toast({
          title: "Already in CRM",
          description: "This row matched an existing transaction by date + amount + description. No new row created.",
        });
      } else {
        toast({ title: "Transaction created", description: "Status: pending_coding. Code it from /expense-coding." });
      }
      onCreated?.(data);
      onOpenChange(false);
    },
    onError: (err) => {
      setServerError(err?.message || "Unknown error");
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add bank transaction</DialogTitle>
          <DialogDescription>
            For one-off entries (missing rows, mid-month corrections). Routes through the same import pipeline as the CSV wizard.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {!bankAccountIdLock && (
            <div>
              <Label>Bank account *</Label>
              {accountsLoading ? (
                <div className="text-xs text-muted-foreground py-2">Loading accounts…</div>
              ) : eligibleAccounts.length === 0 ? (
                <div className="text-xs text-amber-700 py-2">
                  No active bank accounts {llcIdFilter ? "for this LLC" : "available"}.
                </div>
              ) : (
                <Select value={bankAccountId} onValueChange={setBankAccountId}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Pick an account…" />
                  </SelectTrigger>
                  <SelectContent>
                    {eligibleAccounts.map(b => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.account_name} — {b.bank_name} • ····{b.last_four || "????"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Date *</Label>
              <Input
                type="date"
                className="mt-1"
                value={transactionDate}
                onChange={e => setTransactionDate(e.target.value)}
              />
            </div>
            <div>
              <Label>Direction *</Label>
              <Select value={direction} onValueChange={setDirection}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="outflow">
                    <span className="inline-flex items-center gap-1.5"><ArrowUpFromLine className="w-3.5 h-3.5 text-rose-600" /> Outflow (expense)</span>
                  </SelectItem>
                  <SelectItem value="inflow">
                    <span className="inline-flex items-center gap-1.5"><ArrowDownToLine className="w-3.5 h-3.5 text-emerald-600" /> Inflow (deposit)</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label>Amount * <span className="text-xs text-muted-foreground font-normal">(positive number; sign comes from Direction)</span></Label>
            <Input
              type="text"
              inputMode="decimal"
              className="mt-1"
              placeholder="0.00"
              value={amountInput}
              onChange={e => setAmountInput(e.target.value)}
            />
            {amountInput && !amountValid && (
              <p className="text-xs text-rose-600 mt-1">Amount must be a positive number (e.g. 123.45).</p>
            )}
          </div>

          <div>
            <Label>Description *</Label>
            <Input
              className="mt-1"
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="e.g. PG&E auto-pay missing from CSV"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Used for dedup. Make it specific enough to recognize on a re-import.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Vendor (optional)</Label>
              <Input
                className="mt-1"
                value={vendorName}
                onChange={e => setVendorName(e.target.value)}
                placeholder="e.g. PG&E"
              />
            </div>
            <div>
              <Label>External ID (optional)</Label>
              <Input
                className="mt-1"
                value={externalId}
                onChange={e => setExternalId(e.target.value)}
                placeholder="bank reference, ACH trace, etc."
              />
              <p className="text-xs text-muted-foreground mt-1">
                Improves dedup vs future CSV/Plaid imports.
              </p>
            </div>
          </div>

          <div>
            <Label>Check # (optional)</Label>
            <Input
              className="mt-1"
              value={checkNumber}
              onChange={e => setCheckNumber(e.target.value)}
              placeholder="e.g. 1016"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Distinguishes same-amount checks during dedup (part of the server dedup key).
            </p>
          </div>

          {serverError && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{serverError}</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitMutation.isPending}>
            Cancel
          </Button>
          <Button
            disabled={!formValid || submitMutation.isPending}
            onClick={() => { setServerError(null); submitMutation.mutate(); }}
          >
            {submitMutation.isPending ? (
              <span className="inline-flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Adding…</span>
            ) : "Add transaction"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Local copy so the dialog doesn't depend on csvImport.js' parser. Mirrors
// behavior: strips $ / commas / whitespace, parens-for-negative, returns
// null on garbage. Manual entry doesn't need the parens path (Direction
// radio handles sign), but harmless to support.
function parseAmount(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s) return null;
  let negParens = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negParens = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$£€,\s]/g, "");
  if (s === "" || s === "-") return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negParens ? -n : n;
}

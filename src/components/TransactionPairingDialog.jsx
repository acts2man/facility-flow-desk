import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { format, parseISO } from "date-fns";
import { AlertCircle, CheckCircle2, XCircle } from "lucide-react";

function fmt(n) {
  return "$" + Math.abs(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function TransactionPairingDialog({ isOpen, transaction, allTransactions, onClose, onPaired, isLoading }) {
  const [selectedPairId, setSelectedPairId] = useState("");
  const [pairingType, setPairingType] = useState("intercompany_transfer");
  const [notes, setNotes] = useState("");

  // Find potential pairs: opposite sign, similar amount, ±30 days
  const candidates = useMemo(() => {
    if (!transaction) return [];
    return (allTransactions || []).filter(t => {
      if (t.id === transaction.id) return false;
      if (t.llc_id === transaction.llc_id) return false; // Different LLC
      if (t.paired_transaction_id) return false; // Already paired
      if (!t.vendor_name || !transaction.vendor_name) return false; // Both need vendor

      const txDate = parseISO(t.transaction_date);
      const baseDate = parseISO(transaction.transaction_date);
      const daysDiff = Math.abs((txDate - baseDate) / (1000 * 60 * 60 * 24));
      if (daysDiff > 30) return false; // Within 30 days

      // Opposite sign: outgoing (-) paired with incoming (+)
      const oppositeSigns = (transaction.amount < 0 && t.amount > 0) || (transaction.amount > 0 && t.amount < 0);
      if (!oppositeSigns) return false;

      // Similar amount (within 1%)
      const diff = Math.abs(Math.abs(t.amount) - Math.abs(transaction.amount));
      const tolerance = Math.abs(transaction.amount) * 0.01;
      if (diff > tolerance) return false;

      return true;
    }).sort((a, b) => new Date(a.transaction_date) - new Date(b.transaction_date));
  }, [transaction, allTransactions]);

  const selectedPair = candidates.find(c => c.id === selectedPairId);

  const validationStatus = useMemo(() => {
    if (!selectedPair) return { valid: false, message: "No pair selected" };

    const issues = [];

    // Check opposite signs
    const oppositeSigns = (transaction.amount < 0 && selectedPair.amount > 0) || (transaction.amount > 0 && selectedPair.amount < 0);
    if (!oppositeSigns) {
      issues.push("Signs must be opposite (outgoing/incoming)");
    }

    // Check similar amounts
    const diff = Math.abs(Math.abs(selectedPair.amount) - Math.abs(transaction.amount));
    const tolerance = Math.abs(transaction.amount) * 0.01;
    if (diff > tolerance) {
      issues.push(`Amounts differ by ${fmt(diff)}`);
    }

    // Check date proximity
    const txDate = parseISO(selectedPair.transaction_date);
    const baseDate = parseISO(transaction.transaction_date);
    const daysDiff = Math.abs((txDate - baseDate) / (1000 * 60 * 60 * 24));
    if (daysDiff > 30) {
      issues.push(`Dates differ by ${Math.round(daysDiff)} days`);
    }

    return {
      valid: issues.length === 0,
      message: issues.length === 0 ? "Valid pairing" : issues.join("; "),
      issues,
    };
  }, [transaction, selectedPair]);

  if (!transaction) return null;

  const handlePair = async () => {
    if (!selectedPair || !validationStatus.valid) return;

    await onPaired({
      transaction_a_id: transaction.id,
      transaction_b_id: selectedPair.id,
      pairing_type: pairingType,
      amount: Math.abs(transaction.amount),
      notes,
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Pair Intercompany Transfer</DialogTitle>
          <DialogDescription>Link two transactions representing opposite sides of a transfer or loan</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Source transaction */}
          <div className="bg-muted/30 p-4 rounded-lg border border-border">
            <p className="text-xs font-semibold text-muted-foreground mb-2">OUTGOING TRANSACTION</p>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">Date</p>
                <p className="font-semibold">{format(parseISO(transaction.transaction_date), "MMM d, yyyy")}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Amount</p>
                <p className="font-semibold font-mono">{fmt(transaction.amount)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Vendor</p>
                <p className="font-semibold">{transaction.vendor_name || "—"}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Description</p>
                <p className="font-semibold truncate text-xs">{transaction.description}</p>
              </div>
            </div>
          </div>

          {/* Candidate selector */}
          <div>
            <label className="text-sm font-semibold mb-2 block">Select Matching Transaction</label>
            <Select value={selectedPairId} onValueChange={setSelectedPairId}>
              <SelectTrigger>
                <SelectValue placeholder={candidates.length === 0 ? "No matching transactions found" : "Select transaction"} />
              </SelectTrigger>
              <SelectContent>
                {candidates.map(c => (
                  <SelectItem key={c.id} value={c.id}>
                    {format(parseISO(c.transaction_date), "MMM d")} • {fmt(c.amount)} • {c.vendor_name || "Unknown"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {candidates.length === 0 && (
              <p className="text-xs text-muted-foreground mt-2">
                Looking for: opposite sign, similar amount (±1%), within ±30 days
              </p>
            )}
          </div>

          {/* Selected pair preview */}
          {selectedPair && (
            <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
              <p className="text-xs font-semibold text-blue-900 mb-2">INCOMING TRANSACTION</p>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">Date</p>
                  <p className="font-semibold">{format(parseISO(selectedPair.transaction_date), "MMm d, yyyy")}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Amount</p>
                  <p className="font-semibold font-mono">{fmt(selectedPair.amount)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Vendor</p>
                  <p className="font-semibold">{selectedPair.vendor_name || "—"}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Description</p>
                  <p className="font-semibold truncate text-xs">{selectedPair.description}</p>
                </div>
              </div>
            </div>
          )}

          {/* Validation status */}
          {selectedPair && (
            <Alert className={validationStatus.valid ? "bg-green-50 border-green-200" : "bg-amber-50 border-amber-200"}>
              <div className="flex gap-2">
                {validationStatus.valid ? (
                  <CheckCircle2 className="w-4 h-4 text-green-600 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-amber-600 mt-0.5" />
                )}
                <AlertDescription className={validationStatus.valid ? "text-green-800" : "text-amber-800"}>
                  {validationStatus.message}
                </AlertDescription>
              </div>
            </Alert>
          )}

          {/* Pairing type */}
          <div>
            <label className="text-sm font-semibold mb-2 block">Pairing Type</label>
            <Select value={pairingType} onValueChange={setPairingType}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="intercompany_transfer">Intercompany Transfer</SelectItem>
                <SelectItem value="intercompany_loan">Intercompany Loan</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Notes */}
          <div>
            <label className="text-sm font-semibold mb-2 block">Notes (Optional)</label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="e.g., Loan for working capital, Interest: X%"
              className="w-full h-20 border rounded-md p-2 text-sm"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handlePair} disabled={!validationStatus.valid || isLoading}>
            {isLoading ? "Pairing..." : "Create Pairing"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
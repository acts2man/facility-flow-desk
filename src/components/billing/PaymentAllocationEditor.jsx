import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus, X, RotateCcw, Split } from "lucide-react";
import {
  previewAllocation,
  allocationTotal,
  allocationBalances,
  payoutTypeLabel,
} from "@/lib/cashNotDeposited";

// ── Allocation editor ───────────────────────────────────────────────────────
// Shows (and optionally edits) how one cash-not-deposited SOURCE ROW is split
// across recipients. A source row is either an accounting_payment (paymentId)
// or a pni_transaction deposit (pniTransactionId) — payment_allocation holds
// both, keyed by whichever parent is set, so this one component serves the
// payment dialogs and the PNI deposit dialog with no forked copy.
//
// Two modes:
//   • a source id given — reads the real payment_allocation rows the
//     apply_cash_allocation() / apply_cash_allocation_pni() trigger wrote.
//     Editable.
//   • no source id      — PREVIEW. The row does not exist yet, so there is
//     nothing for the trigger to have run against; we mirror the SQL split
//     client-side (previewAllocation) purely so the user can see what will be
//     written on save. Read-only by definition.
//
// Editing any amount, adding a recipient, or removing one flips the whole
// source row to source='manual', which is what makes the database stop
// auto-recomputing it (both apply_cash_allocation functions no-op when a manual
// row exists).
//
// The component reports {rows, dirty, valid} upward via onStateChange; the
// parent dialog owns persisting them on save.

const fmt = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function PaymentAllocationEditor({
  amount,
  paymentId = null,
  pniTransactionId = null,
  readOnly = false,
  onStateChange,
}) {
  // Exactly one parent, mirroring payment_allocation_one_parent_check in the
  // database. `sourceId` is what every "does the row exist yet?" test below
  // reads, so neither branch has to know which kind of parent it is.
  const sourceId = paymentId || pniTransactionId || null;
  const [rows, setRows] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [newName, setNewName] = useState("");

  // The standing split. Also the source for "reset to automatic".
  const { data: rules = [] } = useQuery({
    queryKey: ["cash-allocation-rules"],
    queryFn: () => base44.entities.CashAllocationRule.filter({ active: true }, "sort_order", 100),
    staleTime: 5 * 60 * 1000,
  });

  // Persisted split for an existing source row (written by the DB trigger).
  // Keyed by whichever parent column this instance is pointed at.
  const { data: stored = [], isLoading: loadingStored } = useQuery({
    queryKey: ["payment-allocations", paymentId || null, pniTransactionId || null],
    queryFn: () => base44.entities.PaymentAllocation.filter(
      paymentId ? { payment_id: paymentId } : { pni_transaction_id: pniTransactionId },
      "created_at",
      50,
    ),
    enabled: !!sourceId,
    staleTime: 0,
  });

  // A source row whose stored rows are already manual is locked out of
  // auto-recompute server-side; surface that instead of silently re-previewing.
  const storedIsManual = stored.some((r) => r.source === "manual");

  // Until the user touches anything, mirror the source of truth: the stored
  // rows when the payment exists, otherwise the client-side preview.
  useEffect(() => {
    if (dirty) return;
    if (sourceId && stored.length > 0) {
      setRows(stored.map((r) => ({ ...r, amount: Number(r.amount) })));
      return;
    }
    if (sourceId && loadingStored) return;
    setRows(previewAllocation(amount, rules));
  }, [dirty, sourceId, stored, loadingStored, amount, rules]);

  const total = useMemo(() => allocationTotal(rows), [rows]);
  const balances = useMemo(() => allocationBalances(rows, amount), [rows, amount]);
  const namesUnique = useMemo(() => {
    const seen = new Set();
    return rows.every((r) => {
      const key = (r.recipient_name || "").trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [rows]);
  // Zero rows is a legitimate state, not an error: it is what "no active
  // allocation rule" looks like, and the database allows a flagged row with no
  // split. Only a NON-EMPTY split has to reconcile to the source row's amount.
  const valid = rows.length === 0 ? true : balances && namesUnique;

  // Report upward. Parent persists on save; it never drives our state.
  useEffect(() => {
    onStateChange?.({ rows, dirty, valid, manual: dirty || storedIsManual });
  }, [rows, dirty, valid, storedIsManual, onStateChange]);

  const setRowAmount = (idx, value) => {
    setDirty(true);
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, amount: value === "" ? "" : Number(value) } : r)));
  };
  const setRowField = (idx, field, value) => {
    setDirty(true);
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: value } : r)));
  };
  const removeRow = (idx) => {
    setDirty(true);
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };
  const addRecipient = () => {
    const name = newName.trim();
    if (!name) return;
    setDirty(true);
    setRows((prev) => [
      ...prev,
      // pct is left null: a hand-added recipient is an amount, not a share of
      // the standing rule set. rule_id stays null for the same reason.
      { recipient_name: name, amount: 0, pct: null, payout_type: "1099", payout_class: "B", source: "manual", rule_id: null },
    ]);
    setNewName("");
  };
  const resetToAuto = () => {
    setDirty(false);
    setRows(previewAllocation(amount, rules));
  };

  const editable = !readOnly && !!sourceId;
  const showManualBadge = dirty || storedIsManual;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <Label className="flex items-center gap-1.5 text-xs font-semibold">
          <Split className="w-3.5 h-3.5 text-slate-500" />
          Allocation
          {showManualBadge && (
            <Badge className="border-0 bg-amber-100 text-amber-800 ml-1">Manual</Badge>
          )}
        </Label>
        {editable && showManualBadge && (
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={resetToAuto}>
            <RotateCcw className="w-3 h-3 mr-1" />Reset to automatic split
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground py-2">
          {Number(amount || 0) > 0
            ? "No active allocation rule — nothing will be split for this entry."
            : "Enter an amount to see the split."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="h-8 text-xs">Recipient</TableHead>
                <TableHead className="h-8 text-xs text-right w-14">%</TableHead>
                <TableHead className="h-8 text-xs text-right w-28">Amount</TableHead>
                <TableHead className="h-8 text-xs w-32">Type</TableHead>
                <TableHead className="h-8 text-xs w-16">Class</TableHead>
                {editable && <TableHead className="h-8 w-8" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, idx) => (
                <TableRow key={r.id || `${r.recipient_name}-${idx}`}>
                  <TableCell className="py-1.5 text-sm">{r.recipient_name}</TableCell>
                  <TableCell className="py-1.5 text-right text-xs text-muted-foreground">
                    {r.pct != null ? `${Number(r.pct).toFixed(0)}%` : "—"}
                  </TableCell>
                  <TableCell className="py-1.5 text-right">
                    {editable ? (
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={r.amount}
                        onChange={(e) => setRowAmount(idx, e.target.value)}
                        className="h-7 text-sm text-right"
                      />
                    ) : (
                      <span className="text-sm font-medium">{fmt(r.amount)}</span>
                    )}
                  </TableCell>
                  <TableCell className="py-1.5">
                    {editable ? (
                      <Select value={r.payout_type} onValueChange={(v) => setRowField(idx, "payout_type", v)}>
                        <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="owner_draw">Owner Draw</SelectItem>
                          <SelectItem value="1099">1099</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-xs">{payoutTypeLabel(r.payout_type)}</span>
                    )}
                  </TableCell>
                  <TableCell className="py-1.5">
                    {editable ? (
                      <Select value={r.payout_class} onValueChange={(v) => setRowField(idx, "payout_class", v)}>
                        <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="A">A</SelectItem>
                          <SelectItem value="B">B</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-xs">{r.payout_class}</span>
                    )}
                  </TableCell>
                  {editable && (
                    <TableCell className="py-1.5">
                      <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => removeRow(idx)} title="Remove recipient">
                        <X className="w-3 h-3" />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {editable && (
        <div className="flex items-center gap-2 mt-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addRecipient(); } }}
            placeholder="Add a recipient…"
            className="h-7 text-sm"
          />
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs shrink-0" onClick={addRecipient} disabled={!newName.trim()}>
            <Plus className="w-3 h-3 mr-1" />Add
          </Button>
        </div>
      )}

      {/* Totals + the block-save condition. */}
      <div className={`mt-2 flex items-center justify-between rounded px-2.5 py-1.5 text-xs ${balances ? "bg-slate-50 text-slate-600" : "bg-red-50 text-red-700 border border-red-200"}`}>
        <span className="font-medium">Allocated</span>
        <span className="font-semibold">
          {fmt(total)} of {fmt(amount)}
          {!balances && <> · off by {fmt(Math.abs(total - (Number(amount) || 0)))}</>}
        </span>
      </div>
      {!namesUnique && rows.length > 0 && (
        <p className="text-xs text-red-700 mt-1.5">✗ Each recipient must appear once, with a name.</p>
      )}
      {!sourceId && rows.length > 0 && (
        <p className="text-[11px] text-muted-foreground mt-1.5">
          Preview of the automatic split. It is written by the database when you save, and can be edited afterwards.
        </p>
      )}
      {editable && showManualBadge && (
        <p className="text-[11px] text-amber-700 mt-1.5">
          Saving marks this split manual — the automatic recompute is switched off for this entry.
        </p>
      )}
    </div>
  );
}

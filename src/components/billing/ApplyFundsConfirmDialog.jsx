import React, { useState, useMemo, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { format, parseISO } from "date-fns";
import { Loader2, AlertTriangle } from "lucide-react";

/**
 * ApplyFundsConfirmDialog — operator confirmation before a freshly-created
 * invoice auto-consumes a resident's available funds (unapplied credit memos +
 * held cash on account).
 *
 * Replaces the previous SILENT auto-apply: the operator now sees exactly which
 * funds would be consumed, can uncheck any of them, and can Skip entirely.
 *
 * Every eligible row is CHECKED BY DEFAULT (the old behavior applied all of
 * them). Dismissing the dialog (X / Esc) is treated identically to "Skip".
 *
 * Props:
 *   open           — controls visibility
 *   invoice        — the created invoice ({ number, total, balance })
 *   credits        — eligible unapplied credit memos (already LLC-filtered)
 *   heldPayments   — eligible held payments / cash on account (LLC-filtered)
 *   payerAliases   — for resolving a payer_alias_id → display name
 *   applying       — true while the parent's apply mutation is in flight
 *   onApply        — (selectedIds: string[]) => void
 *   onSkip         — () => void   (also invoked on dismiss)
 */
export default function ApplyFundsConfirmDialog({
  open,
  invoice,
  credits = [],
  heldPayments = [],
  payerAliases = [],
  applying = false,
  onApply,
  onSkip,
}) {
  const aliasName = useMemo(() => {
    const byId = {};
    for (const a of payerAliases || []) {
      if (a?.id) byId[a.id] = a.alias || a.canonical || null;
    }
    return (id) => (id ? byId[id] || null : null);
  }, [payerAliases]);

  const invoicePayerId = invoice?.payer_alias_id || null;
  const invoicePayerName = aliasName(invoicePayerId);

  // A row is a payer mismatch when it carries its own payer_alias_id that differs
  // from the invoice's — both non-null. These are cross-payer funds (e.g. a
  // Private Pay resident-portion check landing on a MasterCare invoice) and must
  // NOT be applied by default; the operator can still opt in deliberately.
  const isMismatch = (fundPayerId) =>
    !!invoicePayerId && !!fundPayerId && fundPayerId !== invoicePayerId;

  // Normalize credits + payments into one eligible-row list. Credits first
  // (matches the auto-apply order: credits before held cash).
  const rows = useMemo(() => {
    const creditRows = (credits || []).map((c) => ({
      id: c.id,
      kind: "credit",
      date: c.date || c.created_date || null,
      method: "Credit memo",
      reference: c.number || null,
      payer: aliasName(c.payer_alias_id),
      amount: Math.abs(c.total || 0),
      mismatch: isMismatch(c.payer_alias_id),
    }));
    const paymentRows = (heldPayments || []).map((p) => ({
      id: p.id,
      kind: "payment",
      date: p.payment_date || p.created_date || null,
      method: p.method || "payment",
      reference: p.reference_number || null,
      payer: aliasName(p.payer_alias_id),
      amount: Math.abs(p.amount || 0),
      mismatch: isMismatch(p.payer_alias_id),
    }));
    return [...creditRows, ...paymentRows];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [credits, heldPayments, aliasName, invoicePayerId]);

  const [checked, setChecked] = useState(() => new Set());

  // On (re)open, default-check every eligible row EXCEPT payer-mismatched ones —
  // matching-payer and null-payer funds stay checked; mismatches start unchecked.
  useEffect(() => {
    if (open) setChecked(new Set(rows.filter((r) => !r.mismatch).map((r) => r.id)));
  }, [open, rows]);

  const toggle = (id) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const balance = invoice?.balance ?? invoice?.total ?? 0;
  const selectedTotal = rows
    .filter((r) => checked.has(r.id))
    .reduce((s, r) => s + r.amount, 0);
  // Overshoot is allowed — the apply math caps at the balance and splits the
  // final fund; the leftover stays on account.
  const applying$ = Math.min(selectedTotal, balance);
  const newBalance = Math.max(0, balance - applying$);

  const fmtDate = (d) => {
    if (!d) return "—";
    try { return format(parseISO(d), "MMM d, yyyy"); } catch { return d; }
  };
  const money = (n) => `$${(n || 0).toFixed(2)}`;

  const handleOpenChange = (next) => {
    // Any close that isn't an explicit button click = dismissal = Skip.
    if (!next && !applying) onSkip?.();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Apply available funds to invoice #{invoice?.number}</DialogTitle>
        </DialogHeader>

        <div className="text-sm text-muted-foreground">
          Invoice total <span className="font-medium text-foreground">{money(invoice?.total)}</span>
          {" · "}open balance <span className="font-medium text-foreground">{money(balance)}</span>
        </div>

        <div className="max-h-72 overflow-y-auto rounded border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10"></TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Payer</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-6">
                    No eligible funds.
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id} className={r.mismatch ? "bg-amber-50" : undefined}>
                    <TableCell>
                      <Checkbox
                        checked={checked.has(r.id)}
                        onCheckedChange={() => toggle(r.id)}
                        disabled={applying}
                        aria-label={`Apply ${r.kind} ${money(r.amount)}`}
                      />
                    </TableCell>
                    <TableCell className="capitalize">{r.kind}</TableCell>
                    <TableCell>{fmtDate(r.date)}</TableCell>
                    <TableCell className="capitalize">{r.method}</TableCell>
                    <TableCell>{r.reference || "—"}</TableCell>
                    <TableCell>
                      {r.payer || "—"}
                      {r.mismatch && (
                        <div className="mt-1 flex items-start gap-1 text-xs font-medium text-amber-700">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            Payer mismatch — {r.payer || "this payer"} {r.kind} on a{" "}
                            {invoicePayerName || "different-payer"} invoice
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{money(r.amount)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        <div className="text-sm font-medium">
          Applying {money(applying$)} — new balance {money(newBalance)}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onSkip?.()} disabled={applying}>
            Skip — leave unapplied
          </Button>
          <Button
            onClick={() => onApply?.([...checked])}
            disabled={applying || checked.size === 0}
          >
            {applying ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
            Apply Selected
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

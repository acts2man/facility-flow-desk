import React, { useState, useMemo, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";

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
    }));
    const paymentRows = (heldPayments || []).map((p) => ({
      id: p.id,
      kind: "payment",
      date: p.payment_date || p.created_date || null,
      method: p.method || "payment",
      reference: p.reference_number || null,
      payer: aliasName(p.payer_alias_id),
      amount: Math.abs(p.amount || 0),
    }));
    return [...creditRows, ...paymentRows];
  }, [credits, heldPayments, aliasName]);

  const [checked, setChecked] = useState(() => new Set());

  // Default every eligible row to checked whenever the dialog (re)opens.
  useEffect(() => {
    if (open) setChecked(new Set(rows.map((r) => r.id)));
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
                  <TableRow key={r.id}>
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
                    <TableCell>{r.payer || "—"}</TableCell>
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

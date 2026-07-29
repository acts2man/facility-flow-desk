import React, { useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileText, PauseCircle } from "lucide-react";
import { getPaymentStatus, PAYMENT_STATUS_COLORS, PAYMENT_STATUS_LABELS } from "@/lib/reportLogic";

/**
 * CollectionCaseInvoiceList
 *
 * Scoped invoice list for a collection case, sourced from the
 * `get_collection_case_invoices(p_case_id, p_scope)` RPC. The RPC — not the
 * client — decides which invoices actually constitute the case: it applies the
 * payer's net terms plus grace period, excludes void/paid rows, and excludes
 * invoices under a collections hold. Do NOT reimplement that predicate here,
 * and do NOT go back to querying accounting_invoice by resident_id: that older
 * approach listed every open invoice the resident had, including ones not yet
 * due, which made the tab look like the case covered far more money than it did.
 *
 * Scopes:
 *   in_collections (default) — only the invoices constituting the case
 *   unpaid                   — every unpaid invoice, due or not
 *   all                      — full recent history including paid
 *
 * Two dates are shown per row and they legitimately differ: `stated_due_date`
 * is the invoice's own due date, `collections_due_date` adds the payer's grace
 * period on top of net terms and is the date collections actually works from.
 *
 * Query key is prefixed "accounting-invoices" so the existing invalidation
 * from the payment / credit-memo dialogs keeps this list fresh.
 */
const SCOPE_OPTIONS = [
  { value: "in_collections", label: "In collections" },
  { value: "unpaid",         label: "All unpaid" },
  { value: "all",            label: "All" },
];

function fmtDate(value) {
  if (!value) return null;
  try { return format(parseISO(value), "MMM d, yyyy"); } catch { return String(value); }
}

function fmtMoney(n) {
  return (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Payment status for display. We deliberately do not hand getPaymentStatus a
 * due_date — the RPC's `is_overdue` is authoritative (it knows the payer's
 * terms + grace), so we layer it on top of the balance-derived status instead.
 */
function paymentStatusOf(row) {
  const base = getPaymentStatus({
    status: row.status,
    total: Number(row.total) || 0,
    balance: Number(row.balance) || 0,
    amount_paid: Number(row.amount_paid) || 0,
    due_date: null,
  });
  if (base === "unpaid" && row.is_overdue) return "overdue";
  return base;
}

export default function CollectionCaseInvoiceList({ caseId, caseBalanceDue = 0 }) {
  const [scope, setScope] = useState("in_collections");

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["accounting-invoices", "collection-case-invoices", caseId, scope],
    queryFn: async () => {
      const { data, error: rpcError } = await supabase.rpc("get_collection_case_invoices", {
        p_case_id: caseId,
        p_scope: scope,
      });
      if (rpcError) throw rpcError;
      return data || [];
    },
    enabled: !!caseId,
    staleTime: 30_000,
  });

  const shownBalance = useMemo(
    () => Math.round(rows.reduce((s, r) => s + (Number(r.balance) || 0), 0) * 100) / 100,
    [rows]
  );

  // Reconciliation: never present the shown sum as if it were the case balance.
  const caseBalance = Math.round((Number(caseBalanceDue) || 0) * 100) / 100;
  const balancesDiffer = Math.abs(caseBalance - shownBalance) >= 0.01;

  const scopeSelect = (
    <Select value={scope} onValueChange={setScope}>
      <SelectTrigger className="h-7 text-xs w-full sm:w-40"><SelectValue /></SelectTrigger>
      <SelectContent>
        {SCOPE_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  if (isLoading) {
    return <div className="text-xs text-muted-foreground py-4">Loading invoices…</div>;
  }

  if (error) {
    return (
      <div className="space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">{scopeSelect}</div>
        <div className="text-xs text-red-600 py-4">Could not load invoices: {error.message}</div>
      </div>
    );
  }

  // Scope is 'in_collections' and nothing came back: the resident has an open
  // balance but nothing is past due yet. Say that instead of rendering an empty
  // table, which reads as "no invoices exist".
  if (rows.length === 0 && scope === "in_collections") {
    return (
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">{scopeSelect}</div>
        <div className="rounded-md border border-dashed p-4 text-center space-y-2">
          <p className="text-sm text-muted-foreground">
            Nothing past due — this resident's open invoices aren't due yet.
          </p>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setScope("unpaid")}>
            All unpaid
          </Button>
        </div>
        {caseBalance > 0 && (
          <p className="text-[11px] text-muted-foreground">
            Case balance ${fmtMoney(caseBalance)} · shown $0.00 — switch scope to reconcile.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        {scopeSelect}
        <div className="text-xs text-muted-foreground">
          {rows.length} shown ·{" "}
          <span className="font-medium text-foreground">Shown balance: ${fmtMoney(shownBalance)}</span>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="text-xs text-muted-foreground py-4 text-center">
          {scope === "unpaid" ? "No unpaid invoices." : "No invoices."}
        </div>
      ) : (
        <div className="space-y-1.5">
          {rows.map(row => {
            const ps = paymentStatusOf(row);
            const psLabel = ps === "partial" ? "Partially Paid" : PAYMENT_STATUS_LABELS[ps];
            const psColor = PAYMENT_STATUS_COLORS[ps] || "bg-gray-100";
            const statedDue = fmtDate(row.stated_due_date);
            const collectionsDue = fmtDate(row.collections_due_date);
            const holdUntil = fmtDate(row.hold_until);
            const total = Number(row.total) || 0;
            const balance = Number(row.balance) || 0;

            return (
              <div key={row.invoice_id} className="flex items-start gap-3 py-2 px-3 rounded-md border text-sm">
                <FileText className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{row.number || "Draft"}</span>
                    {psLabel && <Badge className={`text-[10px] border-0 ${psColor}`}>{psLabel}</Badge>}
                    {row.is_overdue && (row.days_overdue ?? 0) > 0 && (
                      <Badge variant="outline" className="text-[10px] bg-orange-50 text-orange-700 border-orange-200">
                        {row.days_overdue} day{row.days_overdue === 1 ? "" : "s"} overdue
                      </Badge>
                    )}
                    {row.on_hold && (
                      <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-200 gap-1">
                        <PauseCircle className="w-3 h-3" />
                        {holdUntil ? `On hold until ${holdUntil}` : "On collections hold"}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                    {fmtDate(row.invoice_date) && <span>Issued {fmtDate(row.invoice_date)}</span>}
                    {statedDue && <span>Due {statedDue}</span>}
                    {collectionsDue && <span>Collections due {collectionsDue}</span>}
                    {row.payer_name && <span>{row.payer_name}</span>}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-semibold">${fmtMoney(balance)}</p>
                  {total !== balance && (
                    <p className="text-[11px] text-muted-foreground">of ${fmtMoney(total)}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {balancesDiffer && (
        <p className="text-[11px] text-muted-foreground">
          Case balance ${fmtMoney(caseBalance)} · shown ${fmtMoney(shownBalance)} — switch scope to reconcile.
        </p>
      )}
    </div>
  );
}

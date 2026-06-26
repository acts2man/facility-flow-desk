import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, ChevronRight, DollarSign } from "lucide-react";

/**
 * CollectionCasePTPList
 *
 * Renders the case's PromiseToPay rows grouped by promise_group_id. A multi-
 * row promise (one $3,000 covers invoices A, B, C) collapses into a single
 * card with the per-invoice breakdown expandable underneath. Legacy single-
 * row promises that pre-date the group_id schema render as their own one-
 * element groups so the display doesn't regress.
 *
 * PromiseToPay kept/broken/partial status is derived for display in report
 * logic; the backend job that PERSISTED per-row status (part of the deleted
 * collectionsAutomation) was not carried into the restored
 * run_collections_automation RPC, which is scoped to collection_case creation
 * and rollup only. When some rows in a group are kept while others are broken,
 * the group header surfaces "X of N kept" instead of a single status badge.
 *
 * Invoice numbers in the expanded view come from the shared
 * ["accounting-invoices", "by-resident", residentId, "for-collections"]
 * cache — the same query AddPTPDialog and CollectionCaseInvoiceList already
 * subscribe to. Loading the data here when the PTPs tab is the first mount
 * is cheap and benefits the other consumers via cache share.
 */

const PTP_STATUS_BADGE = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  kept:    "bg-emerald-50 text-emerald-700 border-emerald-200",
  broken:  "bg-red-50 text-red-700 border-red-200",
  partial: "bg-blue-50 text-blue-700 border-blue-200",
};

const STATUS_LABEL = {
  pending: "Pending",
  kept:    "Kept",
  broken:  "Broken",
  partial: "Partial",
};

/** Map a row to its grouping key. Rows lacking promise_group_id form their
 *  own single-element group (keyed by row id) — preserves legacy display. */
function groupKey(p) {
  return p.promise_group_id || `__solo_${p.id}`;
}

/** Group PTP rows preserving the input order within each group. */
function groupPTPs(ptps) {
  const map = new Map();
  for (const p of ptps || []) {
    const k = groupKey(p);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(p);
  }
  return Array.from(map.entries()).map(([key, rows]) => ({ key, rows }));
}

/** Compute the group's display summary — total dollar amount + a single
 *  status label that collapses to "Pending" / "Kept" / "Broken" / "Partial"
 *  when every row agrees, else "X of N kept|broken|partial". */
function summarizeGroup(rows) {
  const total = rows.reduce((s, p) => s + (p.amount || 0), 0);
  const N = rows.length;
  const counts = rows.reduce((c, p) => {
    const key = p.status || "pending";
    c[key] = (c[key] || 0) + 1;
    return c;
  }, {});
  // Single-row group — just use the row's status directly.
  if (N === 1) {
    const status = rows[0].status || "pending";
    return { total, statusLabel: STATUS_LABEL[status] || status, statusKey: status };
  }
  // All rows in the same status — unified label.
  if (counts.pending === N) return { total, statusLabel: "Pending", statusKey: "pending" };
  if (counts.kept === N)    return { total, statusLabel: "Kept",    statusKey: "kept" };
  if (counts.broken === N)  return { total, statusLabel: "Broken",  statusKey: "broken" };
  if (counts.partial === N) return { total, statusLabel: "Partial", statusKey: "partial" };
  // Mixed — surface the most meaningful tally. Priority: kept > broken >
  // partial. "X of N kept" reads better than "X of N pending" when some
  // rows have landed.
  if (counts.kept)    return { total, statusLabel: `${counts.kept} of ${N} kept`,    statusKey: "kept" };
  if (counts.broken)  return { total, statusLabel: `${counts.broken} of ${N} broken`, statusKey: "broken" };
  if (counts.partial) return { total, statusLabel: `${counts.partial} of ${N} partial`, statusKey: "partial" };
  return { total, statusLabel: "Mixed", statusKey: "pending" };
}

/** Pick a representative date / notes / created_at for the group header.
 *  All rows in a created-together group share these fields, but we pull
 *  from the first row as the canonical display source. */
function representativeFields(rows) {
  const first = rows[0] || {};
  return {
    promise_date: first.promise_date,
    notes: first.notes,
    created_at: first.created_date || first.created_at,
  };
}

function fmt(n) {
  return (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2 });
}

function PTPGroupCard({ group, invoiceMap }) {
  const { rows } = group;
  const summary = summarizeGroup(rows);
  const rep = representativeFields(rows);
  const multi = rows.length > 1;
  // Default expanded for multi-row promises (operators want to see the
  // per-invoice breakdown right away); collapsed for single-row.
  const [expanded, setExpanded] = useState(multi);

  return (
    <div className="rounded-md border text-sm">
      {/* Header */}
      <button
        type="button"
        onClick={() => multi && setExpanded(v => !v)}
        className={`w-full flex items-start gap-2 py-2 px-3 text-left ${multi ? "hover:bg-muted/30 transition-colors" : "cursor-default"}`}
      >
        <DollarSign className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold">${fmt(summary.total)}</span>
            <Badge variant="outline" className={`text-[10px] ${PTP_STATUS_BADGE[summary.statusKey] || ""}`}>
              {summary.statusLabel}
            </Badge>
            {multi && (
              <span className="text-xs text-muted-foreground">
                covers {rows.length} invoice{rows.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Due {rep.promise_date || "—"}
          </p>
          {rep.notes && (
            <p className="text-xs text-foreground mt-1 whitespace-pre-wrap">{rep.notes}</p>
          )}
        </div>
        {multi && (
          <span className="shrink-0 mt-0.5 text-muted-foreground">
            {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </span>
        )}
      </button>

      {/* Per-invoice breakdown (only for multi-row groups when expanded) */}
      {multi && expanded && (
        <div className="border-t bg-muted/20 divide-y">
          {rows.map(p => {
            const inv = invoiceMap[p.invoice_id];
            const number = inv?.number || (p.invoice_id ? `Invoice (${String(p.invoice_id).slice(0, 8)})` : "—");
            const rowStatus = p.status || "pending";
            const rowLabel = STATUS_LABEL[rowStatus] || rowStatus;
            return (
              <div key={p.id} className="flex items-center justify-between gap-3 py-1.5 px-3 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium truncate">{number}</span>
                  <Badge variant="outline" className={`text-[10px] ${PTP_STATUS_BADGE[rowStatus] || ""}`}>
                    {rowLabel}
                  </Badge>
                </div>
                <div className="text-right shrink-0">
                  <span className="font-semibold">${fmt(p.amount)}</span>
                  {(p.amount_received || 0) > 0 && (
                    <span className="text-muted-foreground ml-2">received ${fmt(p.amount_received)}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function CollectionCasePTPList({ ptps, residentId }) {
  // Subscribe to the resident's invoice query for number resolution. Same
  // key as CollectionCaseInvoiceList / AddPTPDialog so the cache is shared.
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "by-resident", residentId, "for-collections"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ resident_id: residentId }, "-date", 200),
    enabled: !!residentId,
    staleTime: 30_000,
  });

  const invoiceMap = useMemo(() => {
    const m = {};
    for (const i of invoices || []) m[i.id] = i;
    return m;
  }, [invoices]);

  // Group + sort: latest-created group first. For groups, take the max
  // created_date across rows as the group's representative timestamp.
  const groups = useMemo(() => {
    const grouped = groupPTPs(ptps);
    return grouped
      .map(g => {
        const maxCreated = g.rows.reduce((acc, p) => {
          const t = p.created_date || p.created_at || "";
          return t > acc ? t : acc;
        }, "");
        return { ...g, maxCreated };
      })
      .sort((a, b) => (a.maxCreated > b.maxCreated ? -1 : a.maxCreated < b.maxCreated ? 1 : 0));
  }, [ptps]);

  if (!groups.length) {
    return <div className="text-xs text-muted-foreground py-4">No promises to pay on this case yet.</div>;
  }

  return (
    <div className="space-y-2">
      {groups.map(g => (
        <PTPGroupCard key={g.key} group={g} invoiceMap={invoiceMap} />
      ))}
    </div>
  );
}

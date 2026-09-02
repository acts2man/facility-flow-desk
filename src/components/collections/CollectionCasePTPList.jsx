import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, ChevronRight, DollarSign } from "lucide-react";
import { PTP_STATUSES, ptpStatusBadgeClass, ptpStatusLabel, isPromise } from "@/lib/ptpStatus";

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
 * `recorded` ROWS ARE NOT LISTED HERE. A remittance import writes one to record
 * that MasterCare already sent money; nobody promised anything, so it does not
 * belong on a card headed "promises to pay". `isPromise()` (lib/ptpStatus) is
 * the guard, applied once at the top of the component so no caller has to
 * remember. The remittance record itself lives on the Remittance Import /
 * Review screens.
 *
 * The other five values — pending, kept, kept_late, partial, broken — all
 * render through lib/ptpStatus, so a status this build has not met yet shows
 * as itself rather than silently reading "Pending".
 *
 * Invoice numbers in the expanded view come from the shared
 * ["accounting-invoices", "by-resident", residentId, "for-collections"]
 * cache — the same query AddPTPDialog and CollectionCaseInvoiceList already
 * subscribe to. Loading the data here when the PTPs tab is the first mount
 * is cheap and benefits the other consumers via cache share.
 */

/**
 * Which status a MIXED group announces. A group whose rows disagree gets
 * "X of N kept" rather than a single verdict, and this is the order that
 * decides which tally is worth saying. Kept leads (money landing is the news
 * an operator wants), then the failures, then the bookkeeping rows.
 */
const MIXED_PRIORITY = ["kept", "kept_late", "broken", "partial", "pending", "recorded"];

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

/** Compute the group's display summary — total dollar amount + a single status
 *  label, which is the shared status when every row agrees and "X of N kept"
 *  (or whichever tally MIXED_PRIORITY picks) when they do not. */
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
    return { total, statusLabel: ptpStatusLabel(status), statusKey: status };
  }
  // All rows in the same status — unified label. Every status the column can
  // hold is checked, so a group of kept_late or recorded rows reads as itself
  // rather than falling through to "Mixed".
  for (const status of PTP_STATUSES) {
    if (counts[status] === N) return { total, statusLabel: ptpStatusLabel(status), statusKey: status };
  }
  // Mixed — surface the most meaningful tally.
  for (const status of MIXED_PRIORITY) {
    if (counts[status]) {
      return {
        total,
        statusLabel: `${counts[status]} of ${N} ${ptpStatusLabel(status).toLowerCase()}`,
        statusKey: status,
      };
    }
  }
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
            <Badge variant="outline" className={`text-[10px] ${ptpStatusBadgeClass(summary.statusKey)}`}>
              {summary.statusLabel}
            </Badge>
            {multi && (
              <span className="text-xs text-muted-foreground">
                covers {rows.length} invoice{rows.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          {/* A `recorded` row has a payment date, not a promised-by date. Saying
              "Due" over a remittance line would invent a commitment. */}
          <p className="text-xs text-muted-foreground mt-0.5">
            {isPromise(summary.statusKey) ? "Due" : "Recorded"} {rep.promise_date || "—"}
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
            const rowLabel = ptpStatusLabel(rowStatus);
            return (
              <div key={p.id} className="flex items-center justify-between gap-3 py-1.5 px-3 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium truncate">{number}</span>
                  <Badge variant="outline" className={`text-[10px] ${ptpStatusBadgeClass(rowStatus)}`}>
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
  // Drop remittance records before anything groups, sums or counts them.
  const promises = useMemo(() => (ptps || []).filter(isPromise), [ptps]);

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
    const grouped = groupPTPs(promises);
    return grouped
      .map(g => {
        const maxCreated = g.rows.reduce((acc, p) => {
          const t = p.created_date || p.created_at || "";
          return t > acc ? t : acc;
        }, "");
        return { ...g, maxCreated };
      })
      .sort((a, b) => (a.maxCreated > b.maxCreated ? -1 : a.maxCreated < b.maxCreated ? 1 : 0));
  }, [promises]);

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

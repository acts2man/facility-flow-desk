import { scrubOwnerName } from "@/lib/userVisibility";
import React from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronDown, Clock } from "lucide-react";
import { useBillingRateHistory } from "@/hooks/useBillingRateHistory";
import {
  formatRate,
  formatRateHistoryTimestamp,
  rateChangeKind,
  rateTypeLabel,
} from "@/lib/rateHistoryFormat";

/**
 * BillingRateHistory — READ-ONLY view of a billing profile's rate changes.
 *
 * Two exports that intentionally share one query (same React Query key, so one
 * request per profile):
 *   • RateHistoryCountBadge — the clock + "N changes" chip that sits beside the
 *     rate field and expands the panel on click.
 *   • BillingRateHistoryPanel — the collapsible "Rate History" section rendered
 *     below the rate fields, collapsed by default.
 *
 * There are no writes and no edit affordances here. The rate itself is edited
 * only through the existing Edit Billing Profile form.
 */

const CHANGE_COLORS = {
  up: "text-emerald-600 dark:text-emerald-400",
  down: "text-red-600 dark:text-red-400",
  flat: "text-foreground",
};

/**
 * The "Change" cell: "Set to $X" on an insert, "$old → $new" on an update with
 * the new value colored by direction (green up, red down, neutral if unchanged).
 */
function RateChangeCell({ row }) {
  const kind = rateChangeKind(row);

  // Real audit rows exist where BOTH rates are null (a profile created with no
  // rate yet). "Set to —" would read as a rate change that never happened.
  if (kind === "none") return <span className="text-muted-foreground">—</span>;

  if (kind === "set") {
    return <span className="font-medium text-foreground">Set to {formatRate(row.new_rate)}</span>;
  }

  return (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground">{formatRate(row.old_rate)}</span>
      <span className="mx-1 text-muted-foreground">→</span>
      <span className={`font-medium ${CHANGE_COLORS[kind]}`}>{formatRate(row.new_rate)}</span>
    </span>
  );
}

/**
 * Clock + count chip beside the rate field. Hidden entirely when there are no
 * recorded changes, while loading, or if the RPC errored — a bare "0 changes"
 * chip is noise.
 */
export function RateHistoryCountBadge({ profileId, onClick }) {
  const { data: rows = [], isLoading, isError } = useBillingRateHistory(profileId);
  if (isLoading || isError || rows.length === 0) return null;

  // flex + w-fit (not inline-flex) so the chip drops onto its own line below the
  // rate value instead of crowding it in a 1/3-width grid cell.
  return (
    <button
      type="button"
      onClick={onClick}
      title="View rate history"
      className="mt-1 flex w-fit items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Clock className="w-3 h-3" />
      {rows.length} change{rows.length === 1 ? "" : "s"}
    </button>
  );
}

export default function BillingRateHistoryPanel({ profileId, open, onOpenChange }) {
  const { data: rows = [], isLoading, isError } = useBillingRateHistory(profileId);

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="border-t border-border/50 pt-2 mt-2">
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground">
        <Clock className="w-3.5 h-3.5" />
        Rate History
        {!isLoading && !isError && rows.length > 0 && (
          <span className="font-normal">({rows.length})</span>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 ml-auto transition-transform ${open ? "rotate-180" : ""}`}
        />
      </CollapsibleTrigger>

      <CollapsibleContent className="pt-2">
        {isLoading ? (
          <div className="space-y-1.5">
            {[0, 1, 2].map(i => (
              <Skeleton key={i} className="h-6 w-full" />
            ))}
          </div>
        ) : isError ? (
          <p className="text-xs text-muted-foreground py-2">Could not load rate history.</p>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">No rate changes recorded for this profile.</p>
        ) : (
          <Table className="text-xs">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-7 px-2 text-xs">Date</TableHead>
                <TableHead className="h-7 px-2 text-xs">Changed By</TableHead>
                <TableHead className="h-7 px-2 text-xs">Change</TableHead>
                <TableHead className="h-7 px-2 text-xs">Type</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, i) => (
                <React.Fragment key={`${row.occurred_at}-${i}`}>
                  <TableRow className={row.notes ? "border-b-0 hover:bg-transparent" : "hover:bg-transparent"}>
                    <TableCell className="px-2 py-1.5 whitespace-nowrap text-muted-foreground">
                      {formatRateHistoryTimestamp(row.occurred_at)}
                    </TableCell>
                    <TableCell className="px-2 py-1.5">{scrubOwnerName(row.actor_name) || "—"}</TableCell>
                    <TableCell className="px-2 py-1.5">
                      <RateChangeCell row={row} />
                    </TableCell>
                    <TableCell className="px-2 py-1.5 text-muted-foreground whitespace-nowrap">
                      {rateTypeLabel(row.rate_type)}
                    </TableCell>
                  </TableRow>
                  {row.notes && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={4} className="px-2 pt-0 pb-1.5 text-[11px] italic text-muted-foreground">
                        {row.notes}
                      </TableCell>
                    </TableRow>
                  )}
                </React.Fragment>
              ))}
            </TableBody>
          </Table>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

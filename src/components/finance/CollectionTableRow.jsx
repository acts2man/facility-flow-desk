/**
 * CollectionTableRow
 * Single row in the collections report table.
 * Row actions in a 3-dot menu. Inline log/PTP panel expands below.
 */
import React, { useState } from "react";
import { isPast, parseISO } from "date-fns";
import { differenceInDays } from "date-fns";
import { MoreHorizontal, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TableCell, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { safeFormat, formatCurrency } from "@/lib/financeUtils";
import InlineCollectionsPanel from "./InlineCollectionsPanel";

const CASE_STATUS_COLORS = {
  active:              "bg-blue-50 text-blue-700 border-blue-200",
  payment_plan:        "bg-amber-50 text-amber-700 border-amber-200",
  final_demand:        "bg-orange-50 text-orange-700 border-orange-200",
  sent_to_collections: "bg-red-50 text-red-700 border-red-200",
  closed:              "bg-gray-100 text-gray-600 border-gray-200",
};

const PTP_COLORS = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  kept:    "bg-emerald-50 text-emerald-700 border-emerald-200",
  broken:  "bg-red-50 text-red-700 border-red-200",
};

const PAYER_TYPE_LABELS = {
  medi_cal: "Medi-Cal", private_pay: "Private Pay", family: "Family",
  agency: "Agency", insurance: "Insurance", other: "Other",
};

export default function CollectionTableRow({ c, resident, facility, payerAlias, ptp, selected, onSelect }) {
  const [expanded, setExpanded] = useState(false);
  const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "—";
  const payerLabel   = payerAlias?.alias || c.payer_name || "—";
  const payerType    = payerAlias ? (PAYER_TYPE_LABELS[payerAlias.payer_type] || payerAlias.payer_type) : null;

  const daysSince = c.last_attempt_date
    ? differenceInDays(new Date(), parseISO(c.last_attempt_date))
    : null;

  const followUpOverdue = c.next_follow_up_date
    ? isPast(parseISO(c.next_follow_up_date))
    : false;

  return (
    <>
      <TableRow className={`hover:bg-muted/30 transition-colors ${selected ? "bg-primary/5" : ""} ${expanded ? "bg-muted/20" : ""}`}>
        <TableCell className="w-8 pr-0">
          <Checkbox checked={selected} onCheckedChange={onSelect} />
        </TableCell>
        <TableCell className="text-xs font-medium">
          {resident ? (
            <a href={`/residents/${c.resident_id}`} className="text-primary hover:underline">{residentName}</a>
          ) : "—"}
        </TableCell>
        <TableCell className="text-xs text-muted-foreground">{facility?.name || "—"}</TableCell>
        <TableCell className="text-xs">
          <span className="font-medium block">{payerLabel}</span>
          {payerType && <span className="text-muted-foreground text-xs">{payerType}</span>}
        </TableCell>
        <TableCell>
          <Badge variant="outline" className={`text-xs ${CASE_STATUS_COLORS[c.status] || ""}`}>
            {c.status?.replace(/_/g, " ")}
          </Badge>
        </TableCell>
        <TableCell className="text-right font-mono text-xs font-semibold text-red-600">
          {formatCurrency(c.balance_due)}
        </TableCell>
        {/* Last Activity */}
        <TableCell className="text-xs whitespace-nowrap">
          {daysSince !== null ? (
            <span className={daysSince >= 7 ? "text-amber-600 font-medium" : "text-muted-foreground"}>
              {daysSince === 0 ? "Today" : `${daysSince}d ago`}
            </span>
          ) : <span className="text-red-500 italic">Never</span>}
        </TableCell>
        {/* Next Follow-Up */}
        <TableCell className="text-xs whitespace-nowrap">
          {c.next_follow_up_date ? (
            <span className={followUpOverdue ? "text-red-600 font-medium" : "text-amber-600"}>
              {safeFormat(c.next_follow_up_date)}
            </span>
          ) : "—"}
        </TableCell>
        {/* PTP Status */}
        <TableCell className="text-xs">
          {ptp ? (
            <div>
              <Badge variant="outline" className={`text-xs ${PTP_COLORS[ptp.status] || ""}`}>{ptp.status}</Badge>
              <p className="text-xs text-muted-foreground mt-0.5">{safeFormat(ptp.promise_date)} · {formatCurrency(ptp.amount)}</p>
            </div>
          ) : "—"}
        </TableCell>
        {/* 3-dot menu */}
        <TableCell className="w-10">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7">
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="text-xs">
              <DropdownMenuItem onClick={() => setExpanded(p => !p)}>
                {expanded ? "Close Panel" : "Log Activity / PTP"}
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={`/residents/${c.resident_id}`} className="flex items-center gap-2 cursor-pointer">
                  <ExternalLink className="w-3.5 h-3.5" /> Open Resident
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>

      {expanded && (
        <TableRow>
          <TableCell colSpan={10} className="p-0 bg-muted/10">
            <InlineCollectionsPanel collectionCase={c} onClose={() => setExpanded(false)} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
/**
 * InvoiceTableRow
 * Single row in the unified invoice report table.
 * Row actions live in a 3-dot dropdown. Collections panel expands inline.
 */
import React, { useState } from "react";
import { differenceInDays, parseISO } from "date-fns";
import { isPast } from "date-fns";
import { MoreHorizontal, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TableCell, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { safeFormat, formatCurrency } from "@/lib/financeUtils";
import InlineCollectionsPanel from "./InlineCollectionsPanel";

const BUCKET_BADGE = {
  current:  "bg-emerald-50 text-emerald-700 border-emerald-200",
  "0-30":   "bg-yellow-50 text-yellow-700 border-yellow-200",
  "31-60":  "bg-orange-50 text-orange-700 border-orange-200",
  "61-90":  "bg-orange-100 text-orange-800 border-orange-300",
  "91-120": "bg-red-50 text-red-700 border-red-200",
  "120+":   "bg-red-100 text-red-800 border-red-300",
};

const STATUS_COLORS = {
  draft:       "bg-gray-100 text-gray-600",
  open:        "bg-blue-100 text-blue-700",
  paid:        "bg-emerald-100 text-emerald-700",
  void:        "bg-gray-100 text-gray-400",
  overdue:     "bg-orange-100 text-orange-700",
  credit_memo: "bg-purple-100 text-purple-700",
};

const PAYER_TYPE_LABELS = {
  medi_cal: "Medi-Cal", private_pay: "Private Pay", family: "Family",
  agency: "Agency", insurance: "Insurance", other: "Other",
};

const PTP_COLORS = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  kept:    "bg-emerald-50 text-emerald-700 border-emerald-200",
  broken:  "bg-red-50 text-red-700 border-red-200",
};

export default function InvoiceTableRow({ inv, resident, facility, payerAlias, collectionCase, ptp, bucket, selected, onSelect }) {
  const [expanded, setExpanded] = useState(false);
  const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "—";
  const payerLabel   = payerAlias?.alias || "—";
  const payerType    = payerAlias ? (PAYER_TYPE_LABELS[payerAlias.payer_type] || payerAlias.payer_type) : null;

  const followUpOverdue = collectionCase?.next_follow_up_date
    ? isPast(parseISO(collectionCase.next_follow_up_date))
    : false;

  return (
    <>
      <TableRow className={`hover:bg-muted/30 transition-colors ${selected ? "bg-primary/5" : ""} ${expanded ? "bg-muted/20" : ""}`}>
        {/* Checkbox */}
        <TableCell className="w-8 pr-0">
          <Checkbox checked={selected} onCheckedChange={onSelect} />
        </TableCell>

        {/* Invoice # */}
        <TableCell className="font-mono text-xs whitespace-nowrap">
          {inv.number || <span className="text-muted-foreground italic">Draft</span>}
        </TableCell>

        {/* Resident */}
        <TableCell className="text-xs">
          {resident ? (
            <a href={`/residents/${inv.resident_id}`} className="text-primary hover:underline font-medium">
              {residentName}
            </a>
          ) : "—"}
        </TableCell>

        {/* Facility */}
        <TableCell className="text-xs text-muted-foreground">{facility?.name || "—"}</TableCell>

        {/* Payer */}
        <TableCell className="text-xs">
          <span className="font-medium block">{payerLabel}</span>
          {payerType && <span className="text-muted-foreground text-xs">{payerType}</span>}
        </TableCell>

        {/* Invoice Date */}
        <TableCell className="text-xs whitespace-nowrap">{safeFormat(inv.date)}</TableCell>

        {/* Due Date */}
        <TableCell className="text-xs whitespace-nowrap">{safeFormat(inv.due_date) || "—"}</TableCell>

        {/* Balance */}
        <TableCell className="text-right font-mono text-xs font-semibold">{formatCurrency(inv.balance || 0)}</TableCell>

        {/* Aging */}
        <TableCell>
          <Badge variant="outline" className={`text-xs ${BUCKET_BADGE[bucket] || ""}`}>
            {bucket === "current" ? "Current" : bucket}
          </Badge>
        </TableCell>

        {/* Status */}
        <TableCell>
          <Badge className={`text-xs border-0 ${STATUS_COLORS[inv.status] || "bg-gray-100"}`}>
            {inv.status?.replace(/_/g, " ")}
          </Badge>
        </TableCell>

        {/* Last Activity */}
        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
          {collectionCase?.last_attempt_date ? safeFormat(collectionCase.last_attempt_date) : "—"}
        </TableCell>

        {/* Next Follow-Up */}
        <TableCell className="text-xs whitespace-nowrap">
          {collectionCase?.next_follow_up_date ? (
            <span className={followUpOverdue ? "text-red-600 font-medium" : "text-amber-600"}>
              {safeFormat(collectionCase.next_follow_up_date)}
            </span>
          ) : "—"}
        </TableCell>

        {/* PTP Status */}
        <TableCell className="text-xs">
          {ptp ? (
            <Badge variant="outline" className={`text-xs ${PTP_COLORS[ptp.status] || ""}`}>
              {ptp.status}
            </Badge>
          ) : "—"}
        </TableCell>

        {/* Row action menu */}
        <TableCell className="w-10">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7">
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="text-xs">
              <DropdownMenuItem asChild>
                <a href={`/residents/${inv.resident_id}`} className="flex items-center gap-2 cursor-pointer">
                  <ExternalLink className="w-3.5 h-3.5" /> Open Resident
                </a>
              </DropdownMenuItem>
              {collectionCase && (
                <DropdownMenuItem onClick={() => setExpanded(p => !p)}>
                  {expanded ? "Close" : "Log Activity / PTP"}
                </DropdownMenuItem>
              )}
              {!collectionCase && (
                <DropdownMenuItem disabled className="text-muted-foreground">
                  No collection case
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>

      {expanded && collectionCase && (
        <TableRow>
          <TableCell colSpan={14} className="p-0 bg-muted/10">
            <InlineCollectionsPanel collectionCase={collectionCase} onClose={() => setExpanded(false)} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
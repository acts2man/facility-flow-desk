import React from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * BillingFiltersBar — Payer + Facility filters side by side.
 * Replaces PayerFilterBar in billing tabs that need facility context.
 *
 * payerOptions:    Array<{ id: string, label: string }>
 * facilityOptions: Array<{ id: string, label: string }>  (derived from invoice.facility_id → Facility)
 * payerValue / onPayerChange
 * facilityValue / onFacilityChange
 */
export default function BillingFiltersBar({
  payerOptions = [],
  facilityOptions = [],
  payerValue = "all",
  onPayerChange,
  facilityValue = "all",
  onFacilityChange,
}) {
  const hasAnyActive = payerValue !== "all" || facilityValue !== "all";

  return (
    <div className="flex flex-wrap items-center gap-3 pb-3 border-b mb-3">
      {/* Payer filter */}
      <div className="flex items-center gap-2">
        <Label className="text-xs font-medium text-muted-foreground whitespace-nowrap">Payer:</Label>
        <Select value={payerValue} onValueChange={onPayerChange}>
          <SelectTrigger className="w-44 h-8 text-xs">
            <SelectValue placeholder="All Payers" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Payers</SelectItem>
            {payerOptions.map(p => (
              <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Facility filter */}
      <div className="flex items-center gap-2">
        <Label className="text-xs font-medium text-muted-foreground whitespace-nowrap">Facility:</Label>
        <Select value={facilityValue} onValueChange={onFacilityChange}>
          <SelectTrigger className="w-52 h-8 text-xs">
            <SelectValue placeholder="All Facilities" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {facilityOptions.map(f => (
              <SelectItem key={f.id} value={f.id}>{f.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {hasAnyActive && (
        <button
          onClick={() => { onPayerChange?.("all"); onFacilityChange?.("all"); }}
          className="text-xs text-muted-foreground hover:text-foreground underline"
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
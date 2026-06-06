import React from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * Shared payer filter bar used across all billing tabs.
 * payerOptions: Array<{ id: string, label: string }>
 * value: currently selected payer alias id or "all"
 * onChange: (value: string) => void
 */
export default function PayerFilterBar({ payerOptions = [], value, onChange }) {
  // Always render — never hide, even with 0 or 1 payer options
  return (
    <div className="flex flex-wrap items-center gap-2 pb-3 border-b mb-3">
      <Label className="text-xs font-medium text-muted-foreground whitespace-nowrap">Filter by Payer:</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-52 h-8 text-xs">
          <SelectValue placeholder="All Payers" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All Payers</SelectItem>
          {payerOptions.map(p => (
            <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value !== "all" && (
        <button
          onClick={() => onChange("all")}
          className="text-xs text-muted-foreground hover:text-foreground underline"
        >
          Clear
        </button>
      )}
    </div>
  );
}
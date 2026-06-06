import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { format, startOfMonth, endOfMonth, subMonths } from "date-fns";

export default function StatementFilters({ payerOptions, payerFilter, onPayerChange, facilityOptions = [], facilityFilter = "all", onFacilityChange, dateRange, onDateRangeChange }) {
  const handleDateModeChange = (mode) => {
    const today = new Date();
    let newRange = { mode, startDate: null, endDate: null };

    if (mode === "this_month") {
      newRange.startDate = format(startOfMonth(today), "yyyy-MM-dd");
      newRange.endDate = format(endOfMonth(today), "yyyy-MM-dd");
    } else if (mode === "last_month") {
      const lastMonth = subMonths(today, 1);
      newRange.startDate = format(startOfMonth(lastMonth), "yyyy-MM-dd");
      newRange.endDate = format(endOfMonth(lastMonth), "yyyy-MM-dd");
    }

    onDateRangeChange(newRange);
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 p-4 bg-muted/30 rounded-lg">
      {facilityOptions.length > 0 && (
        <div>
          <Label className="text-xs text-muted-foreground mb-1.5 block">Facility</Label>
          <Select value={facilityFilter} onValueChange={onFacilityChange}>
            <SelectTrigger className="text-sm h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Facilities</SelectItem>
              {facilityOptions.map(opt => (
                <SelectItem key={opt.id} value={opt.id}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div>
        <Label className="text-xs text-muted-foreground mb-1.5 block">Payer</Label>
        <Select value={payerFilter} onValueChange={onPayerChange}>
          <SelectTrigger className="text-sm h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Payers</SelectItem>
            {payerOptions.map(opt => (
              <SelectItem key={opt.id} value={opt.id}>{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div>
        <Label className="text-xs text-muted-foreground mb-1.5 block">Date Range</Label>
        <Select value={dateRange.mode || "all"} onValueChange={handleDateModeChange}>
          <SelectTrigger className="text-sm h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Dates</SelectItem>
            <SelectItem value="this_month">This Month</SelectItem>
            <SelectItem value="last_month">Last Month</SelectItem>
            <SelectItem value="custom">Custom Range</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {dateRange.mode === "custom" && (
        <>
          <div>
            <Label className="text-xs text-muted-foreground mb-1.5 block">Start Date</Label>
            <Input
              type="date"
              value={dateRange.startDate || ""}
              onChange={(e) => onDateRangeChange({ ...dateRange, startDate: e.target.value })}
              className="text-sm h-9"
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground mb-1.5 block">End Date</Label>
            <Input
              type="date"
              value={dateRange.endDate || ""}
              onChange={(e) => onDateRangeChange({ ...dateRange, endDate: e.target.value })}
              className="text-sm h-9"
            />
          </div>
        </>
      )}
    </div>
  );
}
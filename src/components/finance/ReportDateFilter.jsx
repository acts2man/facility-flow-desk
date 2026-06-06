import React, { useState } from "react";
import { format, startOfMonth, endOfMonth, startOfWeek, endOfWeek,
  subDays, subMonths, startOfQuarter, endOfQuarter, subQuarters } from "date-fns";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { CalendarDays } from "lucide-react";

// Reports that show data as of a single point in time
export const SNAPSHOT_REPORTS = [
  "ar_aging", "open_invoices", "outstanding_by_payer", "overdue_invoices",
  "ar_detail", "insurance_policies", "lic_602_compliance",
  "collections_activity", "followup_required", "promise_to_pay", "broken_promises",
];

// Reports that cover a time period (start + end date)
export const PERIOD_REPORTS = [
  "all_invoices", "payment_summary", "pl", "bad_debt",
];

export function getReportDateMode(reportType) {
  if (SNAPSHOT_REPORTS.includes(reportType)) return "snapshot";
  if (PERIOD_REPORTS.includes(reportType)) return "period";
  return null; // no report selected yet
}

const today = () => format(new Date(), "yyyy-MM-dd");

const QUICK_SELECTS_SNAPSHOT = [
  { label: "Today",     getValue: () => ({ asOf: today() }) },
  { label: "Yesterday", getValue: () => ({ asOf: format(subDays(new Date(), 1), "yyyy-MM-dd") }) },
  { label: "Last Month End", getValue: () => ({ asOf: format(endOfMonth(subMonths(new Date(), 1)), "yyyy-MM-dd") }) },
  { label: "Last Quarter End", getValue: () => ({ asOf: format(endOfQuarter(subQuarters(new Date(), 1)), "yyyy-MM-dd") }) },
];

const QUICK_SELECTS_PERIOD = [
  { label: "All Dates",    getValue: () => ({ startDate: "", endDate: "" }) },
  { label: "This Month",   getValue: () => ({ startDate: format(startOfMonth(new Date()), "yyyy-MM-dd"), endDate: format(endOfMonth(new Date()), "yyyy-MM-dd") }) },
  { label: "Last Month",   getValue: () => ({ startDate: format(startOfMonth(subMonths(new Date(), 1)), "yyyy-MM-dd"), endDate: format(endOfMonth(subMonths(new Date(), 1)), "yyyy-MM-dd") }) },
  { label: "Last 30 Days", getValue: () => ({ startDate: format(subDays(new Date(), 30), "yyyy-MM-dd"), endDate: today() }) },
  { label: "Last 90 Days", getValue: () => ({ startDate: format(subDays(new Date(), 90), "yyyy-MM-dd"), endDate: today() }) },
  { label: "This Quarter", getValue: () => ({ startDate: format(startOfQuarter(new Date()), "yyyy-MM-dd"), endDate: format(endOfQuarter(new Date()), "yyyy-MM-dd") }) },
  { label: "Last Quarter", getValue: () => ({ startDate: format(startOfQuarter(subQuarters(new Date(), 1)), "yyyy-MM-dd"), endDate: format(endOfQuarter(subQuarters(new Date(), 1)), "yyyy-MM-dd") }) },
];

/**
 * Smart date filter that adapts based on the selected report type.
 *
 * Props:
 *   reportType   - current report type id
 *   asOf         - string (yyyy-MM-dd)
 *   startDate    - string (yyyy-MM-dd) or ""
 *   endDate      - string (yyyy-MM-dd) or ""
 *   onAsOfChange      - (value: string) => void
 *   onStartDateChange - (value: string) => void
 *   onEndDateChange   - (value: string) => void
 */
export default function ReportDateFilter({
  reportType,
  asOf,
  startDate,
  endDate,
  onAsOfChange,
  onStartDateChange,
  onEndDateChange,
}) {
  const mode = getReportDateMode(reportType);
  const [activeQuick, setActiveQuick] = useState(null);

  if (!mode) return null;

  const applyPeriodQuick = (item) => {
    const vals = item.getValue();
    onStartDateChange(vals.startDate);
    onEndDateChange(vals.endDate);
    setActiveQuick(item.label);
  };

  const applySnapshotQuick = (item) => {
    const vals = item.getValue();
    onAsOfChange(vals.asOf);
    setActiveQuick(item.label);
  };

  if (mode === "snapshot") {
    return (
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">As Of Date</Label>
        <div className="flex items-center gap-2 flex-wrap">
          <Input
            type="date"
            value={asOf}
            onChange={e => { onAsOfChange(e.target.value); setActiveQuick(null); }}
            className="h-8 text-xs w-36"
          />
          <div className="flex items-center gap-1 flex-wrap">
            {QUICK_SELECTS_SNAPSHOT.map(item => (
              <Button
                key={item.label}
                variant={activeQuick === item.label ? "default" : "outline"}
                size="sm"
                className="h-7 text-xs px-2"
                onClick={() => applySnapshotQuick(item)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // period mode
  const isAllDates = !startDate && !endDate;

  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs flex items-center gap-1.5">
        <CalendarDays className="w-3.5 h-3.5" />
        Date Range
        {isAllDates && (
          <span className="ml-1 text-xs font-normal text-emerald-600 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0 leading-5">
            All Dates
          </span>
        )}
      </Label>
      <div className="flex items-center gap-2 flex-wrap">
        <Input
          type="date"
          value={startDate}
          placeholder="Start"
          onChange={e => { onStartDateChange(e.target.value); setActiveQuick(null); }}
          className="h-8 text-xs w-36"
        />
        <span className="text-xs text-muted-foreground">to</span>
        <Input
          type="date"
          value={endDate}
          placeholder="End"
          onChange={e => { onEndDateChange(e.target.value); setActiveQuick(null); }}
          className="h-8 text-xs w-36"
        />
        <div className="flex items-center gap-1 flex-wrap">
          {QUICK_SELECTS_PERIOD.map(item => (
            <Button
              key={item.label}
              variant={activeQuick === item.label || (item.label === "All Dates" && isAllDates && !activeQuick) ? "default" : "outline"}
              size="sm"
              className="h-7 text-xs px-2"
              onClick={() => applyPeriodQuick(item)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
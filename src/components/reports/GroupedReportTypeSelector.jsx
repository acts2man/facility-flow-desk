import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel } from "@/components/ui/select";

// Same look and shape as the Financial Reports picker
// (src/components/finance/ReportTypeSelector.jsx), driven by props so any report
// list can use it: Placement Reports and Care Home Reports both render this one
// component. `reports` is already filtered to what this seat may run
// ({ id, label, group }[]); headings follow each report's `group`.
export default function GroupedReportTypeSelector({ value, onChange, reports }) {
  const selected = reports.find(r => r.id === value);
  const groups = [...new Set(reports.map(r => r.group))];

  return (
    <div className="flex items-center gap-3">
      <span className="text-sm font-medium text-muted-foreground whitespace-nowrap">Report Type</span>
      <Select value={value || ""} onValueChange={onChange}>
        <SelectTrigger className="w-64 h-9 font-medium border-2 transition-all border-amber-400 bg-amber-50 text-amber-900">
          <SelectValue placeholder="Select a Report">{selected?.label || <span className="text-muted-foreground font-normal">Select a Report</span>}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {groups.map(group => (
            <SelectGroup key={group}>
              <SelectLabel className="text-xs font-bold uppercase tracking-wide text-muted-foreground px-2 py-1.5">
                {group}
              </SelectLabel>
              {reports.filter(r => r.group === group).map(r => (
                <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

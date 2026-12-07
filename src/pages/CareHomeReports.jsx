import React, { Suspense, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import GroupedReportTypeSelector from "@/components/reports/GroupedReportTypeSelector";
import { allowedCareHomeReports, resolveCareHomeReport } from "@/lib/careHomeReports";
import { careHomeOptions, careHomeLabel, selectedHomeNumber, ALL_HOMES, recentWeeks, weekRangeLabel } from "@/lib/careHomeReportControls";
import { todayLA } from "@/lib/dateLA";

// Care Home Reports (/care-home-reports): a report picker in the shape of Financial Reports (header, one controls
// card, Report Type dropdown with group headings, then the report), with a Home picker and a Week picker where
// Financial Reports has "All Entities". The list of reports, and each report's own gate, is
// src/lib/careHomeReports.js; the page and the menu item are open to a seat exactly when it can open at least one.
// Nothing here is specific to one report: a new report is one entry in that list (docs/CARE_HOME_REPORTS.md).
//
// Each report's screen is loaded on demand from the entry's `load()` and receives { week, homeNumber, homeLabel }.
const screens = new Map();
function screenFor(entry) {
  if (!screens.has(entry.id)) screens.set(entry.id, React.lazy(entry.load));
  return screens.get(entry.id);
}

export default function CareHomeReports() {
  const { functionalRole } = useAuth();
  const auth = { functionalRole };
  const reports = allowedCareHomeReports(auth);

  const [reportType, setReportType] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("report");
    return resolveCareHomeReport(fromUrl, auth);
  });
  const weeks = useMemo(() => recentWeeks(todayLA()), []);
  const [week, setWeek] = useState(weeks[0].value);
  const [homeId, setHomeId] = useState(ALL_HOMES);

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const homes = useMemo(() => careHomeOptions(facilities), [facilities]);
  const homeNumber = selectedHomeNumber(homeId, homes);
  const picked = homes.find((h) => h.id === homeId);

  const choose = (id) => {
    setReportType(id);
    const p = new URLSearchParams(window.location.search);
    p.set("report", id);
    window.history.replaceState(null, "", `${window.location.pathname}?${p.toString()}`);
  };

  const active = reports.find((r) => r.id === reportType);
  const Screen = active ? screenFor(active) : null;

  return (
    <div>
      <PageHeader title="Care Home Reports" description="Reports by care home" />

      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end gap-3">
            <GroupedReportTypeSelector value={active?.id} onChange={choose} reports={reports} />

            <div className="min-w-52">
              <Label className="text-xs mb-1 block">Home</Label>
              <Select value={homeId} onValueChange={setHomeId}>
                <SelectTrigger className="h-9" data-testid="home-picker"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_HOMES}>All Homes</SelectItem>
                  {homes.map((h) => <SelectItem key={h.id} value={h.id}>{careHomeLabel(h)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="min-w-64">
              <Label className="text-xs mb-1 block">Week</Label>
              <Select value={week} onValueChange={setWeek}>
                <SelectTrigger className="h-9" data-testid="week-picker"><SelectValue>{weeks.find((w) => w.value === week)?.label || weekRangeLabel(week)}</SelectValue></SelectTrigger>
                <SelectContent>
                  {weeks.map((w) => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {!active && <p className="text-sm text-gray-500">You don't have access to any care home report.</p>}
      {active && (
        <Suspense fallback={<p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading...</p>}>
          <Screen week={week} homeNumber={homeNumber} homeLabel={picked ? careHomeLabel(picked) : ""} />
        </Suspense>
      )}
    </div>
  );
}

import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, CalendarOff, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { getPayPeriod } from "@/lib/schedulingData";
import { getScheduleOverrides } from "@/lib/scheduleOverridesData";
import { formatNoticeDate, formatNoticeDates, reasonLabel } from "@/lib/unavailability";
import { exportCSV } from "@/lib/reportExporters";

// Every shift placed on a day a caregiver gave approved notice for.
//
// The office needs this as a list, not as a badge scattered across a 14-day
// board: overriding an approved notice is the one scheduling action that puts a
// caregiver on a day they said they could not work, and a pattern in it — one
// home, one Team Lead, one caregiver repeatedly — is only visible when the
// overrides are read together.
//
// SOURCE: schedule_assignment joined to staff, facility and time_off. NOT
// audit_log. See the header of lib/scheduleOverridesData.js for why.

const TZ = "America/Los_Angeles";

// Pacific date + time for the override stamp. Every timestamp the office reads
// in this app is Pacific (CLAUDE.md rule 10); a bare toLocaleString would render
// in the viewer's zone and quietly disagree with the board's tooltip.
function fmtStamp(ts) {
  if (!ts) return "";
  const s = String(ts).endsWith("Z") || /[+-]\d\d:?\d\d$/.test(String(ts)) ? ts : `${ts}Z`;
  const d = new Date(s);
  if (isNaN(d)) return "";
  return d.toLocaleString("en-US", {
    timeZone: TZ, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export default function ScheduleOverridesReport({ staffById = {}, facById = {}, homes = [], llcOptions = [] }) {
  const [range, setRange] = useState({ start: "", end: "" });
  const [llcFilter, setLlcFilter] = useState("all");
  const [homeFilter, setHomeFilter] = useState("all");
  const [caregiverFilter, setCaregiverFilter] = useState("all");

  // Default to the current pay period, matching the Exceptions tab beside it.
  const periodQ = useQuery({ queryKey: ["overrides-payperiod"], queryFn: () => getPayPeriod(null) });
  useEffect(() => {
    if (periodQ.data && !range.start && !range.end) {
      setRange({ start: periodQ.data.period_start, end: periodQ.data.period_end });
    }
  }, [periodQ.data, range.start, range.end]);

  const overridesQ = useQuery({
    queryKey: ["schedule-overrides", range.start, range.end],
    queryFn: () => getScheduleOverrides(range.start, range.end),
    enabled: !!range.start && !!range.end,
  });

  // Resolve display names. The HOME column uses facById[...].name, which
  // getSchedulingBootstrap has already stripped of the UI-only "#NN" prefix —
  // this report names homes, never numbers them.
  const enriched = useMemo(() => (overridesQ.data || []).map((r) => {
    const home = facById[r.facility_id] || null;
    const staff = r.staff_id ? staffById[r.staff_id] : null;
    return {
      ...r,
      staffKey: r.staff_id || "unlinked",
      staffName: staff?.name || "Unassigned",
      homeName: home?.name || "—",
      llcId: home?.llc_id || null,
      noticeDates: r.notice_starts_on
        ? formatNoticeDates(r.notice_starts_on, r.notice_ends_on)
        : "—",
      noticeReasonLabel: reasonLabel(r.notice_reason) || "—",
      dateLabel: formatNoticeDate(r.service_date) || r.service_date,
    };
  }), [overridesQ.data, facById, staffById]);

  const homeOptions = useMemo(
    () => homes.filter((h) => llcFilter === "all" || h.llc_id === llcFilter),
    [homes, llcFilter],
  );

  const caregiverOptions = useMemo(() => {
    const map = new Map();
    enriched.forEach((r) => { if (!map.has(r.staffKey)) map.set(r.staffKey, r.staffName); });
    return [...map.entries()].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [enriched]);

  const filtered = useMemo(() => enriched.filter((r) =>
    (llcFilter === "all" || r.llcId === llcFilter) &&
    (homeFilter === "all" || r.facility_id === homeFilter) &&
    (caregiverFilter === "all" || r.staffKey === caregiverFilter)), [enriched, llcFilter, homeFilter, caregiverFilter]);

  const onExport = () => {
    const headers = [
      "Date", "Caregiver", "Home", "Notice Dates", "Reason", "Overridden By", "Overridden At",
    ];
    const rows = filtered.map((r) => [
      r.service_date,
      r.staffName,
      r.homeName,
      r.noticeDates,
      r.reason,
      r.overridden_by_name || "",
      fmtStamp(r.overridden_at),
    ]);
    exportCSV({ filename: `schedule-overrides-${range.start}_to_${range.end}`, headers, rows });
  };

  const loading = overridesQ.isLoading || (!range.start && periodQ.isLoading);

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <p>
          Every shift scheduled on a day the caregiver gave notice for and the office
          approved. Each one required a Team Lead, Home Director or executive to type a
          reason and confirm the caregiver had agreed to work. The notices themselves are
          still approved — an override does not change them.
        </p>
      </div>

      <Card>
        <CardContent className="grid grid-cols-1 gap-3 pt-6 md:grid-cols-3 lg:grid-cols-5">
          <div>
            <Label className="text-xs text-muted-foreground">From</Label>
            <Input
              type="date"
              value={range.start}
              onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))}
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">To</Label>
            <Input
              type="date"
              value={range.end}
              onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))}
            />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">LLC</Label>
            <Select value={llcFilter} onValueChange={(v) => { setLlcFilter(v); setHomeFilter("all"); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {llcOptions.map((o) => (
                  <SelectItem key={o.llc_id} value={o.llc_id}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Home</Label>
            <Select value={homeFilter} onValueChange={setHomeFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All homes</SelectItem>
                {homeOptions.map((h) => (
                  <SelectItem key={h.id} value={h.id}>{h.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Caregiver</Label>
            <Select value={caregiverFilter} onValueChange={setCaregiverFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All caregivers</SelectItem>
                {caregiverOptions.map((c) => (
                  <SelectItem key={c.key} value={c.key}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {overridesQ.error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load: {overridesQ.error.message || String(overridesQ.error)}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarOff className="h-4 w-4 text-amber-600" />
            Schedule Overrides ({filtered.length})
          </CardTitle>
          <Button variant="outline" size="sm" className="gap-2" onClick={onExport} disabled={!filtered.length}>
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex h-48 items-center justify-center">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-slate-200 border-t-slate-800" />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Caregiver</TableHead>
                    <TableHead>Home</TableHead>
                    <TableHead>Notice Dates</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Overridden By</TableHead>
                    <TableHead>Overridden At</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                        No shifts were scheduled over approved time off in this range.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filtered.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="whitespace-nowrap">{r.dateLabel}</TableCell>
                        <TableCell className="font-medium">{r.staffName}</TableCell>
                        <TableCell>{r.homeName}</TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {r.noticeDates}
                          {r.noticeReasonLabel !== "—" && (
                            <span className="block text-xs text-muted-foreground">{r.noticeReasonLabel}</span>
                          )}
                        </TableCell>
                        <TableCell className="max-w-md text-sm">{r.reason || "—"}</TableCell>
                        <TableCell className="text-sm">
                          {r.overridden_by_name
                            || <span className="text-muted-foreground">Not recorded</span>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                          {fmtStamp(r.overridden_at) || "—"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

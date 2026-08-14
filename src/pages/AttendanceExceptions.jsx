import React, { useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Download, AlertTriangle, Clock, UserX, PhoneOff, Info, FileClock } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ScheduleOverridesReport from "@/components/scheduling/ScheduleOverridesReport";
import { getPayPeriod, getSchedulingBootstrap } from "@/lib/schedulingData";
import {
  getAttendanceExceptions,
  CATEGORIES,
  CATEGORY_ORDER,
  formatTimeStr,
  formatInstantClock,
  TZ,
} from "@/lib/attendanceExceptionsData";
import { exportCSV } from "@/lib/reportExporters";

// Per-category visual treatment. NCNS is the loud one — and it is now the ONLY
// loud one, because it is now the only category that actually asserts a no-show.
// NO_TIMESHEET is deliberately styled as neutral admin work (slate, document
// icon): it is a missing document, not a missing person, and must not read as an
// accusation at a glance.
const CAT_STYLE = {
  NCNS: { badge: "bg-red-600 text-white", card: "border-red-300 bg-red-50", text: "text-red-700", icon: PhoneOff },
  ABSENT: { badge: "bg-amber-100 text-amber-800", card: "border-amber-200", text: "text-amber-700", icon: UserX },
  LATE: { badge: "bg-yellow-100 text-yellow-800", card: "border-yellow-200", text: "text-yellow-700", icon: Clock },
  NO_RESPONSE: { badge: "bg-slate-200 text-slate-700", card: "border-slate-200", text: "text-slate-600", icon: AlertTriangle },
  NO_TIMESHEET: { badge: "bg-slate-100 text-slate-700", card: "border-slate-200", text: "text-slate-600", icon: FileClock },
};

// A short human detail per exception row. `ex.docNoun` is the LLC's own name for
// the document ("Activity Log", "Time Log", …) — caregivers here are 1099
// contractors and several LLCs never use the word "timesheet".
function detailFor(ex) {
  if (ex.category === "LATE") {
    const arr = ex.expected_arrival ? `Expected ${formatTimeStr(ex.expected_arrival)}` : "Expected arrival not given";
    const late = ex.minutes_late != null ? ` · ${ex.minutes_late} min late` : "";
    return arr + late;
  }
  if (ex.category === "ABSENT") return ex.absence_reason || "No reason given";
  if (ex.category === "NCNS") {
    // Only ever reached for a RECORDED no-show, so the detail can name its source.
    return ex.exception_reason?.trim()
      || (ex.exception_type === "no_call_no_show"
        ? "Office-flagged no-call-no-show"
        : "Recorded no-show");
  }
  if (ex.category === "NO_TIMESHEET") {
    const noun = ex.docNoun || "Timesheet";
    // The confirmed ack is worth surfacing: it is positive evidence that this row
    // is paperwork, not attendance.
    return ex.ack_status === "confirmed"
      ? `${noun} not submitted · caregiver confirmed this shift`
      : `${noun} not submitted`;
  }
  return "No pre-shift response";
}

// Stable per-caregiver key (linked staff, else the display fallback name).
const staffKeyOf = (ex) => ex.staff_id || `name:${ex.source_name || "unassigned"}`;

// ── Why this page has no PayrollAccessGuard ─────────────────────────────────
// It used to be wrapped in <PayrollAccessGuard requireAction="read">, i.e.
// canViewPayRates — the same misapplied gate that /training-dashboard and
// /timecard-approval have already been freed from. This page contains NO pay
// data: every column is attendance (category, date, home, LLC, scheduled times,
// ack) and so is the CSV export. There is no rate, gross, net or total to
// protect, so the guard protected nothing while locking out the Team Leads
// (compliance_manager) and Home Directors whose job this queue is.
//
// Access is now the ordinary route ACL (canAccess in lib/permissions.js) plus
// the "Workforce:attendance-exceptions" tab grant — which is what
// tabAccessConfig.js already said this page was: a Workforce child, deliberately
// NOT one of the payroll children. The genuinely pay-bearing pages
// (/payroll-dashboard, /payout-preview, /contractor-disbursement-export,
// /contractors) keep PayrollAccessGuard, untouched.
//
// If a money-bearing column is ever added here, gate THAT column on
// canViewPayRates — do not re-gate the whole page.

export default function AttendanceExceptions() {
  // Two reports on one screen. Schedule Overrides lives here rather than on a new
  // top-level page because it answers the same question this one does — what
  // happened to the roster that was not the plan — and because the office
  // already comes here for that. Its filters and data are entirely its own.
  const [tab, setTab] = useState("exceptions");
  const [range, setRange] = useState({ start: "", end: "" });
  const [llcFilter, setLlcFilter] = useState("all");
  const [homeFilter, setHomeFilter] = useState("all");
  const [caregiverFilter, setCaregiverFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [selectedStaff, setSelectedStaff] = useState(null);

  const bootstrapQ = useQuery({
    queryKey: ["attendance-bootstrap"],
    queryFn: getSchedulingBootstrap,
    staleTime: 5 * 60 * 1000,
  });
  const {
    staffById = {},
    facById = {},
    homes = [],
    llcOptions = [],
    docNounForFacility = null,
  } = bootstrapQ.data || {};

  // Default the date range to the current pay period once it loads.
  const periodQ = useQuery({ queryKey: ["attendance-payperiod"], queryFn: () => getPayPeriod(null) });
  useEffect(() => {
    if (periodQ.data && !range.start && !range.end) {
      setRange({ start: periodQ.data.period_start, end: periodQ.data.period_end });
    }
  }, [periodQ.data, range.start, range.end]);

  const exceptionsQ = useQuery({
    queryKey: ["attendance-exceptions", range.start, range.end],
    queryFn: () => getAttendanceExceptions(range.start, range.end),
    enabled: !!range.start && !!range.end,
  });

  // Enrich every exception with display names (never a raw llc_id or legal name).
  const enriched = useMemo(() => {
    const list = exceptionsQ.data?.exceptions || [];
    return list.map((ex) => {
      const home = facById[ex.facility_id] || null;
      const staff = ex.staff_id ? staffById[ex.staff_id] : null;
      return {
        ...ex,
        staffKey: staffKeyOf(ex),
        staffName: staff?.name || ex.source_name || "Unassigned",
        homeName: home ? `H${home.home_number} · ${home.name}` : "—",
        homeId: ex.facility_id,
        llcId: home?.llc_id || null,
        llcLabel: home?.llc_label || "—",
        // This LLC's own word for the document, so the paperwork category never
        // says "timesheet" to an LLC that doesn't use that term.
        docNoun: docNounForFacility ? docNounForFacility(ex.facility_id) : "Timesheet",
      };
    });
  }, [exceptionsQ.data, facById, staffById, docNounForFacility]);

  // Home options constrained to the selected LLC.
  const homeOptions = useMemo(
    () => homes.filter((h) => llcFilter === "all" || h.llc_id === llcFilter),
    [homes, llcFilter],
  );

  // Caregiver options come from who actually has exceptions in range.
  const caregiverOptions = useMemo(() => {
    const map = new Map();
    enriched.forEach((ex) => { if (!map.has(ex.staffKey)) map.set(ex.staffKey, ex.staffName); });
    return [...map.entries()].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [enriched]);

  const filtered = useMemo(
    () =>
      enriched.filter(
        (ex) =>
          (llcFilter === "all" || ex.llcId === llcFilter) &&
          (homeFilter === "all" || ex.homeId === homeFilter) &&
          (caregiverFilter === "all" || ex.staffKey === caregiverFilter) &&
          (categoryFilter === "all" || ex.category === categoryFilter),
      ),
    [enriched, llcFilter, homeFilter, caregiverFilter, categoryFilter],
  );

  // Category totals over the current view. Seeded from CATEGORY_ORDER so adding a
  // category can never leave a counter undefined.
  const zeroCounts = () => Object.fromEntries(CATEGORY_ORDER.map((k) => [k, 0]));

  const totals = useMemo(() => {
    const t = zeroCounts();
    filtered.forEach((ex) => { t[ex.category] += 1; });
    return t;
  }, [filtered]);

  // Per-caregiver rollup, worst-first. `score` is severity-weighted and
  // NO_TIMESHEET carries weight 0, so a pile of unfiled paperwork can never push
  // a caregiver up this list — only recorded attendance events do that. Ties fall
  // back to attendance-event count (not total rows) for the same reason.
  const rollup = useMemo(() => {
    const by = new Map();
    filtered.forEach((ex) => {
      let r = by.get(ex.staffKey);
      if (!r) {
        r = { key: ex.staffKey, name: ex.staffName, ...zeroCounts(), total: 0, attendanceTotal: 0, score: 0 };
        by.set(ex.staffKey, r);
      }
      r[ex.category] += 1;
      r.total += 1;
      if (CATEGORIES[ex.category].attendance) r.attendanceTotal += 1;
      r.score += CATEGORIES[ex.category].weight;
    });
    return [...by.values()].sort(
      (a, b) =>
        b.score - a.score ||
        b.attendanceTotal - a.attendanceTotal ||
        a.name.localeCompare(b.name),
    );
  }, [filtered]);

  // Drill-in: the selected caregiver's individual dated exceptions, newest first.
  const drillRows = useMemo(() => {
    if (!selectedStaff) return [];
    return filtered
      .filter((ex) => ex.staffKey === selectedStaff)
      .sort((a, b) => (a.service_date < b.service_date ? 1 : -1));
  }, [filtered, selectedStaff]);

  const selectedName = caregiverOptions.find((c) => c.key === selectedStaff)?.name
    || rollup.find((r) => r.key === selectedStaff)?.name
    || "";

  const resetDrill = () => setSelectedStaff(null);

  const onExport = () => {
    const headers = [
      "Caregiver", "Date", "Home", "LLC", "Category", "Detail",
      "Scheduled Start", "Scheduled End", "Ack Recorded",
    ];
    const rows = filtered
      .slice()
      .sort((a, b) =>
        b.category.localeCompare(a.category) ||
        a.staffName.localeCompare(b.staffName) ||
        (a.service_date < b.service_date ? 1 : -1),
      )
      .map((ex) => [
        ex.staffName,
        ex.service_date,
        ex.homeName,
        ex.llcLabel,
        CATEGORIES[ex.category].label,
        detailFor(ex),
        formatInstantClock(ex.shift_start),
        formatInstantClock(ex.shift_end),
        ex.ack_at ? new Date(ex.ack_at).toLocaleString("en-US", { timeZone: TZ }) : "",
      ]);
    exportCSV({ filename: `attendance-exceptions-${range.start}_to_${range.end}`, headers, rows });
  };

  const loading = bootstrapQ.isLoading || exceptionsQ.isLoading || (!range.start && periodQ.isLoading);
  const err = bootstrapQ.error || exceptionsQ.error;

  const summaryCards = CATEGORY_ORDER.map((key) => ({ key, label: CATEGORIES[key].label }));

  return (
    <>
      <PageHeader
        title="Attendance Exceptions"
        description="Caregiver pre-shift responses and no-shows. All times Pacific."
      >
        {/* Scoped to the Exceptions tab: the Overrides tab exports its own,
            differently-shaped rows from its own card header. */}
        {tab === "exceptions" && (
          <Button variant="outline" className="gap-2" onClick={onExport} disabled={!filtered.length}>
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
        )}
      </PageHeader>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="exceptions">Attendance Exceptions</TabsTrigger>
          <TabsTrigger value="overrides">Schedule Overrides</TabsTrigger>
        </TabsList>

        <TabsContent value="overrides">
          <ScheduleOverridesReport
            staffById={staffById}
            facById={facById}
            homes={homes}
            llcOptions={llcOptions}
          />
        </TabsContent>

        <TabsContent value="exceptions">
      {/* How each category is evidenced — the distinction this page turns on. */}
      <div className="mb-4 flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div className="space-y-1.5">
          <p>
            <strong>No-Call No-Show, Absent and Late are only ever shown when they were actually
            recorded</strong> — an office no-show flag, or the caregiver's own pre-shift response. They are
            never inferred from a missing document.
          </p>
          <p>
            <strong>Timesheet Not Submitted is a paperwork gap, not an absence.</strong> The shift is over
            and no timesheet has been filed for it. That says nothing about whether the caregiver worked,
            and most of these are shifts that were worked normally while the electronic-timesheet rollout
            catches up. Do not read this column as attendance.
          </p>
          <p className="text-blue-700">
            Late / Absent / Confirmed acks are stored identically whether a caregiver reported them from
            their emailed link or the office recorded them from the Scheduling board — there is no column
            yet to tell the two apart (a dedicated <code className="rounded bg-blue-100 px-1">ack_source</code>{" "}
            column is proposed).
          </p>
        </div>
      </div>

      {/* Filters */}
      <Card className="mb-6">
        <CardContent className="grid grid-cols-1 gap-3 pt-6 md:grid-cols-3 lg:grid-cols-6">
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
                  <SelectItem key={h.id} value={h.id}>H{h.home_number} · {h.name}</SelectItem>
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
          <div>
            <Label className="text-xs text-muted-foreground">Category</Label>
            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {CATEGORY_ORDER.map((k) => (
                  <SelectItem key={k} value={k}>{CATEGORIES[k].label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Summary cards — NCNS prominent */}
      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
        {summaryCards.map(({ key, label }) => {
          const s = CAT_STYLE[key];
          const Icon = s.icon;
          const isNcns = key === "NCNS";
          return (
            <Card key={key} className={`${s.card} ${isNcns ? "ring-2 ring-red-400" : ""}`}>
              <CardHeader className="pb-2">
                <CardTitle className={`flex items-center gap-2 text-sm font-medium ${s.text}`}>
                  <Icon className="h-4 w-4" />
                  {label}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className={`font-bold ${s.text} ${isNcns ? "text-4xl" : "text-2xl"}`}>{totals[key]}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {err && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load: {err.message || String(err)}
        </div>
      )}

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-slate-200 border-t-slate-800" />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Per-caregiver rollup */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                By caregiver ({rollup.length}) — worst first
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Caregiver</TableHead>
                    <TableHead className="text-center text-red-700">NCNS</TableHead>
                    <TableHead className="text-center">Absent</TableHead>
                    <TableHead className="text-center">Late</TableHead>
                    <TableHead className="text-center">No Response</TableHead>
                    {/* Separated and captioned so it never reads as an attendance column. */}
                    <TableHead className="border-l text-center font-normal text-muted-foreground">
                      No Timesheet
                      <span className="block text-[10px] font-normal">paperwork</span>
                    </TableHead>
                    <TableHead className="text-center">Total</TableHead>
                    <TableHead className="w-8" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rollup.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                        No attendance exceptions in this range.
                      </TableCell>
                    </TableRow>
                  ) : (
                    rollup.map((r) => (
                      <TableRow
                        key={r.key}
                        className={`cursor-pointer ${selectedStaff === r.key ? "bg-muted/60" : ""}`}
                        onClick={() => setSelectedStaff(selectedStaff === r.key ? null : r.key)}
                      >
                        <TableCell className="font-medium">{r.name}</TableCell>
                        <TableCell className="text-center">
                          {r.NCNS > 0
                            ? <Badge className="bg-red-600 text-white">{r.NCNS}</Badge>
                            : <span className="text-muted-foreground">0</span>}
                        </TableCell>
                        <TableCell className="text-center">{r.ABSENT || <span className="text-muted-foreground">0</span>}</TableCell>
                        <TableCell className="text-center">{r.LATE || <span className="text-muted-foreground">0</span>}</TableCell>
                        <TableCell className="text-center">{r.NO_RESPONSE || <span className="text-muted-foreground">0</span>}</TableCell>
                        <TableCell className="border-l text-center text-muted-foreground">{r.NO_TIMESHEET || 0}</TableCell>
                        <TableCell className="text-center font-semibold">{r.total}</TableCell>
                        <TableCell>
                          <ChevronRight
                            className={`h-4 w-4 text-muted-foreground transition-transform ${selectedStaff === r.key ? "rotate-90" : ""}`}
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Drill-in: one caregiver's individual dates */}
          {selectedStaff && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="text-base">{selectedName} — {drillRows.length} exception{drillRows.length === 1 ? "" : "s"}</CardTitle>
                <Button variant="ghost" size="sm" onClick={resetDrill}>Close</Button>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Home</TableHead>
                      <TableHead>LLC</TableHead>
                      <TableHead>Shift</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>Detail</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {drillRows.map((ex) => {
                      const s = CAT_STYLE[ex.category];
                      return (
                        <TableRow key={ex.id}>
                          <TableCell>{ex.service_date}</TableCell>
                          <TableCell>{ex.homeName}</TableCell>
                          <TableCell>{ex.llcLabel}</TableCell>
                          <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                            {formatInstantClock(ex.shift_start)} – {formatInstantClock(ex.shift_end)}
                          </TableCell>
                          <TableCell>
                            <Badge className={s.badge}>{CATEGORIES[ex.category].short}</Badge>
                          </TableCell>
                          <TableCell className="text-sm">{detailFor(ex)}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </div>
      )}
        </TabsContent>
      </Tabs>
    </>
  );
}

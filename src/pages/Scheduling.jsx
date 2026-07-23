import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { eachDayOfInterval, parseISO, format, getDay } from "date-fns";
import { Coffee, Download, AlertTriangle, CopyPlus, Users } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { schedulingCaps } from "@/components/scheduling/permissions";
import PayPeriodHeader from "@/components/scheduling/PayPeriodHeader";
import ScheduleGrid from "@/components/scheduling/ScheduleGrid";
import CellActionsDialog from "@/components/scheduling/CellActionsDialog";
import BreakWindowsPanel from "@/components/scheduling/BreakWindowsPanel";
import CopyLastWeekDialog from "@/components/scheduling/CopyLastWeekDialog";
import CaregiverDetailPanel from "@/components/scheduling/CaregiverDetailPanel";
import AvailableStaffPanel from "@/components/scheduling/AvailableStaffPanel";
import PayoutPreviewPanel from "@/components/scheduling/PayoutPreviewPanel";
import { exportCSV } from "@/lib/reportExporters";
import { computeDoublePayWarnings } from "@/lib/schedulingValidation";
import {
  getPayPeriod,
  getSchedulingBootstrap,
  getPeriodAssignments,
  getPayCycleSetting,
  createAssignment,
  moveAssignment,
  removeAssignmentGuarded,
} from "@/lib/schedulingData";

const MAX_SLOTS = 4;
// Lowest unused slot 1..4 for a cell's current rows, or 0 when the cell is full.
function nextFreeSlot(rows) {
  const used = new Set((rows || []).map((r) => r.slot));
  for (let s = 1; s <= MAX_SLOTS; s++) if (!used.has(s)) return s;
  return 0;
}

// Shift a YYYY-MM-DD by N days (UTC calendar arithmetic → no DST slips).
function shiftISO(iso, days) {
  const [Y, M, D] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, "0");
  const dd = `${dt.getUTCDate()}`.padStart(2, "0");
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

// Build the ordered day columns for the period [startISO, endISO].
function buildDays(startISO, endISO) {
  if (!startISO || !endISO) return [];
  return eachDayOfInterval({ start: parseISO(startISO), end: parseISO(endISO) }).map((d) => {
    const dow = getDay(d); // 0=Sun … 6=Sat
    return {
      iso: format(d, "yyyy-MM-dd"),
      dow: format(d, "EEE"),
      label: format(d, "MMM d"),
      weekend: dow === 0 || dow === 6,
    };
  });
}

export default function Scheduling() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const caps = useMemo(() => schedulingCaps({ functionalRole, user }), [functionalRole, user]);

  // Anchor date inside the displayed period. null → current period (today).
  const [anchor, setAnchor] = useState(null);
  // Grid filters.
  const [llcFilter, setLlcFilter] = useState("all");
  const [homeFilter, setHomeFilter] = useState("all");
  const [search, setSearch] = useState("");
  // Cell dialog + breaks panel state.
  const [selectedCell, setSelectedCell] = useState(null); // { home, day }
  const [breaksOpen, setBreaksOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [caregiver, setCaregiver] = useState(null); // staff obj for detail panel
  const [showStaffRail, setShowStaffRail] = useState(false);

  const bootstrapQ = useQuery({
    queryKey: ["sched-bootstrap"],
    queryFn: getSchedulingBootstrap,
    staleTime: 5 * 60 * 1000,
  });

  const settingQ = useQuery({
    queryKey: ["sched-cycle-setting"],
    queryFn: getPayCycleSetting,
    staleTime: 5 * 60 * 1000,
  });

  const periodQ = useQuery({
    queryKey: ["sched-payperiod", anchor],
    queryFn: () => getPayPeriod(anchor),
    placeholderData: keepPreviousData,
  });
  const period = periodQ.data;

  const assignmentsQ = useQuery({
    queryKey: ["sched-assignments", period?.period_start, period?.period_end],
    queryFn: () => getPeriodAssignments(period.period_start, period.period_end),
    enabled: !!period?.period_start && !!period?.period_end,
    placeholderData: keepPreviousData,
  });

  const days = useMemo(
    () => buildDays(period?.period_start, period?.period_end),
    [period?.period_start, period?.period_end],
  );

  const {
    staffById = {},
    homes = [],
    facById = {},
    llcOptions = [],
    llcLabelFor = (x) => x,
  } = bootstrapQ.data || {};
  const staffList = useMemo(
    () => (bootstrapQ.data?.staff || []).filter((s) => s.status === "active"),
    [bootstrapQ.data],
  );

  // cellIndex: "facilityId|serviceDate" → assignment rows (already slot-sorted).
  const cellIndex = useMemo(() => {
    const idx = {};
    (assignmentsQ.data || []).forEach((row) => {
      const k = `${row.facility_id}|${row.service_date}`;
      (idx[k] || (idx[k] = [])).push(row);
    });
    return idx;
  }, [assignmentsQ.data]);

  // Step 4 — double-pay guard (pure helper; same staff, same LLC, same day).
  const { gridSet: warnGridSet, byDate: warnByDate } = useMemo(
    () => computeDoublePayWarnings(assignmentsQ.data || [], facById),
    [assignmentsQ.data, facById],
  );

  // Apply LLC / home / text filters to the grid rows.
  const filteredHomes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return homes.filter((h) => {
      if (llcFilter !== "all" && h.llc_id !== llcFilter) return false;
      if (homeFilter !== "all" && h.id !== homeFilter) return false;
      if (q) {
        const hay = `h${h.home_number} ${h.name} ${h.llc_label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [homes, llcFilter, homeFilter, search]);

  const loadError = bootstrapQ.error || periodQ.error || assignmentsQ.error;
  if (loadError) {
    console.error("[Scheduling] load error", loadError);
  }

  const refreshAssignments = () =>
    qc.invalidateQueries({ queryKey: ["sched-assignments", period?.period_start, period?.period_end] });

  // Assignment row lookup by id — needed to resolve a dragged chip on drop.
  const assignmentsById = useMemo(() => {
    const idx = {};
    (assignmentsQ.data || []).forEach((r) => { idx[r.id] = r; });
    return idx;
  }, [assignmentsQ.data]);

  // Click a caregiver chip → open the detail panel. Unlinked spreadsheet rows
  // (no staff_id) open with a stub so the panel can explain the missing link.
  const onChipClick = (row) => {
    if (row.staff_id && staffById[row.staff_id]) setCaregiver(staffById[row.staff_id]);
    else setCaregiver({ id: null, name: row.source_name || "Unassigned", role: "", aka: [] });
  };

  // Remove a single assigned chip (x-on-hover in the grid). Guarded: if a
  // timesheet already exists for that staff+facility+day the delete is refused
  // and the user is pointed at the Timesheets screen. Otherwise the row is
  // deleted and the cell refreshes.
  const onChipRemove = async (row) => {
    if (!caps.canManage) return;
    try {
      await removeAssignmentGuarded(row);
      toast({ title: "Removed from shift" });
      await refreshAssignments();
    } catch (err) {
      console.error("[Scheduling] remove failed:", err);
      const timecard = err?.code === "TIMECARD_EXISTS";
      toast({
        variant: "destructive",
        title: timecard ? "Timesheet already submitted" : "Remove failed",
        description: err?.message || err?.details || String(err),
      });
    }
  };

  // Drop onto a cell: assign (from the staff rail) or move (a dragged chip).
  // Slot is the lowest free value 1..4; a full cell is refused, never slot-hopped
  // (UNIQUE(facility_id, service_date, slot) is respected). Conflicts surface.
  const onCellDrop = async (home, day, payload) => {
    if (!caps.canManage || !payload) return;
    const targetRows = cellIndex[`${home.id}|${day.iso}`] || [];

    try {
      if (payload.type === "assign") {
        const staff = staffById[payload.staffId];
        if (!staff) return;
        const slot = nextFreeSlot(targetRows);
        if (!slot) {
          toast({ variant: "destructive", title: "Cell is full", description: `All ${MAX_SLOTS} slots are filled — free one first.` });
          return;
        }
        await createAssignment({
          facility_id: home.id,
          service_date: day.iso,
          slot,
          staff_id: staff.id,
          source_name: staff.name,
        });
        toast({ title: `Assigned ${staff.name}` });
      } else if (payload.type === "move") {
        const row = assignmentsById[payload.id];
        if (!row) return;
        if (row.facility_id === home.id && row.service_date === day.iso) return; // same cell
        const slot = nextFreeSlot(targetRows);
        if (!slot) {
          toast({ variant: "destructive", title: "Cell is full", description: `All ${MAX_SLOTS} slots are filled — free one first.` });
          return;
        }
        await moveAssignment(row, { facility_id: home.id, service_date: day.iso, slot });
        toast({ title: "Assignment moved" });
      } else {
        return;
      }
      await refreshAssignments();
    } catch (err) {
      console.error("[Scheduling] drop failed:", err);
      const conflict = err?.code === "23505" || /duplicate key|unique/i.test(err?.message || "");
      toast({
        variant: "destructive",
        title: conflict ? "Slot conflict" : "Move failed",
        description: conflict
          ? "That slot is already taken for this home and day. Try again."
          : err?.message || err?.details || String(err),
      });
    }
  };

  const goPrev = () => {
    if (period?.period_start) setAnchor(shiftISO(period.period_start, -1));
  };
  const goNext = () => {
    if (period?.period_end) setAnchor(shiftISO(period.period_end, 1));
  };

  // Live rows for the open cell (so the dialog reflects edits after refetch).
  const selectedRows = selectedCell
    ? cellIndex[`${selectedCell.home.id}|${selectedCell.day.iso}`] || []
    : [];

  // Step 7 — export the (filtered) grid for the current period to CSV.
  const exportGridCsv = () => {
    if (!period) return;
    const headers = [
      "Home", "Home #", "LLC", "Date", "Slot", "Staff", "Source Name", "Status",
      "Confirmed", "Confirmed By", "Locked", "Note", "Lead Note",
      "Break1 Start", "Break1 End", "Break2 Start", "Break2 End",
    ];
    const rows = [];
    filteredHomes.forEach((h) => {
      days.forEach((d) => {
        (cellIndex[`${h.id}|${d.iso}`] || []).forEach((r) => {
          const staff = r.staff_id ? staffById[r.staff_id] : null;
          rows.push([
            h.name, h.home_number, h.llc_label, d.iso, r.slot,
            staff ? staff.name : r.source_name || "", r.source_name || "", r.status || "",
            r.confirmed_at ? "Yes" : "No", r.confirmed_by || "", r.locked ? "Yes" : "No",
            r.note || "", r.lead_note || "",
            r.break_1_start || "", r.break_1_end || "", r.break_2_start || "", r.break_2_end || "",
          ]);
        });
      });
    });
    exportCSV({
      filename: `schedule_${period.period_start}_to_${period.period_end}`,
      headers,
      rows,
    });
  };

  const warnCount = warnGridSet.size;

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader
        title="Scheduling"
        description="Coverage grid, shift confirmation, breaks, and period payout preview."
      />

      <PayPeriodHeader
        payPeriod={period}
        loading={periodQ.isFetching}
        onPrev={goPrev}
        onNext={goNext}
      />

      {loadError && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load scheduling data: {loadError.message || String(loadError)}
        </div>
      )}

      <Tabs defaultValue="schedule" className="w-full">
        <TabsList>
          <TabsTrigger value="schedule">Schedule</TabsTrigger>
          <TabsTrigger value="payout">Payout Preview</TabsTrigger>
        </TabsList>

        <TabsContent value="schedule" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={llcFilter} onValueChange={setLlcFilter}>
              <SelectTrigger className="w-[200px]">
                <SelectValue placeholder="All LLCs" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {llcOptions.map((o) => (
                  <SelectItem key={o.llc_id} value={o.llc_id}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={homeFilter} onValueChange={setHomeFilter}>
              <SelectTrigger className="w-[200px]">
                <SelectValue placeholder="All homes" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All homes</SelectItem>
                {homes.map((h) => (
                  <SelectItem key={h.id} value={h.id}>
                    H{h.home_number} — {h.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              placeholder="Search homes…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-[180px]"
            />

            <div className="ml-auto flex items-center gap-2">
              {caps.canManage && (
                <>
                  <Button variant="outline" size="sm" onClick={() => setCopyOpen(true)} disabled={!period}>
                    <CopyPlus className="mr-2 h-4 w-4" /> Copy last week
                  </Button>
                  <Button
                    variant={showStaffRail ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => setShowStaffRail((v) => !v)}
                  >
                    <Users className="mr-2 h-4 w-4" /> Staff
                  </Button>
                </>
              )}
              <Button variant="outline" size="sm" onClick={() => setBreaksOpen(true)}>
                <Coffee className="mr-2 h-4 w-4" /> Breaks
              </Button>
              <Button variant="outline" size="sm" onClick={exportGridCsv} disabled={!period}>
                <Download className="mr-2 h-4 w-4" /> Export CSV
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>
              {filteredHomes.length} home{filteredHomes.length === 1 ? "" : "s"} · {days.length} days
            </span>
            {warnCount > 0 && (
              <span className="flex items-center gap-1 rounded bg-red-100 px-2 py-0.5 font-medium text-red-800">
                <AlertTriangle className="h-3.5 w-3.5" />
                {warnCount} double-pay warning{warnCount === 1 ? "" : "s"} (same staff, same LLC, same day)
              </span>
            )}
            {caps.canManage ? (
              <span>Click a name for details · click a cell to assign, confirm, lock, or note · drag to assign or move.</span>
            ) : (
              <span>Read-only view. Click a name for details.</span>
            )}
          </div>

          <div className="flex items-start gap-3">
            {caps.canManage && showStaffRail && (
              <AvailableStaffPanel
                staffList={staffList}
                onClose={() => setShowStaffRail(false)}
                onSelect={setCaregiver}
              />
            )}
            <div className="min-w-0 flex-1">
              <ScheduleGrid
                days={days}
                homes={filteredHomes}
                cellIndex={cellIndex}
                staffById={staffById}
                warnings={warnGridSet}
                loading={assignmentsQ.isLoading}
                canManage={caps.canManage}
                onCellClick={(home, day) => setSelectedCell({ home, day })}
                onChipClick={onChipClick}
                onChipRemove={onChipRemove}
                onCellDrop={onCellDrop}
              />
            </div>
          </div>
        </TabsContent>

        <TabsContent value="payout">
          <PayoutPreviewPanel period={period} llcLabelFor={llcLabelFor} />
        </TabsContent>
      </Tabs>

      <CellActionsDialog
        open={!!selectedCell}
        onOpenChange={(o) => !o && setSelectedCell(null)}
        home={selectedCell?.home}
        day={selectedCell?.day}
        rows={selectedRows}
        staffList={staffList}
        staffById={staffById}
        caps={caps}
        userEmail={user?.email}
        warnedStaffIds={selectedCell ? warnByDate[selectedCell.day.iso] : undefined}
        onChanged={refreshAssignments}
      />

      <BreakWindowsPanel
        open={breaksOpen}
        onOpenChange={setBreaksOpen}
        defaults={settingQ.data}
        period={period}
        homes={homes}
        llcOptions={llcOptions}
        caps={caps}
        onApplied={refreshAssignments}
      />

      <CopyLastWeekDialog
        open={copyOpen}
        onOpenChange={setCopyOpen}
        period={period}
        homes={homes}
        llcOptions={llcOptions}
        caps={caps}
        onDone={refreshAssignments}
      />

      <CaregiverDetailPanel
        open={!!caregiver}
        onOpenChange={(o) => !o && setCaregiver(null)}
        staff={caregiver}
        assignments={assignmentsQ.data || []}
        facById={facById}
      />
    </div>
  );
}

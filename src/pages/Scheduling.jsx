import React, { useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { eachDayOfInterval, parseISO, format, getDay } from "date-fns";
import PageHeader from "@/components/PageHeader";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import PayPeriodHeader from "@/components/scheduling/PayPeriodHeader";
import ScheduleGrid from "@/components/scheduling/ScheduleGrid";
import {
  getPayPeriod,
  getSchedulingBootstrap,
  getPeriodAssignments,
} from "@/lib/schedulingData";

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
  // Anchor date inside the displayed period. null → current period (today).
  const [anchor, setAnchor] = useState(null);
  // Grid filters.
  const [llcFilter, setLlcFilter] = useState("all");
  const [homeFilter, setHomeFilter] = useState("all");
  const [search, setSearch] = useState("");

  const bootstrapQ = useQuery({
    queryKey: ["sched-bootstrap"],
    queryFn: getSchedulingBootstrap,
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

  const { staffById = {}, homes = [], llcOptions = [] } = bootstrapQ.data || {};

  // cellIndex: "facilityId|serviceDate" → assignment rows (already slot-sorted).
  const cellIndex = useMemo(() => {
    const idx = {};
    (assignmentsQ.data || []).forEach((row) => {
      const k = `${row.facility_id}|${row.service_date}`;
      (idx[k] || (idx[k] = [])).push(row);
    });
    return idx;
  }, [assignmentsQ.data]);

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

  // Error surfacing (reads).
  const loadError = bootstrapQ.error || periodQ.error || assignmentsQ.error;
  if (loadError) {
    // eslint-disable-next-line no-console
    console.error("[Scheduling] load error", loadError);
  }

  const goPrev = () => {
    if (period?.period_start) setAnchor(shiftISO(period.period_start, -1));
  };
  const goNext = () => {
    if (period?.period_end) setAnchor(shiftISO(period.period_end, 1));
  };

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
              <SelectTrigger className="w-[220px]">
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
              <SelectTrigger className="w-[220px]">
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
              className="w-[200px]"
            />

            <div className="ml-auto text-xs text-muted-foreground">
              {filteredHomes.length} home{filteredHomes.length === 1 ? "" : "s"} ·{" "}
              {days.length} days
            </div>
          </div>

          <ScheduleGrid
            days={days}
            homes={filteredHomes}
            cellIndex={cellIndex}
            staffById={staffById}
            loading={assignmentsQ.isLoading}
          />
        </TabsContent>

        <TabsContent value="payout">
          <div className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Payout preview coming in the next step.
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

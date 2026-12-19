import React, { useMemo, useEffect } from "react";
import { summarizeBeds } from "@/lib/occupancyCounts";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Building2, Users, Bed, Clock, AlertTriangle, ChevronRight, BarChart2, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import MyHomesCard from "@/components/dashboard/MyHomesCard";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import ReviewDueTile from "@/components/dashboard/ReviewDueTile";
import { useFacilityAccess, filterByFacility } from "@/lib/facilityAccess";

function StatCard({ icon: Icon, label, value, sub, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground">{value ?? "—"}</p>
          {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function OccupancyBar({ occupied, total }) {
  const pct = total > 0 ? Math.round((occupied / total) * 100) : 0;
  const color = pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="flex items-center gap-2 w-full">
      <div className="flex-1 h-2 bg-secondary rounded-full overflow-hidden">
        <div className={`h-full ${color} rounded-full transition-all`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs text-muted-foreground w-10 text-right">{pct}%</span>
    </div>
  );
}

export default function HomeDirectorDashboard({ user }) {
  const qc = useQueryClient();
  const { allowedFacilityIds, isReady } = useFacilityAccess();

  // All queries gate on isReady so they don't fire with allowedFacilityIds=null
  // mid-bootstrap and show "all rows" before the scope resolves to "[]" and
  // blanks the dashboard.
  const { data: allResidents = [] }   = useQuery({ queryKey: ["residents", "all"],    queryFn: () => base44.entities.Resident.list(),                enabled: isReady });
  const { data: allAssignments = [] } = useQuery({ queryKey: ["assignments"],  queryFn: () => base44.entities.Assignment.list(),                       enabled: isReady });
  const { data: allBeds = [] }        = useQuery({ queryKey: ["all-beds"],     queryFn: () => base44.entities.Bed.list(),                              enabled: isReady });
  const { data: allRooms = [] }       = useQuery({ queryKey: ["rooms"],        queryFn: () => base44.entities.Room.list(),                             enabled: isReady });
  const { data: timeLogs = [] }       = useQuery({ queryKey: ["all-timelogs"], queryFn: () => base44.entities.TimeLog.list("-clock_in_time"),          enabled: isReady });
  const { data: shifts = [] }         = useQuery({ queryKey: ["shifts"],       queryFn: () => base44.entities.Shift.list(),                            enabled: isReady });
  const { data: facilities = [] }     = useQuery({ queryKey: ["facilities"],   queryFn: () => base44.entities.Facility.list(),                         enabled: isReady });

  useEffect(() => {
    const unsubs = [
      base44.entities.Assignment.subscribe(() => qc.invalidateQueries({ queryKey: ["assignments"] })),
      base44.entities.TimeLog.subscribe(() => qc.invalidateQueries({ queryKey: ["all-timelogs"] })),
    ];
    return () => unsubs.forEach(u => u());
  }, [qc]);

  const myFacilities = useMemo(() =>
    allowedFacilityIds ? facilities.filter(f => allowedFacilityIds.includes(f.id)) : facilities,
    [facilities, allowedFacilityIds]
  );
  const myFacilityIds = useMemo(() => new Set(myFacilities.map(f => f.id)), [myFacilities]);

  const myRooms = useMemo(() => filterByFacility(allRooms, allowedFacilityIds), [allRooms, allowedFacilityIds]);
  const myRoomIds = useMemo(() => new Set(myRooms.map(r => r.id)), [myRooms]);
  const myBeds = useMemo(() => allBeds.filter(b => myRoomIds.has(b.room_id)), [allBeds, myRoomIds]);
  const myBedIds = useMemo(() => new Set(myBeds.map(b => b.id)), [myBeds]);

  const myActiveAssignments = useMemo(() =>
    allAssignments.filter(a => a.status === "active" && myBedIds.has(a.bed_id)),
    [allAssignments, myBedIds]
  );

  const nowPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const myOpenLogs = timeLogs.filter(l => !l.clock_out_time && myFacilityIds.has(l.facility_id));
  const todayShifts = shifts.filter(s => s.shift_date === nowPT && myFacilityIds.has(s.facility_id));
  const missedShifts = todayShifts.filter(s => s.status === "missed");

  // Per-facility breakdown
  const facilityStats = useMemo(() => {
    return myFacilities.map(facility => {
      const fRooms = allRooms.filter(r => r.facility_id === facility.id);
      const fRoomIds = new Set(fRooms.map(r => r.id));
      const fBeds = allBeds.filter(b => fRoomIds.has(b.room_id));
      const fBedIds = new Set(fBeds.map(b => b.id));
      const fActive = allAssignments.filter(a => a.status === "active" && fBedIds.has(a.bed_id));
      const fOpenLogs = timeLogs.filter(l => !l.clock_out_time && l.facility_id === facility.id);
      const fMissed = shifts.filter(s => s.shift_date === nowPT && s.facility_id === facility.id && s.status === "missed");
      return {
        ...facility,
        totalBeds: fBeds.length,
        occupied: summarizeBeds(fBeds, fRooms, fActive).occupied,
        openLogs: fOpenLogs.length,
        missed: fMissed.length,
      };
    });
  }, [myFacilities, allRooms, allBeds, allAssignments, timeLogs, shifts, nowPT]);

  const homeCounts = summarizeBeds(myBeds, myRooms, myActiveAssignments);
  const totalBeds = homeCounts.total;
  const totalOccupied = homeCounts.occupied;
  const occupancyPct = homeCounts.pct;

  return (
    <div>
      <PageHeader
        title="Director Overview"
        description={`${myFacilities.length} facilit${myFacilities.length !== 1 ? "ies" : "y"} under your supervision`}
      />

      <TaskDashboardCards />

      {/* "Due for Monday review" — for a home_director only the Licensing card
          renders (each source has its own rule); review_due_items() returns
          her no lawsuit or permit rows. */}
      <ReviewDueTile />

      {/* Summary */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">System Summary</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard icon={Building2} label="My Facilities"  value={myFacilities.length} />
        <StatCard icon={Bed}       label="Total Beds"     value={totalBeds} />
        <StatCard icon={Users}     label="Active Residents" value={totalOccupied} accent="bg-primary" />
        <StatCard icon={Bed}       label="Occupancy %"    value={`${occupancyPct}%`} />
      </div>

      {/* Workforce */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Workforce — Today</h2>
      <div className="grid grid-cols-2 sm:grid-cols-2 gap-3 mb-8">
        <StatCard icon={Clock}        label="Open Time Logs"  value={myOpenLogs.length} accent={myOpenLogs.length > 0 ? "bg-amber-500" : undefined} />
        <StatCard icon={AlertTriangle} label="Missed Shifts"  value={missedShifts.length} accent={missedShifts.length > 0 ? "bg-red-500" : undefined} />
      </div>

      {/* Per-facility breakdown */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Facility Breakdown</h2>
      <div className="space-y-3 mb-8">
        {facilityStats.map(facility => (
          <Card key={facility.id}>
            <CardContent className="p-4">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <p className="font-semibold text-foreground">{facility.name}</p>
                  <p className="text-xs text-muted-foreground">{facility.address || "No address"}</p>
                </div>
                <div className="flex gap-2">
                  {facility.openLogs > 0 && (
                    <Badge className="bg-amber-100 text-amber-700 text-xs">{facility.openLogs} open logs</Badge>
                  )}
                  {facility.missed > 0 && (
                    <Badge className="bg-red-100 text-red-700 text-xs">{facility.missed} missed</Badge>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between text-xs text-muted-foreground mb-1.5">
                <span>{facility.occupied} / {facility.totalBeds} beds occupied</span>
              </div>
              <OccupancyBar occupied={facility.occupied} total={facility.totalBeds} />
            </CardContent>
          </Card>
        ))}
        {myFacilities.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-6">No facilities assigned. Contact your App Manager.</p>
        )}
      </div>

      {/* My Homes switcher (secondary entry point; sidebar is primary) */}
      <MyHomesCard />

      {/* Quick Links */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Quick Actions</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Occupancy View",         to: "/occupancy",            icon: Bed },
          { label: "Resident Directory",     to: "/residents",            icon: Users },
          // /attendance-exceptions is a payroll-tier report this role cannot open
          // (dead link, reported in PR #606). /attendance-alerts is the
          // home-scoped attendance surface this seat actually has access to.
          { label: "Attendance Alerts",      to: "/attendance-alerts",    icon: AlertTriangle },
          { label: "Compliance Reports",     to: "/compliance-reports",   icon: ShieldCheck },
          { label: "Report Center",          to: "/reports",              icon: BarChart2 },
          { label: "Transfers",              to: "/transfers",            icon: Building2 },
        ].map(item => (
          <Link
            key={item.to}
            to={item.to}
            className="flex items-center justify-between p-4 border rounded-lg bg-card hover:bg-accent transition-colors"
          >
            <div className="flex items-center gap-3">
              <item.icon className="w-4 h-4 text-primary" />
              <span className="text-sm font-medium">{item.label}</span>
            </div>
            <ChevronRight className="w-4 h-4 text-muted-foreground" />
          </Link>
        ))}
      </div>
    </div>
  );
}
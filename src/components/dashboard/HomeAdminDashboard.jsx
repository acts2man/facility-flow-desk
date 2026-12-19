import React, { useMemo, useEffect } from "react";
import { summarizeBeds } from "@/lib/occupancyCounts";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Users, Bed, Clock, UserCog, AlertTriangle, ChevronRight, CheckCircle, FileText } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import MyHomesCard from "@/components/dashboard/MyHomesCard";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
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

export default function HomeAdminDashboard({ user }) {
  const qc = useQueryClient();
  const { allowedFacilityIds, isReady } = useFacilityAccess();

  // All queries gate on isReady — see HomeDirectorDashboard for the race this
  // closes (scope flips from null→[] mid-load and blanks the dashboard).
  const { data: allResidents = [] }   = useQuery({ queryKey: ["residents", "all"],    queryFn: () => base44.entities.Resident.list(),                enabled: isReady });
  const { data: allAssignments = [] } = useQuery({ queryKey: ["assignments"],  queryFn: () => base44.entities.Assignment.list(),                       enabled: isReady });
  const { data: allBeds = [] }        = useQuery({ queryKey: ["all-beds"],     queryFn: () => base44.entities.Bed.list(),                              enabled: isReady });
  const { data: allRooms = [] }       = useQuery({ queryKey: ["rooms"],        queryFn: () => base44.entities.Room.list(),                             enabled: isReady });
  const { data: allStaff = [] }       = useQuery({ queryKey: ["staff"],        queryFn: () => base44.entities.Staff.list(),                            enabled: isReady });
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
  const activeResidentIds = useMemo(() => new Set(myActiveAssignments.map(a => a.resident_id)), [myActiveAssignments]);
  const myResidents = useMemo(() => allResidents.filter(r => activeResidentIds.has(r.id)), [allResidents, activeResidentIds]);

  const myStaff = useMemo(() =>
    allStaff.filter(s => myFacilityIds.has(s.facility_id)),
    [allStaff, myFacilityIds]
  );

  const nowPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const myOpenLogs = timeLogs.filter(l => !l.clock_out_time && myFacilityIds.has(l.facility_id));
  const todayShifts = shifts.filter(s => s.shift_date === nowPT && myFacilityIds.has(s.facility_id));
  const missedShifts = todayShifts.filter(s => s.status === "missed");

  const homeCounts = summarizeBeds(myBeds, myRooms, myActiveAssignments);
  const occupiedBeds = homeCounts.occupied;
  const totalBeds = homeCounts.total;
  const vacantBeds = homeCounts.vacant;
  const occupancyPct = homeCounts.pct;

  return (
    <div>
      <PageHeader
        title="Facility Operations Dashboard"
        description={myFacilities.map(f => f.name).join(" · ") || "No facilities assigned"}
      />

      <TaskDashboardCards />

      {/* Occupancy */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Occupancy</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard icon={Bed}   label="Total Beds"   value={totalBeds} />
        <StatCard icon={Users} label="Occupied"     value={occupiedBeds} accent="bg-primary" />
        <StatCard icon={Bed}   label="Vacant"       value={vacantBeds} />
        <StatCard icon={Bed}   label="Occupancy %"  value={`${occupancyPct}%`} sub={`${occupiedBeds} of ${totalBeds}`} />
      </div>

      {/* Workforce */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Workforce — Today</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={UserCog}      label="Staff in Facility"   value={myStaff.length} />
        <StatCard icon={Clock}        label="Open Time Logs"      value={myOpenLogs.length} accent={myOpenLogs.length > 0 ? "bg-amber-500" : undefined} />
        <StatCard icon={AlertTriangle} label="Missed Shifts"      value={missedShifts.length} accent={missedShifts.length > 0 ? "bg-red-500" : undefined} />
      </div>

      {/* My Homes switcher (secondary entry point; sidebar is primary) */}
      <MyHomesCard />

      {/* Quick Links */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Quick Actions</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        {[
          { label: "Resident Roster",      to: "/roster",               icon: CheckCircle },
          { label: "Timecard Approval",    to: "/timecard-approval",    icon: Clock },
          // /attendance-exceptions is a payroll-tier report this role cannot open
          // (dead link, reported in PR #606). /attendance-alerts is the
          // home-scoped attendance surface this seat actually has access to.
          { label: "Attendance Alerts",    to: "/attendance-alerts",    icon: AlertTriangle },
          { label: "Staff Directory",      to: "/staff",                icon: UserCog },
          { label: "Documents",            to: "/documents",            icon: FileText },
          { label: "Scheduling",           to: "/scheduling",           icon: Clock },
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

      {/* Alerts */}
      {(myOpenLogs.length > 0 || missedShifts.length > 0) && (
        <>
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Alerts</h2>
          <div className="space-y-2 mb-8">
            {myOpenLogs.length > 0 && (
              <div className="border-l-4 border-l-amber-500 bg-amber-50 rounded-r-lg px-4 py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Clock className="w-4 h-4 text-amber-500" />
                  <div>
                    <p className="text-sm font-medium">{myOpenLogs.length} open time log{myOpenLogs.length !== 1 ? "s" : ""}</p>
                    <p className="text-xs text-muted-foreground">Staff still clocked in without clock-out</p>
                  </div>
                </div>
                <Link to="/timelogs" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
                  View <ChevronRight className="w-3 h-3" />
                </Link>
              </div>
            )}
            {missedShifts.length > 0 && (
              <div className="border-l-4 border-l-red-500 bg-red-50 rounded-r-lg px-4 py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <AlertTriangle className="w-4 h-4 text-red-500" />
                  <div>
                    <p className="text-sm font-medium">{missedShifts.length} missed shift{missedShifts.length !== 1 ? "s" : ""} today</p>
                    <p className="text-xs text-muted-foreground">Shifts with no clock-in recorded</p>
                  </div>
                </div>
                <Link to="/attendance-exceptions" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
                  View <ChevronRight className="w-3 h-3" />
                </Link>
              </div>
            )}
          </div>
        </>
      )}

      {/* Resident count */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Active Residents ({myResidents.length})</h2>
      <Card>
        <CardContent className="pt-4">
          {myResidents.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No active residents in your facilities.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {myResidents.slice(0, 15).map(r => (
                <Link key={r.id} to={`/residents/${r.id}`} className="flex items-center justify-between p-2 rounded hover:bg-accent">
                  <div className="flex items-center gap-3">
                    <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                      {r.first_name?.charAt(0)}
                    </div>
                    <span className="text-sm">{r.first_name} {r.last_name}</span>
                  </div>
                  <Badge variant="outline" className="text-xs">{r.status}</Badge>
                </Link>
              ))}
              {myResidents.length > 15 && (
                <p className="text-xs text-muted-foreground text-center pt-2">+{myResidents.length - 15} more — <Link to="/residents" className="text-primary underline">view all</Link></p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
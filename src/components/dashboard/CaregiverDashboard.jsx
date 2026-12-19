import React, { useMemo, useEffect } from "react";
import { summarizeBeds } from "@/lib/occupancyCounts";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Users, Bed, Clock, CalendarDays, CheckCircle, AlertTriangle, ChevronRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { useFacilityAccess, filterByFacility } from "@/lib/facilityAccess";

function StatCard({ icon: Icon, label, value, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground">{value ?? "—"}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function CaregiverDashboard({ user }) {
  const qc = useQueryClient();
  const { allowedFacilityIds, isReady } = useFacilityAccess();

  // All queries gate on isReady — see HomeDirectorDashboard for the race this
  // closes (scope flips from null→[] mid-load and blanks the dashboard).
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

  // Filter to assigned facilities
  const myFacilities = useMemo(() =>
    allowedFacilityIds ? facilities.filter(f => allowedFacilityIds.includes(f.id)) : facilities,
    [facilities, allowedFacilityIds]
  );

  const myRooms = useMemo(() => filterByFacility(allRooms, allowedFacilityIds), [allRooms, allowedFacilityIds]);
  const myRoomIds = useMemo(() => new Set(myRooms.map(r => r.id)), [myRooms]);

  const myBeds = useMemo(() =>
    allBeds.filter(b => myRoomIds.has(b.room_id)),
    [allBeds, myRoomIds]
  );
  const myBedIds = useMemo(() => new Set(myBeds.map(b => b.id)), [myBeds]);

  const myAssignments = useMemo(() =>
    allAssignments.filter(a => a.status === "active" && myBedIds.has(a.bed_id)),
    [allAssignments, myBedIds]
  );
  const activeResidentIds = useMemo(() => new Set(myAssignments.map(a => a.resident_id)), [myAssignments]);

  const myResidents = useMemo(() =>
    allResidents.filter(r => activeResidentIds.has(r.id)),
    [allResidents, activeResidentIds]
  );

  const homeCounts = summarizeBeds(myBeds, myRooms, myAssignments);
  const occupiedCount = homeCounts.occupied;
  const totalBeds = homeCounts.total;
  const vacantBeds = homeCounts.vacant;

  const nowPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const todayShifts = shifts.filter(s => s.shift_date === nowPT);
  const myOpenLogs = timeLogs.filter(l => !l.clock_out_time && myFacilities.some(f => f.id === l.facility_id));

  return (
    <div>
      <PageHeader
        title={`My Facility Dashboard`}
        description={myFacilities.map(f => f.name).join(", ") || "No facilities assigned"}
      />

      {/* Occupancy */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Occupancy</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={Bed}   label="Total Beds"  value={totalBeds} />
        <StatCard icon={Users} label="Occupied"    value={occupiedCount} accent="bg-primary" />
        <StatCard icon={Bed}   label="Vacant"      value={vacantBeds} />
      </div>

      {/* Workforce */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Shift Today</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={Clock}       label="Open Time Logs"    value={myOpenLogs.length} accent={myOpenLogs.length > 0 ? "bg-amber-500" : undefined} />
        <StatCard icon={CalendarDays} label="Shifts Today"     value={todayShifts.length} />
      </div>

      {/* Quick Links */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Quick Actions</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-8">
        {[
          { label: "Clock In / Out", to: "/timelogs", icon: Clock },
          // No "mark days unavailable" action here on purpose. /unavailability is
          // the OFFICE queue — a caregiver-role user only ever sees its no-access
          // screen, so linking it from this dashboard is a dead end. Caregivers
          // mark days unavailable from their own daily link (/t/{token}), which
          // is the only surface they actually have.
          { label: "View Residents", to: "/residents", icon: Users },
          { label: "View Roster", to: "/roster", icon: CheckCircle },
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

      {/* Resident List */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Active Residents ({myResidents.length})</h2>
      <Card>
        <CardContent className="pt-4">
          {myResidents.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No residents found for your assigned facilities.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {myResidents.slice(0, 20).map(r => (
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
              {myResidents.length > 20 && (
                <p className="text-xs text-muted-foreground text-center pt-2">+{myResidents.length - 20} more — <Link to="/residents" className="text-primary underline">view all</Link></p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
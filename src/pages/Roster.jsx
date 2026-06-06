import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import StatusBadge from "@/components/StatusBadge";
import { format } from "date-fns";

export default function Roster() {
  const navigate = useNavigate();
  const { buildReturnTo } = useReturnTo();
  const { data: activeAssignments = [], isLoading } = useQuery({
    queryKey: ["active-assignments-roster"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: beds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bedMap = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  // Deduplicate: keep only one active assignment per resident (most recent start_date)
  const dedupedAssignments = useMemo(() => {
    const byResident = new Map();
    for (const a of activeAssignments) {
      const existing = byResident.get(a.resident_id);
      if (!existing || (a.start_date || "") > (existing.start_date || "")) {
        byResident.set(a.resident_id, a);
      }
    }
    return Array.from(byResident.values());
  }, [activeAssignments]);

  // Build enriched rows sorted by facility → room → bed
  const rows = useMemo(() => {
    return dedupedAssignments
      .map(a => {
        const resident = residentMap[a.resident_id];
        const bed = bedMap[a.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        const facility = room ? facilityMap[room.facility_id] : null;
        return { assignment: a, resident, bed, room, facility };
      })
      .filter(r => r.resident && r.bed && r.room && r.facility)
      .sort((a, b) => {
        const fCmp = (a.facility?.name || "").localeCompare(b.facility?.name || "");
        if (fCmp !== 0) return fCmp;
        const rCmp = (a.room?.room_number || "").localeCompare(b.room?.room_number || "", undefined, { numeric: true });
        if (rCmp !== 0) return rCmp;
        return (a.bed?.bed_label || "").localeCompare(b.bed?.bed_label || "", undefined, { numeric: true });
      });
  }, [dedupedAssignments, residentMap, bedMap, roomMap, facilityMap]);

  return (
    <div>
      <PageHeader
        title="Resident Roster"
        description="Real-time view of all active residents and their locations"
      />

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No active residents"
              description="There are no active assignments. Assign residents to beds to see them here."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead>Facility</TableHead>
                  <TableHead>Room</TableHead>
                  <TableHead>Bed</TableHead>
                  <TableHead className="hidden sm:table-cell">Status</TableHead>
                  <TableHead className="hidden md:table-cell">Since</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ assignment, resident, bed, room, facility }) => (
                  <TableRow key={assignment.id}>
                    <TableCell className="font-medium">
                      <button
                        onClick={() => navigate(buildReturnTo(`/residents/${resident.id}`))}
                        className="text-primary hover:underline text-left"
                      >
                        {resident.first_name} {resident.last_name}
                      </button>
                    </TableCell>
                    <TableCell className="text-sm">{facility.name}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {room.floor ? `Room ${room.room_number} (Floor ${room.floor})` : `Room ${room.room_number}`}
                    </TableCell>
                    <TableCell className="text-sm">Bed {bed.bed_label}</TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <StatusBadge status={assignment.status} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      {assignment.start_date
                        ? format(new Date(assignment.start_date), "MMM d, yyyy")
                        : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {rows.length > 0 && (
        <p className="text-xs text-muted-foreground mt-3 text-right">
          {rows.length} active resident{rows.length !== 1 ? "s" : ""} across {facilities.length} facilit{facilities.length !== 1 ? "ies" : "y"}
        </p>
      )}
    </div>
  );
}
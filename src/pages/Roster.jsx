import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Users, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import StatusBadge from "@/components/StatusBadge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ROSTER_DATE_FIELDS, filterRosterRows, sortRosterRows, formatRosterDate, rosterDateValue } from "@/lib/rosterSort";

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

  const [sort, setSort] = useState({ key: "facility", dir: "asc" });
  const [search, setSearch] = useState("");
  const [facilityId, setFacilityId] = useState("");
  const [dateField, setDateField] = useState("since");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const toggleSort = (key) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const clearFilters = () => { setSearch(""); setFacilityId(""); setFrom(""); setTo(""); };
  const filtersOn = !!(search || facilityId || from || to);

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

  // Build enriched rows; sorting and filtering are applied below.
  const allRows = useMemo(() => {
    return dedupedAssignments
      .map(a => {
        const resident = residentMap[a.resident_id];
        const bed = bedMap[a.bed_id];
        const room = bed ? roomMap[bed.room_id] : null;
        const facility = room ? facilityMap[room.facility_id] : null;
        return { assignment: a, resident, bed, room, facility };
      })
      .filter(r => r.resident && r.bed && r.room && r.facility);
  }, [dedupedAssignments, residentMap, bedMap, roomMap, facilityMap]);

  const rows = useMemo(
    () => sortRosterRows(filterRosterRows(allRows, { search, facilityId, dateField, from, to }), sort),
    [allRows, search, facilityId, dateField, from, to, sort]
  );

  const facilityOptions = useMemo(() => {
    const seen = new Map();
    for (const r of allRows) seen.set(r.facility.id, r.facility.name);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
  }, [allRows]);

  const SortHead = ({ k, children, className }) => {
    const Icon = sort.key !== k ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead className={className} aria-sort={sort.key === k ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => toggleSort(k)} className="inline-flex items-center gap-1 hover:text-foreground">
          {children}
          <Icon className={`w-3 h-3 ${sort.key === k ? "" : "opacity-40"}`} />
        </button>
      </TableHead>
    );
  };

  return (
    <div>
      <PageHeader
        title="Resident Roster"
        description="Real-time view of all active residents and their locations"
      />

      {!isLoading && allRows.length > 0 && (
        <Card className="mb-4">
          <CardContent className="p-3 flex flex-wrap items-end gap-3">
            <div className="w-full sm:w-48">
              <label className="text-xs text-muted-foreground">Search name</label>
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Resident name" />
            </div>
            <div className="w-full sm:w-52">
              <label className="text-xs text-muted-foreground">Home</label>
              <select
                value={facilityId}
                onChange={(e) => setFacilityId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              >
                <option value="">All homes</option>
                {facilityOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </div>
            <div className="w-full sm:w-48">
              <label className="text-xs text-muted-foreground">Filter dates by</label>
              <select
                value={dateField}
                onChange={(e) => setDateField(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              >
                {ROSTER_DATE_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">From</label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">To</label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            {filtersOn && <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : allRows.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No active residents"
              description="There are no active assignments. Assign residents to beds to see them here."
            />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No residents match these filters"
              description="Change or clear the filters to see more of the roster."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <SortHead k="resident">Resident</SortHead>
                  <SortHead k="facility">Facility</SortHead>
                  <SortHead k="room">Room</SortHead>
                  <TableHead>Bed</TableHead>
                  <TableHead className="hidden sm:table-cell">Status</TableHead>
                  <SortHead k="since" className="hidden md:table-cell">Since</SortHead>
                  <SortHead k="move_in" className="hidden lg:table-cell">Move-in</SortHead>
                  <SortHead k="dob" className="hidden lg:table-cell">Date of birth</SortHead>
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
                      {formatRosterDate(rosterDateValue({ assignment }, "since"))}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-sm text-muted-foreground">
                      {formatRosterDate(rosterDateValue({ resident }, "move_in"))}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-sm text-muted-foreground">
                      {formatRosterDate(rosterDateValue({ resident }, "dob"))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {allRows.length > 0 && (
        <p className="text-xs text-muted-foreground mt-3 text-right">
          {rows.length}{filtersOn ? ` of ${allRows.length}` : ""} active resident{rows.length !== 1 ? "s" : ""} across {facilities.length} facilit{facilities.length !== 1 ? "ies" : "y"}
        </p>
      )}
    </div>
  );
}
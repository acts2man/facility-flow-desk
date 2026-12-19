import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MapPin, X, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { LIVE_RESIDENT_STATUSES } from "@/lib/residentStatus";
import { pickableFacilities } from "@/lib/facilityPicker";

function ResidentRow({ resident, room, assignment }) {
  const isHospice = resident.health_flags?.includes?.("hospice");
  const isHospitalized = ["hospitalized", "er"].includes(resident.status);

  return (
    <div className="flex items-start justify-between p-3 rounded border bg-white border-gray-100 hover:bg-gray-50 transition-colors">
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Link to={`/residents/${resident.id}`} className="font-medium text-sm text-blue-600 hover:underline">
            {resident.first_name} {resident.last_name}
          </Link>
          {isHospice && <Badge className="bg-purple-100 text-purple-800 border-0 text-xs">Hospice</Badge>}
          {isHospitalized && <Badge className="bg-amber-100 text-amber-800 border-0 text-xs">Hospitalized</Badge>}
          {resident.payer_type && <Badge variant="outline" className="text-xs">{resident.payer_type}</Badge>}
        </div>
        <p className="text-xs text-gray-400">
          {resident.gender || "—"} · DOB {resident.date_of_birth ? (() => { try { return format(parseISO(resident.date_of_birth), "MM/dd/yyyy"); } catch { return resident.date_of_birth; } })() : "—"}
          {assignment?.move_in_date ? ` · In since ${assignment.move_in_date}` : ""}
        </p>
      </div>
      <div className="shrink-0 ml-3">
        {resident.assigned_bed_id ? (
          <Badge className="bg-blue-100 text-blue-800 border-0 text-xs">Bed assigned</Badge>
        ) : (
          <Badge variant="outline" className="text-gray-400 text-xs">No Bed</Badge>
        )}
      </div>
    </div>
  );
}

export default function WhoIsWhereReport() {
  const [filterFacility, setFilterFacility] = useState("all");
  const [filterGender, setFilterGender] = useState("all");
  const [filterPayer, setFilterPayer] = useState("all");
  const [filterHospice, setFilterHospice] = useState("all");
  const [filterHospitalized, setFilterHospitalized] = useState("all");
  const [refreshKey, setRefreshKey] = useState(0);

  const { data: residents = [], isLoading: loadingR } = useQuery({
    queryKey: ["residents", "wiw", refreshKey],
    queryFn: () => base44.entities.Resident.list()
  });
  const { data: facilities = [], isLoading: loadingF } = useQuery({
    queryKey: ["wiw-facilities", refreshKey],
    queryFn: () => base44.entities.Facility.list()
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["wiw-rooms", refreshKey],
    queryFn: () => base44.entities.Room.list()
  });
  const { data: assignments = [] } = useQuery({
    queryKey: ["wiw-assignments", refreshKey],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" })
  });

  const isLoading = loadingR || loadingF;

  const assignmentByResident = useMemo(() =>
    Object.fromEntries(assignments.map(a => [a.resident_id, a])),
  [assignments]);

  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);

  // Everyone we still hold a bed for: the live statuses, plus the two
  // temporarily-out states (a hospitalized/ER resident has not left).
  const placedResidents = useMemo(() =>
    residents.filter(r => [...LIVE_RESIDENT_STATUSES, "hospitalized", "er"].includes(r.status)),
  [residents]);

  const uniquePayers = useMemo(() => [...new Set(placedResidents.map(r => r.payer_type).filter(Boolean))], [placedResidents]);

  const filteredResidents = useMemo(() => placedResidents.filter(r => {
    if (filterFacility !== "all") {
      const assignment = assignmentByResident[r.id];
      const room = assignment ? roomMap[assignment.room_id] : null;
      if (!room || room.facility_id !== filterFacility) {
        if (r.assigned_facility_id !== filterFacility && r.llc_id !== filterFacility) return false;
      }
    }
    if (filterGender !== "all" && r.gender?.toLowerCase() !== filterGender) return false;
    if (filterPayer !== "all" && r.payer_type !== filterPayer) return false;
    if (filterHospice === "yes" && !r.health_flags?.includes?.("hospice")) return false;
    if (filterHospice === "no" && r.health_flags?.includes?.("hospice")) return false;
    if (filterHospitalized === "yes" && !["hospitalized", "er"].includes(r.status)) return false;
    if (filterHospitalized === "no" && ["hospitalized", "er"].includes(r.status)) return false;
    return true;
  }), [placedResidents, filterFacility, filterGender, filterPayer, filterHospice, filterHospitalized, assignmentByResident, roomMap]);

  const hasFilters = filterFacility !== "all" || filterGender !== "all" || filterPayer !== "all" || filterHospice !== "all" || filterHospitalized !== "all";

  const clearFilters = () => {
    setFilterFacility("all"); setFilterGender("all"); setFilterPayer("all");
    setFilterHospice("all"); setFilterHospitalized("all");
  };

  // Group by facility
  const groupedByFacility = useMemo(() => {
    const facilityGroups = {};
    filteredResidents.forEach(r => {
      const assignment = assignmentByResident[r.id];
      const room = assignment ? roomMap[assignment.room_id] : null;
      const facilityId = room?.facility_id || r.assigned_facility_id || "unassigned";
      if (!facilityGroups[facilityId]) facilityGroups[facilityId] = { residents: [] };
      facilityGroups[facilityId].residents.push({ resident: r, room, assignment });
    });
    return facilityGroups;
  }, [filteredResidents, assignmentByResident, roomMap]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <MapPin className="w-6 h-6 text-blue-600" /> Who Is Where
          <span className="text-lg font-normal text-gray-400 ml-1">
            — {filteredResidents.length} residents{hasFilters ? " (filtered)" : ""}
          </span>
        </h1>
        <Button variant="outline" size="icon" onClick={() => setRefreshKey(k => k + 1)}>
          <RefreshCw className="w-4 h-4" />
        </Button>
      </div>

      <p className="text-sm text-gray-500 -mt-4">Live census</p>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-wrap gap-3 items-end">
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Facility</p>
              <Select value={filterFacility} onValueChange={setFilterFacility}>
                <SelectTrigger className="h-8 text-sm w-44"><SelectValue placeholder="All Facilities" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Facilities</SelectItem>
                  {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Gender</p>
              <Select value={filterGender} onValueChange={setFilterGender}>
                <SelectTrigger className="h-8 text-sm w-32"><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Payer</p>
              <Select value={filterPayer} onValueChange={setFilterPayer}>
                <SelectTrigger className="h-8 text-sm w-40"><SelectValue placeholder="All Payers" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Payers</SelectItem>
                  {uniquePayers.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Hospice</p>
              <Select value={filterHospice} onValueChange={setFilterHospice}>
                <SelectTrigger className="h-8 text-sm w-28"><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="yes">Hospice</SelectItem>
                  <SelectItem value="no">Not Hospice</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-gray-500 font-medium">Hospitalized</p>
              <Select value={filterHospitalized} onValueChange={setFilterHospitalized}>
                <SelectTrigger className="h-8 text-sm w-36"><SelectValue placeholder="All" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="yes">Hospitalized / ER</SelectItem>
                  <SelectItem value="no">Not Hospitalized</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {hasFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1 h-8 text-gray-500">
                <X className="w-3.5 h-3.5" /> Clear
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Results */}
      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : filteredResidents.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <MapPin className="w-10 h-10 text-gray-200 mb-3" />
          <p className="text-gray-400 text-sm">
            {hasFilters ? "No residents match these filters." : "No active placements found."}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {Object.entries(groupedByFacility).map(([facilityId, group]) => {
            const facility = facilities.find(f => f.id === facilityId);
            // Group by room within facility
            const roomGroups = {};
            group.residents.forEach(item => {
              const roomId = item.assignment?.room_id || "unassigned";
              if (!roomGroups[roomId]) roomGroups[roomId] = { room: item.room, residents: [] };
              roomGroups[roomId].residents.push(item);
            });

            return (
              <Card key={facilityId}>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <MapPin className="w-4 h-4 text-blue-500" />
                    {facility?.name || "Unassigned"}
                    <Badge variant="secondary" className="ml-auto">{group.residents.length} residents</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {Object.entries(roomGroups).map(([roomId, rGroup]) => (
                    <div key={roomId} className="border rounded-lg p-4 bg-gray-50 border-gray-200">
                      <div className="flex items-center gap-2 mb-3">
                        <p className="font-medium text-sm text-gray-700">
                          {rGroup.room ? `Room ${rGroup.room.room_number || "?"}` : "No Room Assigned"}
                        </p>
                        {rGroup.room?.room_type && <Badge variant="outline" className="text-xs capitalize">{rGroup.room.room_type.replace(/_/g, " ")}</Badge>}
                        <Badge variant="secondary" className="text-xs">{rGroup.residents.length} / {rGroup.room?.capacity || "?"} occupied</Badge>
                      </div>
                      <div className="space-y-2">
                        {rGroup.residents.map(({ resident, room, assignment }) => (
                          <ResidentRow key={resident.id} resident={resident} room={room} assignment={assignment} />
                        ))}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
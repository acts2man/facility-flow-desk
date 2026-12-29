import React, { useState, useMemo, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { Search, User } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { format, parseISO } from "date-fns";
import EmptyState from "@/components/EmptyState";
import CareHomeFilesSection from "@/components/carehome/CareHomeFilesSection";
import { residentSearchText } from "@/lib/residentName";

function safeDate(d) {
  try { return d ? format(parseISO(d), "MMM d, yyyy") : null; } catch { return null; }
}

function ResidentAvatar({ resident, resolvedPhotoUrl }) {
  const initials = `${resident.first_name?.[0] || ""}${resident.last_name?.[0] || ""}`.toUpperCase();

  if (resolvedPhotoUrl) {
    return (
      <img
        src={resolvedPhotoUrl}
        alt={`${resident.first_name} ${resident.last_name}`}
        className="w-11 h-11 rounded-full object-cover shrink-0 border border-border"
        onError={e => { e.target.style.display = "none"; e.target.nextSibling.style.display = "flex"; }}
      />
    );
  }

  return (
    <div className="w-11 h-11 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center text-sm font-bold shrink-0">
      {initials || <User className="w-4 h-4" />}
    </div>
  );
}

function ResidentCard({ resident, roomLabel, resolvedPhotoUrl }) {
  const navigate = useNavigate();
  const { buildReturnTo } = useReturnTo();

  function handleClick() {
    navigate(buildReturnTo(`/residents/${resident.id}`));
  }

  return (
    <Card
      className="cursor-pointer hover:border-primary/40 transition-colors"
      onClick={handleClick}
    >
      <CardContent className="p-4 flex items-center gap-4">
        <ResidentAvatar resident={resident} resolvedPhotoUrl={resolvedPhotoUrl} />
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-foreground">{resident.first_name} {resident.last_name}</p>
          <p className="text-xs text-muted-foreground mt-0.5">{roomLabel}</p>
          {resident.primary_diagnosis && (
            <p className="text-xs text-muted-foreground mt-0.5 truncate">{resident.primary_diagnosis}</p>
          )}
        </div>
        <div className="text-right text-xs text-muted-foreground shrink-0 space-y-1">
          {resident.move_in_date && <p>In: {safeDate(resident.move_in_date)}</p>}
          <Badge variant="outline" className="text-xs capitalize">{resident.status}</Badge>
        </div>
      </CardContent>
    </Card>
  );
}

async function resolvePhotoUrl(photoUrl) {
  if (!photoUrl) return null;
  if (photoUrl.startsWith("http")) return photoUrl;
  const res = await base44.functions.invoke("getResidentPhotoUrl", { filename: photoUrl });
  return res.data?.url || null;
}

export default function ResidentsTab({ careHome, residents = [], beds = [], rooms = [], assignments = [], occupancyStats = {} }) {
  const [search, setSearch] = useState("");
  const [resolvedPhotos, setResolvedPhotos] = useState({});

  // Use pre-computed data from parent
  const { facilityBedIds, facilityBeds } = occupancyStats;

  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const bedMap = useMemo(() => {
    const bedsToUse = facilityBeds?.length ? facilityBeds : beds;
    return Object.fromEntries(bedsToUse.map(b => [b.id, b]));
  }, [facilityBeds, beds]);

  const facilityAssignments = useMemo(() => {
    if (!facilityBedIds) return [];
    return assignments.filter(a => a.status === "active" && facilityBedIds.has(a.bed_id));
  }, [assignments, facilityBedIds]);

  const assignmentByResident = useMemo(
    () => Object.fromEntries(facilityAssignments.map(a => [a.resident_id, a])),
    [facilityAssignments]
  );

  const displayedResidents = useMemo(() => {
    const bedSet = new Set(facilityAssignments.map(a => a.resident_id));
    return residents.filter(r => bedSet.has(r.id));
  }, [residents, facilityAssignments]);

  useEffect(() => {
    if (!displayedResidents.length) return;
    displayedResidents.forEach(async (r) => {
      if (!r.photo_url || resolvedPhotos[r.id] !== undefined) return;
      const url = await resolvePhotoUrl(r.photo_url);
      setResolvedPhotos(prev => ({ ...prev, [r.id]: url }));
    });
  }, [displayedResidents]);

  function getRoomLabel(residentId) {
    const assignment = assignmentByResident[residentId];
    if (!assignment) return "Unassigned";
    const bed = bedMap[assignment.bed_id];
    if (!bed) return "Unknown bed";
    const room = roomMap[bed.room_id];
    const bedLabel = bed.bed_label || "?";
    const roomLabel = room ? `Room ${room.room_number}` : "Unknown room";
    return `${roomLabel} · Bed ${bedLabel}`;
  }

  const filtered = useMemo(() => {
    if (!search) return displayedResidents;
    const q = search.toLowerCase();
    return displayedResidents.filter(r => residentSearchText(r).includes(q));
  }, [displayedResidents, search]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            placeholder="Search residents..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-8 text-xs"
          />
        </div>
        <Badge variant="secondary">{displayedResidents.length} residents</Badge>
      </div>

      {filtered.length === 0 ? (
        search
          ? <EmptyState icon={Search} title="No residents match your search" />
          : <EmptyState icon={User} title="No active residents" description="Residents with active bed assignments at this facility will appear here." />
      ) : (
        <div className="space-y-2">
          {filtered.map(r => (
            <ResidentCard
              key={r.id}
              resident={r}
              roomLabel={getRoomLabel(r.id)}
              resolvedPhotoUrl={resolvedPhotos[r.id] || null}
            />
          ))}
        </div>
      )}
    </div>
  );
}
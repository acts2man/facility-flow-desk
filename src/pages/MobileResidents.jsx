import { residentSearchText } from "@/lib/residentName";
import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, User, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";
import { MobileChip, MobileChipRow } from "@/components/mobile/MobileChip";
import PullToRefresh from "@/components/mobile/PullToRefresh";
import DoNotReadmitBadge from "@/components/residents/DoNotReadmitBadge";

// Mobile resident directory.
// - Top: sticky search input (debounce-free, in-memory filter over the same
//   Resident.list() the desktop page uses — query key is shared so the cache
//   stays warm).
// - Below: facility filter chips (derived from facilities the user can
//   access).
// - Each resident renders as a card: avatar/initials, name, age, facility,
//   room/bed, status badge. Tap → /residents/:id which routes via
//   ResponsiveContainer to MobileResidentDetail at <md.
//
// Server-side filter / infinite scroll are deferred — the desktop page
// currently fetches all residents in one query (Residents.jsx:33), so we
// mirror that for cache compatibility. A "Load more" sentinel is rendered
// as a TODO until pagination support lands.

const STATUS_TONES = {
  active:        { label: "Active",       chip: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  pending:       { label: "Pending",      chip: "bg-amber-50 text-amber-700 border-amber-200" },
  on_hold:       { label: "On Hold",      chip: "bg-amber-100 text-amber-800 border-amber-300" },
  hospitalized:  { label: "Hospitalized", chip: "bg-red-50 text-red-700 border-red-200" },
  discharged:    { label: "Discharged",   chip: "bg-gray-100 text-gray-600 border-gray-200" },
  deceased:      { label: "Deceased",     chip: "bg-gray-100 text-gray-600 border-gray-200" },
};

function formatStatus(s) {
  if (!s) return STATUS_TONES.active;
  return STATUS_TONES[s] || { label: s, chip: "bg-gray-100 text-gray-700 border-gray-200" };
}

function computeAge(dob) {
  if (!dob) return null;
  try {
    const d = new Date(dob);
    const diff = Date.now() - d.getTime();
    const ageDate = new Date(diff);
    return Math.abs(ageDate.getUTCFullYear() - 1970);
  } catch {
    return null;
  }
}

const PAGE_SIZE = 25;

export default function MobileResidents() {
  useMobileTitle("Residents");
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [page, setPage] = useState(1);
  const handleRefresh = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["residents"] }),
      qc.invalidateQueries({ queryKey: ["assignments"] }),
      qc.invalidateQueries({ queryKey: ["all-beds"] }),
      qc.invalidateQueries({ queryKey: ["all-rooms"] }),
      qc.invalidateQueries({ queryKey: ["facilities"] }),
    ]);
  }, [qc]);

  const { data: residents = [], isLoading } = useQuery({
    queryKey: ["residents"],
    queryFn: () => base44.entities.Resident.list("-created_date"),
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });
  const { data: assignments = [] } = useQuery({
    queryKey: ["assignments"],
    queryFn: () => base44.entities.Assignment.list(),
  });
  const { data: beds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  // Derive each resident's current bed/room/facility via Assignment chain
  // (per CLAUDE.md — never trust Resident.assigned_facility_id alone).
  const placementMap = useMemo(() => {
    const byAssignment = assignments.filter(a => a.status === "active");
    const bedMap = new Map(beds.map(b => [b.id, b]));
    const roomMap = new Map(rooms.map(r => [r.id, r]));
    const facMap = new Map(facilities.map(f => [f.id, f]));
    const out = new Map();
    for (const a of byAssignment) {
      const bed = bedMap.get(a.bed_id);
      const room = bed ? roomMap.get(bed.room_id) : null;
      const facility = room ? facMap.get(room.facility_id) : null;
      out.set(a.resident_id, { bed, room, facility });
    }
    return out;
  }, [assignments, beds, rooms, facilities]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return residents.filter(r => {
      const name = `${(r.full_name || "").toLowerCase()} ${residentSearchText(r)}`;
      if (q && !name.includes(q)) return false;
      if (statusFilter !== "all" && (r.status || "active") !== statusFilter) return false;
      if (facilityFilter !== "all") {
        const place = placementMap.get(r.id);
        if (place?.facility?.id !== facilityFilter) return false;
      }
      return true;
    });
  }, [residents, search, statusFilter, facilityFilter, placementMap]);

  const paged = useMemo(() => filtered.slice(0, page * PAGE_SIZE), [filtered, page]);
  const hasMore = paged.length < filtered.length;

  return (
    <PullToRefresh onRefresh={handleRefresh}>
    <div className="space-y-3 pb-2">
      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input
          type="search"
          value={search}
          onChange={e => { setSearch(e.target.value); setPage(1); }}
          placeholder="Search residents…"
          className="w-full h-11 pl-9 pr-9 rounded-lg bg-muted/60 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          aria-label="Search residents"
        />
        {search ? (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {/* Filter chips */}
      <MobileChipRow>
        <MobileChip active={statusFilter === "all"} onClick={() => { setStatusFilter("all"); setPage(1); }}>All statuses</MobileChip>
        <MobileChip active={statusFilter === "active"} onClick={() => { setStatusFilter("active"); setPage(1); }}>Active</MobileChip>
        <MobileChip active={statusFilter === "on_hold"} onClick={() => { setStatusFilter("on_hold"); setPage(1); }}>On hold</MobileChip>
        <MobileChip active={statusFilter === "hospitalized"} onClick={() => { setStatusFilter("hospitalized"); setPage(1); }}>Hospitalized</MobileChip>
        <MobileChip active={statusFilter === "pending"} onClick={() => { setStatusFilter("pending"); setPage(1); }}>Pending</MobileChip>
      </MobileChipRow>

      {facilities.length > 1 ? (
        <label className="block">
          <span className="sr-only">Home</span>
          <select
            value={facilityFilter}
            onChange={(e) => { setFacilityFilter(e.target.value); setPage(1); }}
            className="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm font-medium text-foreground"
          >
            <option value="all">All homes</option>
            {facilities.map(f => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </label>
      ) : null}

      {/* Results */}
      {isLoading ? (
        <MobileListSkeleton rows={6} />
      ) : filtered.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            icon={User}
            title="No residents match"
            subtitle="Try a different search, status or home."
          />
        </div>
      ) : (
        <>
          <ul className="space-y-2">
            {paged.map(r => {
              const place = placementMap.get(r.id);
              const status = formatStatus(r.status);
              const age = computeAge(r.date_of_birth);
              const name = r.full_name || `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unnamed";
              const initials = (r.first_name?.[0] || "") + (r.last_name?.[0] || "");
              return (
                <li key={r.id}>
                  <Link
                    to={`/residents/${r.id}`}
                    className="flex items-center gap-3 bg-card border border-border rounded-xl p-3 hover:bg-accent/40 transition-colors"
                  >
                    {r.photo_url ? (
                      <img
                        src={r.photo_url}
                        alt={name}
                        className="w-12 h-12 rounded-full object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center text-sm font-bold text-primary shrink-0">
                        {initials || <User className="w-5 h-5" />}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-foreground line-clamp-2 break-words flex-1">{name}</p>
                        <DoNotReadmitBadge resident={r} />
                        <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${status.chip}`}>
                          {status.label}
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {age ? `${age}y · ` : ""}
                        {place?.facility?.name?.replace(/^#\d+\s*/, "") || "No facility"}
                        {place?.room?.name ? ` · ${place.room.name}` : ""}
                        {place?.bed?.name ? `/${place.bed.name}` : ""}
                      </p>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>

          {hasMore ? (
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={() => setPage(p => p + 1)}
                className="h-11 px-4 rounded-md bg-card border border-border text-sm text-foreground hover:bg-accent/60"
              >
                Load more ({filtered.length - paged.length} remaining)
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
    </PullToRefresh>
  );
}


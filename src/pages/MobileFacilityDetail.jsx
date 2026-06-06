import { useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Building2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import PullToRefresh from "@/components/mobile/PullToRefresh";
import ReserveBedSheet from "@/components/mobile/occupancy/ReserveBedSheet";

// Mobile facility drill-down — bed grid.
// Each room renders as a card containing bed chips. Each chip is color-coded:
//   - vacant       → muted gray
//   - reserved     → blue
//   - occupied     → emerald (matches desktop palette per Phase 5 audit)
//   - on hold      → amber
//   - recuperative → magenta
//   - maintenance  → slate
//
// Tap an occupied bed → resident profile route /residents/:id.
// Tap a vacant bed   → ReserveBedSheet bottom sheet.
// Tap a reserved bed → show a small inline info (resident already reserved).
//
// Reuses the existing entity reads (Facility, Room, Bed, Assignment, Resident,
// ResidentHoldEvent, BillingProfile) via the same React Query keys the
// desktop Occupancy page uses.

const CHIP_STYLES = {
  vacant:        "bg-muted/70 text-foreground/70 border-border hover:bg-muted",
  reserved:      "bg-blue-50 text-blue-700 border-blue-200",
  occupied:      "bg-emerald-50 text-emerald-700 border-emerald-200",
  on_hold:       "bg-amber-50 text-amber-800 border-amber-200",
  recuperative:  "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200",
  maintenance:   "bg-slate-100 text-slate-700 border-slate-200",
};

function bedStatusFor({ bed, assignment, isOnHold, isRecuperative }) {
  if (bed.status === "maintenance") return "maintenance";
  if (!assignment) {
    if (bed.status === "reserved") return "reserved";
    return "vacant";
  }
  if (assignment.status === "reserved") return "reserved";
  if (isRecuperative) return "recuperative";
  if (isOnHold) return "on_hold";
  return "occupied";
}

export default function MobileFacilityDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [reserveTarget, setReserveTarget] = useState(null);
  const handleRefresh = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["facility", id] }),
      qc.invalidateQueries({ queryKey: ["all-rooms"] }),
      qc.invalidateQueries({ queryKey: ["all-beds"] }),
      qc.invalidateQueries({ queryKey: ["assignments"] }),
      qc.invalidateQueries({ queryKey: ["all-active-holds"] }),
    ]);
  }, [qc, id]);

  const { data: facility } = useQuery({
    queryKey: ["facility", id],
    queryFn: () => base44.entities.Facility.get(id),
    enabled: !!id,
  });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list() });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list() });
  const { data: assignments = [] } = useQuery({ queryKey: ["assignments"], queryFn: () => base44.entities.Assignment.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents"], queryFn: () => base44.entities.Resident.list() });
  const { data: activeHolds = [] } = useQuery({
    queryKey: ["all-active-holds"],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }),
  });
  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["all-billing-profiles"],
    queryFn: () => base44.entities.BillingProfile.list(),
  });

  const cleanName = (facility?.name || "Facility").replace(/^#\d+\s*/, "");
  useMobileTitle(facility ? cleanName : "Facility");

  const facilityRooms = useMemo(
    () => rooms.filter(r => r.facility_id === id).sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [rooms, id],
  );

  const onHoldResidentIds = useMemo(() => new Set(activeHolds.map(h => h.resident_id)), [activeHolds]);
  const recuperativeResidentIds = useMemo(() => {
    const ids = new Set();
    for (const p of billingProfiles) {
      if (p.payer_type === "MasterCare_Recoup" && p.status === "active") ids.add(p.resident_id);
    }
    return ids;
  }, [billingProfiles]);

  const assignmentByBed = useMemo(() => {
    const map = new Map();
    for (const a of assignments) {
      if (a.status === "active" || a.status === "reserved") {
        // Active wins if both are present for the same bed.
        if (a.status === "active" || !map.has(a.bed_id)) map.set(a.bed_id, a);
      }
    }
    return map;
  }, [assignments]);

  const residentById = useMemo(() => new Map(residents.map(r => [r.id, r])), [residents]);

  const handleBedTap = (bed, status, assignment, room) => {
    if (status === "occupied" || status === "on_hold" || status === "recuperative") {
      const residentId = assignment?.resident_id;
      if (residentId) navigate(`/residents/${residentId}`);
      return;
    }
    if (status === "vacant") {
      setReserveTarget({ bed, room });
      return;
    }
    // reserved / maintenance: no-op (could surface a future detail sheet later)
  };

  // Roster totals at the facility level. (Hooks must run unconditionally —
  // computed before the loading-state early return.)
  const facilityBeds = useMemo(() => {
    const roomIds = new Set(facilityRooms.map(r => r.id));
    return beds.filter(b => roomIds.has(b.room_id));
  }, [beds, facilityRooms]);
  const occupied = facilityBeds.filter(b => assignmentByBed.get(b.id)?.status === "active").length;
  const reserved = facilityBeds.filter(b => assignmentByBed.get(b.id)?.status === "reserved" || b.status === "reserved").length;
  const total = facilityBeds.length;
  const pct = total > 0 ? Math.round((occupied / total) * 100) : 0;

  if (!facility) {
    return (
      <div className="space-y-3 animate-pulse">
        <div className="h-24 bg-muted rounded-xl" />
        <div className="h-40 bg-muted rounded-xl" />
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={handleRefresh}>
      {/* Header */}
      <div className="bg-card border border-border rounded-xl p-4 mb-3">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => navigate("/occupancy")}
            aria-label="Back to occupancy"
            className="h-11 w-11 -ml-2 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="p-2 rounded-md bg-primary/10 text-primary shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground truncate">{cleanName}</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              {occupied} occupied · {reserved} reserved · {total} total
            </p>
            <div className="mt-2 h-1 bg-muted rounded-full overflow-hidden">
              <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
            </div>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="-mx-1 px-1 overflow-x-auto mobile-scroll mb-3">
        <div className="flex gap-2 min-w-max text-[10px]">
          {[
            { key: "occupied",     label: "Occupied" },
            { key: "vacant",       label: "Vacant" },
            { key: "reserved",     label: "Reserved" },
            { key: "on_hold",      label: "On hold" },
            { key: "recuperative", label: "Recuperative" },
            { key: "maintenance",  label: "Maintenance" },
          ].map(s => (
            <span key={s.key} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${CHIP_STYLES[s.key]}`}>
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              {s.label}
            </span>
          ))}
        </div>
      </div>

      {/* Rooms */}
      <ul className="space-y-2">
        {facilityRooms.map(room => {
          const roomBeds = facilityBeds.filter(b => b.room_id === room.id).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
          return (
            <li key={room.id} className="bg-card border border-border rounded-xl p-3">
              <p className="text-sm font-semibold text-foreground mb-2">
                {room.name || `Room ${room.room_number || ""}`}
                <span className="ml-2 text-[11px] text-muted-foreground">
                  {roomBeds.length} bed{roomBeds.length === 1 ? "" : "s"}
                </span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {roomBeds.map(bed => {
                  const assignment = assignmentByBed.get(bed.id);
                  const resident = assignment ? residentById.get(assignment.resident_id) : null;
                  const isOnHold = resident ? onHoldResidentIds.has(resident.id) : false;
                  const isRecuperative = resident ? recuperativeResidentIds.has(resident.id) : false;
                  const status = bedStatusFor({ bed, assignment, isOnHold, isRecuperative });
                  const chipClass = CHIP_STYLES[status];
                  const label = bed.name || bed.bed_label || bed.id?.slice(0, 4) || "?";
                  return (
                    <button
                      key={bed.id}
                      type="button"
                      onClick={() => handleBedTap(bed, status, assignment, room)}
                      className={`min-h-[44px] px-3 rounded-md border text-xs font-medium transition-colors ${chipClass}`}
                      aria-label={`Bed ${label} (${status})`}
                    >
                      <div className="flex flex-col items-center">
                        <span className="font-semibold">{label}</span>
                        {resident ? (
                          <span className="text-[10px] truncate max-w-[6rem]">
                            {resident.first_name || ""}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>

      {facilityRooms.length === 0 ? (
        <p className="text-xs text-muted-foreground px-1 mt-3">
          No rooms configured for this facility yet.
        </p>
      ) : null}

      {/* Helpful pointer back to the global occupancy list. */}
      <Link
        to="/occupancy"
        className="block mt-4 text-xs text-primary text-center"
      >
        Back to all homes
      </Link>

      {/* Reserve bed bottom sheet */}
      <ReserveBedSheet
        open={!!reserveTarget}
        onOpenChange={(v) => { if (!v) setReserveTarget(null); }}
        bed={reserveTarget?.bed}
        room={reserveTarget?.room}
        facility={facility}
      />
    </PullToRefresh>
  );
}

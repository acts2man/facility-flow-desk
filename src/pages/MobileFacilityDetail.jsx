import { useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Building2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import PullToRefresh from "@/components/mobile/PullToRefresh";
import ReserveBedSheet from "@/components/mobile/occupancy/ReserveBedSheet";
import { isASC, isILS, isKaiser, isMCRecup } from "@/lib/payerCanonical";
import { getBedStatusColor, OCCUPIED_STATUSES, BED_STATUS_LEGEND, isNotInUseBed } from "@/lib/bedStatusColor";
import { buildBillingReviewMap } from "@/lib/billingReview";
import {
  TRACKER_QUERY_KEYS,
  fetchTrackerAssignments,
  fetchTrackerBeds,
  fetchTrackerBillingProfiles,
  fetchTrackerResidents,
  fetchTrackerRooms,
} from "@/lib/vacancyTrackerData";

// Mobile facility drill-down — bed grid.
// Each room renders as a card containing bed chips. Chip color + status come
// from the SHARED helper src/lib/bedStatusColor.js — the same 8-state legend the
// desktop Vacancy Tracker uses, so the two boards can never diverge:
//   FILLED=green · VACANT=red · RESERVED=cyan · ON HOLD=orange ·
//   RECUPERATIVE=magenta · ILS/KAISER=blue · ASC=dark green ·
//   NEEDS BILLING REVIEW=gray (main homes only) · NOT IN USE=slate
//
// Tap an occupied bed → resident profile route /residents/:id.
// Tap a vacant bed   → ReserveBedSheet bottom sheet.
// Tap a reserved / not-available bed → no-op.
//
// Room, Bed, Assignment, Resident and BillingProfile come from the Vacancy
// Tracker's complete reads (vacancyTrackerData.js: every row, own keys shared
// with the desktop tracker). Facility, ResidentHoldEvent and PayerAlias keep
// their shared keys.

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
  const { data: rooms = [] } = useQuery({ queryKey: TRACKER_QUERY_KEYS.rooms, queryFn: fetchTrackerRooms });
  const { data: beds = [] } = useQuery({ queryKey: TRACKER_QUERY_KEYS.beds, queryFn: fetchTrackerBeds });
  const { data: assignments = [] } = useQuery({ queryKey: TRACKER_QUERY_KEYS.assignments, queryFn: fetchTrackerAssignments });
  const { data: residents = [] } = useQuery({ queryKey: TRACKER_QUERY_KEYS.residents, queryFn: fetchTrackerResidents });
  const { data: activeHolds = [] } = useQuery({
    queryKey: ["all-active-holds"],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }),
  });
  const { data: billingProfiles = [] } = useQuery({
    queryKey: TRACKER_QUERY_KEYS.billingProfiles,
    queryFn: fetchTrackerBillingProfiles,
  });
  // PayerAlias drives the ILS/Kaiser + ASC chip colors (ASC has no distinct
  // payer_type; only PayerAlias.canonical === 'asc' identifies it). Same query
  // key as the desktop board so the read is shared/deduped.
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const cleanName = (facility?.name || "Facility").replace(/^#\d+\s*/, "");
  useMobileTitle(facility ? cleanName : "Facility");

  const facilityRooms = useMemo(
    () => rooms.filter(r => r.facility_id === id).sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [rooms, id],
  );

  const aliasMap = useMemo(() => Object.fromEntries(payerAliases.map(a => [a.id, a])), [payerAliases]);

  const onHoldResidentIds = useMemo(() => new Set(activeHolds.map(h => h.resident_id)), [activeHolds]);
  // Recuperative detection mirrors the desktop board exactly (both stored
  // payer_type variants + canonical) so the two never diverge.
  const recuperativeResidentIds = useMemo(() => {
    const ids = new Set();
    for (const p of billingProfiles) {
      if (p.status !== "active") continue;
      if (
        p.payer_type === "MasterCare_Recoup" ||
        p.payer_type === "MasterCare_Recuperative" ||
        isMCRecup(aliasMap[p.payer_alias_id])
      ) {
        ids.add(p.resident_id);
      }
    }
    return ids;
  }, [billingProfiles, aliasMap]);

  // Payer color buckets ('blue' = ILS/Kaiser, 'forest' = ASC) — same derivation
  // as the desktop board so the shared helper produces identical colors.
  const residentPayerColorMap = useMemo(() => {
    const map = {};
    for (const p of billingProfiles) {
      if (p.status !== "active" || !p.resident_id) continue;
      const alias = aliasMap[p.payer_alias_id];
      let bucket = null;
      if (isASC(alias)) bucket = "forest";
      else if (isILS(alias) || isKaiser(alias) || p.payer_type === "ILS" || p.payer_type === "Kaiser") bucket = "blue";
      if (!bucket) continue;
      if (!map[p.resident_id] || p.is_primary) map[p.resident_id] = bucket;
    }
    return map;
  }, [billingProfiles, aliasMap]);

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
    if (OCCUPIED_STATUSES.has(status)) {
      const residentId = assignment?.resident_id;
      if (residentId) navigate(`/residents/${residentId}`);
      return;
    }
    if (status === "vacant") {
      setReserveTarget({ bed, room });
      return;
    }
    // reserved / not_available: no-op (could surface a future detail sheet later)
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

  // Grey "needs billing review" — same rule as the desktop board, main homes
  // only (bed-lease homes are left alone). Colour/label only, never counts.
  const billingReviewMap = useMemo(() => {
    if (facility?.facility_type !== "main") return new Map();
    const placedIds = facilityBeds
      .map(b => assignmentByBed.get(b.id))
      .filter(a => a?.status === "active")
      .map(a => a.resident_id);
    return buildBillingReviewMap(placedIds, billingProfiles, aliasMap);
  }, [facility, facilityBeds, assignmentByBed, billingProfiles, aliasMap]);
  // The slate "Not in Use" legend chip shows only when a bed has that status.
  const legend = facilityBeds.some(isNotInUseBed)
    ? BED_STATUS_LEGEND
    : BED_STATUS_LEGEND.filter(s => s.status !== "not_available");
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

      {/* Legend — rendered from the shared color source. */}
      <div className="-mx-1 px-1 overflow-x-auto mobile-scroll mb-3">
        <div className="flex gap-2 min-w-max text-[10px]">
          {legend.map(s => (
            <span
              key={s.status}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-medium"
              style={{ background: s.color, color: s.fg, borderColor: s.border }}
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: s.fg }} />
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
                  const payerColor = resident ? (residentPayerColorMap[resident.id] || null) : null;
                  const billingReview = resident ? (billingReviewMap.get(resident.id) || null) : null;
                  // Same shared helper the desktop board uses — identical states/colors.
                  const { status, color, textColor, borderColor, label: statusLabel } = getBedStatusColor({
                    bed, assignment, resident, isOnHold, isRecuperative, payerColor, billingReview,
                  });
                  const label = bed.name || bed.bed_label || bed.id?.slice(0, 4) || "?";
                  return (
                    <button
                      key={bed.id}
                      type="button"
                      onClick={() => handleBedTap(bed, status, assignment, room)}
                      className="min-h-[44px] px-3 rounded-md border text-xs font-medium transition-opacity hover:opacity-90"
                      style={{ background: color, color: textColor, borderColor }}
                      aria-label={`Bed ${label} (${status})`}
                    >
                      <div className="flex flex-col items-center">
                        <span className="font-semibold">{label}</span>
                        {resident ? (
                          <span className="text-[10px] truncate max-w-[6rem]">
                            {resident.first_name || ""}
                          </span>
                        ) : null}
                        {status === "billing_review" ? (
                          <span className="text-[9px] font-bold uppercase">
                            {statusLabel}{isOnHold ? " · On Hold" : ""}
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

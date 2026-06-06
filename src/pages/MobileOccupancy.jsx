import { useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bed, ChevronRight, Building2, Hospital, Wrench, Calendar, BedDouble } from "lucide-react";
import { addDays, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useMobileTitle } from "@/contexts/MobileTitleContext";
import { useAuth } from "@/lib/AuthContext";
import { useOccupancyData } from "@/hooks/useOccupancyData";
import PullToRefresh from "@/components/mobile/PullToRefresh";

// Mobile occupancy overview.
// Top: 6 horizontally scrollable summary chips (Vacant, Reserved, Hospital Hold,
// SNF Hold, Maintenance, Upcoming) — counts derived from real queries.
// Below: facility list as tappable cards with mini progress bars.
//
// Tap a facility -> /facilities/:id which renders MobileFacilityDetail at <md
// (via ResponsiveContainer in App.jsx) for the bed-grid drill-down.
//
// Notes:
// - "Reserved" uses Bed.status==="reserved" (mirrors the desktop legend) OR
//   any active Assignment with status==="reserved" (desktop creates both).
// - Hospital / SNF Hold counts split on ResidentHoldEvent.hold_type when that
//   field is present; if every active hold is missing hold_type they all
//   fall into Hospital Hold (the broader bucket) to avoid hiding events.
// - Maintenance uses Bed.status==="maintenance" — currently undocumented but
//   the desktop legend reserves the slot for it.
// - Upcoming = future-dated reserved Assignments (move-ins within 30 days).

function ChipCard({ icon: Icon, label, value, tone = "default" }) {
  const toneClass =
    tone === "danger" ? "border-destructive/40 bg-destructive/5"
      : tone === "warning" ? "border-amber-500/40 bg-amber-500/5"
      : tone === "info" ? "border-primary/40 bg-primary/5"
      : "border-border bg-card";
  return (
    <div className={`min-w-[124px] rounded-xl border p-3 ${toneClass}`}>
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Icon className="w-3 h-3" />
        {label}
      </div>
      <p className="text-2xl font-bold text-foreground tabular-nums mt-1">{value}</p>
    </div>
  );
}

export default function MobileOccupancy() {
  useMobileTitle("Occupancy");
  const qc = useQueryClient();
  const { allowedFacilityIds = [] } = useAuth();
  const scope = allowedFacilityIds.length > 0 ? allowedFacilityIds : undefined;
  const handleRefresh = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["facilities"] }),
      qc.invalidateQueries({ queryKey: ["all-rooms"] }),
      qc.invalidateQueries({ queryKey: ["all-beds"] }),
      qc.invalidateQueries({ queryKey: ["assignments"] }),
      qc.invalidateQueries({ queryKey: ["all-active-holds"] }),
    ]);
  }, [qc]);

  const occ = useOccupancyData({ facilityIds: scope });
  const { facilities, beds, assignments, totalBeds, occupiedBeds, vacantBeds, occupancyPct, perFacility, isLoading } = occ;

  const { data: activeHolds = [] } = useQuery({
    queryKey: ["all-active-holds"],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }),
  });

  // Hold buckets — split on hold_type when present, otherwise everything
  // goes to Hospital Hold so we don't silently hide events.
  const holdBuckets = useMemo(() => {
    let hospital = 0;
    let snf = 0;
    for (const h of activeHolds) {
      const type = (h.hold_type || "").toLowerCase();
      if (type === "snf") snf++;
      else hospital++;
    }
    return { hospital, snf };
  }, [activeHolds]);

  // Reserved beds: union of Bed.status==="reserved" and active reserved
  // Assignment rows (the desktop Assignments page sets both).
  const reservedCount = useMemo(() => {
    const reservedBedIds = new Set(beds.filter(b => b.status === "reserved").map(b => b.id));
    for (const a of assignments) {
      if (a.status === "reserved" && a.bed_id) reservedBedIds.add(a.bed_id);
    }
    return reservedBedIds.size;
  }, [beds, assignments]);

  const maintenanceCount = useMemo(
    () => beds.filter(b => b.status === "maintenance").length,
    [beds],
  );

  // Upcoming: future-dated reserved Assignments within the next 30 days.
  const upcomingCount = useMemo(() => {
    const cutoff = addDays(new Date(), 30);
    return assignments.filter(a => {
      if (a.status !== "reserved" || !a.start_date) return false;
      try {
        const d = parseISO(a.start_date);
        return d >= new Date() && d <= cutoff;
      } catch {
        return false;
      }
    }).length;
  }, [assignments]);

  if (isLoading) {
    return (
      <div className="space-y-3 animate-pulse">
        <div className="h-20 bg-muted rounded-xl" />
        <div className="h-32 bg-muted rounded-xl" />
        <div className="h-32 bg-muted rounded-xl" />
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={handleRefresh}>
    <div className="space-y-3 pb-2">
      {/* Overall headline */}
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex items-baseline gap-3">
          <Bed className="w-4 h-4 text-primary self-center" />
          <span className="text-3xl font-bold text-foreground tabular-nums">{occupancyPct}%</span>
          <span className="text-sm text-muted-foreground">
            {occupiedBeds} / {totalBeds} beds occupied
          </span>
        </div>
        <div className="mt-3 h-1.5 bg-muted rounded-full overflow-hidden">
          <div className="h-full bg-primary" style={{ width: `${occupancyPct}%` }} />
        </div>
      </div>

      {/* 6 summary chips */}
      <div className="-mx-1 px-1 overflow-x-auto mobile-scroll">
        <div className="flex gap-2 min-w-max">
          <ChipCard icon={BedDouble} label="Vacant"        value={vacantBeds}            tone="info" />
          <ChipCard icon={Calendar}  label="Reserved"      value={reservedCount}         tone="info" />
          <ChipCard icon={Hospital}  label="Hospital hold" value={holdBuckets.hospital}  tone="warning" />
          <ChipCard icon={Hospital}  label="SNF hold"      value={holdBuckets.snf}       tone="warning" />
          <ChipCard icon={Wrench}    label="Maintenance"   value={maintenanceCount} />
          <ChipCard icon={Calendar}  label="Upcoming"      value={upcomingCount}         tone="info" />
        </div>
      </div>

      {/* Facility list */}
      <p className="text-[11px] uppercase tracking-wider text-muted-foreground px-1 pt-2">
        {facilities.length} home{facilities.length === 1 ? "" : "s"}
      </p>

      <ul className="space-y-2">
        {perFacility.map(pf => (
          <li key={pf.facility.id}>
            <Link
              to={`/facilities/${pf.facility.id}`}
              className="flex items-center gap-3 bg-card border border-border rounded-xl p-3 hover:bg-accent/40 transition-colors"
            >
              <div className="p-2 rounded-md bg-primary/10 text-primary shrink-0">
                <Building2 className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground truncate">
                  {pf.facility.name.replace(/^#\d+\s*/, "")}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {pf.occupied} / {pf.total} occupied · {pf.vacant} open
                </p>
                <div className="mt-1.5 h-1 bg-muted rounded-full overflow-hidden">
                  <div className="h-full bg-primary" style={{ width: `${pf.pct}%` }} />
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className="text-sm font-semibold text-foreground tabular-nums">{pf.pct}%</p>
                <ChevronRight className="w-4 h-4 text-muted-foreground/60 ml-auto mt-1" />
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
    </PullToRefresh>
  );
}

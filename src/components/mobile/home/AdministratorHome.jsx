import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bed, Bell, UserCheck, Stethoscope, CalendarDays, Award } from "lucide-react";
import { differenceInDays, parseISO, addDays, isBefore } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useOccupancyData } from "@/hooks/useOccupancyData";
import HomeCard from "./HomeCard";
import MobileEmptyState from "../MobileEmptyState";

// Administrator / Home-Director / Licensee home screen.
// Scoped to the user's allowedFacilityIds when present; otherwise portfolio-wide.
//
// Cards (top to bottom):
//   1. Occupancy snapshot — useOccupancyData()
//   2. Alerts — SystemAlert entity, role-filtered
//   3. Pending Admissions (next 7 days) — Lead w/ scheduled_move_in
//   4. Backfill Alerts — BackfillPlan w/ expected_vacancy_date within 7 days
//   5. Hospitalized Residents — ResidentHoldEvent active rows
//   6. Today's Schedule — Shift entity (today's shifts)
//   7. Staff: Certs expiring — COMING SOON, no StaffCertification entity.
//
// `portfolio` prop (used by ExecutiveHome) forces facility filter to null
// so totals are portfolio-wide regardless of allowedFacilityIds.
export default function AdministratorHome({ portfolio = false }) {
  const { allowedFacilityIds: rawAllowedFacilityIds, functionalRole, user, isAuthReady } = useAuth();
  // null means "not limited to some homes" (or not loaded yet); treat as no filter.
  const allowedFacilityIds = rawAllowedFacilityIds || [];
  const scopeFacilityIds = portfolio ? undefined : (allowedFacilityIds.length > 0 ? allowedFacilityIds : undefined);

  const { totalBeds, occupiedBeds, vacantBeds, occupancyPct, perFacility, facilities, isLoading: occLoading } =
    useOccupancyData({ facilityIds: scopeFacilityIds });

  // 2. Alerts. Gate on isAuthReady so the queryKey doesn't fire under
  // functionalRole=null and cache a stale-role-scoped result.
  const { data: systemAlerts = [], isLoading: alertsLoading } = useQuery({
    queryKey: ["system-alerts-mobile-home", functionalRole],
    queryFn: async () => {
      const all = await base44.entities.SystemAlert.list("-triggered_at", 500);
      const unresolved = all.filter(a => !a.resolved_at);
      if (user?.role === "admin") return unresolved;
      return unresolved.filter(a => !a.assigned_role || a.assigned_role === functionalRole);
    },
    staleTime: 15000,
    enabled: isAuthReady,
  });
  const topAlerts = useMemo(() => systemAlerts.slice(0, 3), [systemAlerts]);

  // 3. Pending admissions (next 7 days)
  const { data: leads = [], isLoading: leadsLoading } = useQuery({
    queryKey: ["leads"],
    queryFn: () => base44.entities.Lead.list("-created_date", 500),
    enabled: isAuthReady,
  });
  const upcomingMoveIns = useMemo(() => {
    const cutoff = addDays(new Date(), 7);
    return leads.filter(l => {
      if (!l.scheduled_move_in) return false;
      try {
        const d = parseISO(l.scheduled_move_in);
        return !isBefore(d, new Date()) && isBefore(d, cutoff);
      } catch {
        return false;
      }
    });
  }, [leads]);

  // 4. Backfill alerts (vacancies within 7 days)
  const { data: backfillPlans = [], isLoading: bfLoading } = useQuery({
    queryKey: ["backfill-plans"],
    queryFn: () => base44.entities.BackfillPlan.list("-created_date", 500),
    enabled: isAuthReady,
  });
  const openBackfills = useMemo(() => {
    return backfillPlans.filter(bp => {
      if (bp.status === "completed" || bp.status === "cancelled") return false;
      if (!bp.expected_vacancy_date) return false;
      try {
        const days = differenceInDays(parseISO(bp.expected_vacancy_date), new Date());
        return days >= 0 && days <= 7;
      } catch {
        return false;
      }
    });
  }, [backfillPlans]);

  // 5. Hospitalized residents
  const { data: activeHolds = [], isLoading: holdsLoading } = useQuery({
    queryKey: ["all-active-holds"],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ status: "active" }),
    enabled: isAuthReady,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents"],
    queryFn: () => base44.entities.Resident.list(),
    enabled: isAuthReady,
  });
  const scopedHolds = useMemo(() => {
    if (!scopeFacilityIds) return activeHolds;
    const set = new Set(scopeFacilityIds);
    const residentToFacility = new Map(residents.map(r => [r.id, r.assigned_facility_id]));
    return activeHolds.filter(h => set.has(residentToFacility.get(h.resident_id)));
  }, [activeHolds, residents, scopeFacilityIds]);

  // 6. Today's schedule (shifts scheduled today)
  const { data: shifts = [], isLoading: shiftsLoading } = useQuery({
    queryKey: ["shifts-today"],
    queryFn: () => base44.entities.Shift.list("-shift_date", 500),
    enabled: isAuthReady,
  });
  const todaysShifts = useMemo(() => {
    // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
    const today = new Date().toISOString().slice(0, 10);
    return shifts.filter(s => (s.shift_date || "").slice(0, 10) === today);
  }, [shifts]);

  return (
    <div className="space-y-3">
      {/* 1. Occupancy snapshot */}
      <HomeCard
        title="Occupancy"
        subtitle={portfolio ? "Portfolio-wide" : `${facilities.length} home${facilities.length === 1 ? "" : "s"}`}
        icon={Bed}
        to="/occupancy"
        loading={occLoading}
      >
        <div className="flex items-baseline gap-3">
          <span className="text-3xl font-bold text-foreground tabular-nums">{occupancyPct}%</span>
          <span className="text-sm text-muted-foreground">
            {occupiedBeds} / {totalBeds} beds · {vacantBeds} open
          </span>
        </div>
        <div className="mt-3 h-1.5 bg-muted rounded-full overflow-hidden">
          <div
            className="h-full bg-primary"
            style={{ width: `${occupancyPct}%` }}
          />
        </div>
        {perFacility.length > 1 ? (
          <ul className="mt-3 space-y-1">
            {perFacility.slice(0, 3).map(pf => (
              <li key={pf.facility.id} className="text-xs text-foreground/80 flex items-center gap-2">
                <span className="flex-1 truncate">{pf.facility.name}</span>
                <span className="tabular-nums text-muted-foreground">
                  {pf.occupied}/{pf.total}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </HomeCard>

      {/* 2. Alerts */}
      <HomeCard
        title="Alerts"
        subtitle="Unresolved"
        icon={Bell}
        tone={systemAlerts.length > 0 ? "danger" : "default"}
        to="/alerts"
        loading={alertsLoading}
      >
        {systemAlerts.length > 0 ? (
          <>
            <p className="text-2xl font-bold text-foreground">{systemAlerts.length}</p>
            <ul className="mt-2 space-y-1">
              {topAlerts.map(a => (
                <li key={a.id} className="text-xs text-foreground/80 truncate">
                  {a.title || a.message || a.alert_domain || "Alert"}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <MobileEmptyState title="No alerts" subtitle="You're all caught up." />
        )}
      </HomeCard>

      {/* 3. Pending admissions */}
      <HomeCard
        title="Pending Admissions"
        subtitle="Next 7 days"
        icon={UserCheck}
        to="/pending-activations"
        loading={leadsLoading}
      >
        {upcomingMoveIns.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{upcomingMoveIns.length}</p>
        ) : (
          <MobileEmptyState title="No move-ins scheduled" subtitle="Within the next 7 days." />
        )}
      </HomeCard>

      {/* 4. Backfill alerts */}
      <HomeCard
        title="Backfill Alerts"
        subtitle="Vacancies within 7 days"
        icon={Bed}
        tone={openBackfills.length > 0 ? "warning" : "default"}
        to="/backfill"
        loading={bfLoading}
      >
        {openBackfills.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{openBackfills.length}</p>
        ) : (
          <MobileEmptyState title="No upcoming vacancies" />
        )}
      </HomeCard>

      {/* 5. Hospitalized residents */}
      <HomeCard
        title="Hospitalized"
        subtitle="On active hold (ER / Hospital / SNF)"
        icon={Stethoscope}
        tone={scopedHolds.length > 0 ? "warning" : "default"}
        to="/roster"
        loading={holdsLoading}
      >
        {scopedHolds.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{scopedHolds.length}</p>
        ) : (
          <MobileEmptyState title="No residents on hold" />
        )}
      </HomeCard>

      {/* 6. Today's schedule */}
      <HomeCard
        title="Today's Schedule"
        subtitle="Scheduled shifts"
        icon={CalendarDays}
        to="/scheduling"
        loading={shiftsLoading}
      >
        {todaysShifts.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{todaysShifts.length}</p>
        ) : (
          <MobileEmptyState title="Nothing scheduled today" />
        )}
      </HomeCard>

      {/* 7. Staff: certs expiring — coming soon */}
      <HomeCard title="Staff Certifications" subtitle="Expiring soon" icon={Award}>
        <MobileEmptyState
          tone="comingSoon"
          icon={Award}
          title="Cert tracking coming soon"
          subtitle="StaffCertification entity not in the system yet."
        />
      </HomeCard>
    </div>
  );
}

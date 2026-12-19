import React, { useMemo } from "react";
import { summarizeMainHomes } from "@/lib/occupancyCounts";
import { base44 } from "@/api/base44Client";
import { BILLING_PROFILE_OPERATIONAL_KEY } from "@/lib/billingProfileOperational";
import { fetchOperationalBillingProfiles } from "@/lib/billingProfileOperationalApi";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { ROLE_DEFAULT_LANDING } from "@/lib/permissions";
import CaregiverPortal from "@/pages/CaregiverPortal";
import HomeAdminDashboard from "@/components/dashboard/HomeAdminDashboard";
import HomeDirectorDashboard from "@/components/dashboard/HomeDirectorDashboard";
import ExecutiveDirectorDashboard from "@/components/dashboard/ExecutiveDirectorDashboard";
import AccountingManagerDashboard from "@/components/dashboard/AccountingManagerDashboard";
import PlacementAgentDashboard from "@/components/dashboard/PlacementAgentDashboard";
import AppManagerDashboard from "@/components/dashboard/AppManagerDashboard";
import ResidentServicesCoordinatorDashboard from "@/components/dashboard/ResidentServicesCoordinatorDashboard";
import OfficeManagerDashboard from "@/components/dashboard/OfficeManagerDashboard";
import TeamLeadDashboard from "@/components/dashboard/TeamLeadDashboard";
import OverseerDashboard from "@/components/dashboard/OverseerDashboard";
import BillingExceptionsPanel from "@/components/billing/BillingExceptionsPanel";
import { Building2, Users, DollarSign, UserCog, AlertTriangle, AlertCircle, Clock, CalendarOff, FileX, ChevronRight, ShieldCheck } from "lucide-react";
import InsuranceAlertsBanner from "@/components/dashboard/InsuranceAlertsBanner";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import LIC602AlertsBanner from "@/components/dashboard/LIC602AlertsBanner";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { formatDateOnly } from "@/lib/timezone";
import { calcRecuperativeStatus, calcRecuperativeDays, RECUPERATIVE_STATUS_LABELS } from "@/lib/recuperative";

// ─── helpers ────────────────────────────────────────────────────────────────

function daysUntil(dateStr) {
  if (!dateStr) return null;
  return Math.ceil((new Date(dateStr) - Date.now()) / 86400000);
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}

function daysSince(dateStr) {
  if (!dateStr) return 0;
  return Math.floor((Date.now() - new Date(dateStr)) / 86400000);
}

// ─── sub-components ─────────────────────────────────────────────────────────

function StatCard({ icon: IconComp, label, value, sub, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <IconComp className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground leading-none mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground leading-none">{value ?? "—"}</p>
          {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function SectionTitle({ children }) {
  return <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">{children}</h2>;
}

function AlertRow({ level, icon: Icon, title, detail, linkTo }) {
  const colors = {
    critical: "border-l-red-500 bg-red-50",
    warning:  "border-l-amber-500 bg-amber-50",
    info:     "border-l-blue-500 bg-blue-50",
  };
  const iconColors = {
    critical: "text-red-500",
    warning:  "text-amber-500",
    info:     "text-blue-500",
  };
  return (
    <div className={`border-l-4 rounded-r-lg px-4 py-3 flex items-center justify-between gap-3 ${colors[level]}`}>
      <div className="flex items-center gap-3 min-w-0">
        <Icon className={`w-4 h-4 shrink-0 ${iconColors[level]}`} />
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{title}</p>
          {detail && <p className="text-xs text-muted-foreground mt-0.5">{detail}</p>}
        </div>
      </div>
      {linkTo && (
        <Link to={linkTo} className="shrink-0 text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
          View <ChevronRight className="w-3 h-3" />
        </Link>
      )}
    </div>
  );
}

// ─── main page ───────────────────────────────────────────────────────────────

export const ROLE_DASHBOARDS = {
  caregiver:                      CaregiverPortal,
  care_home_staff:                CaregiverPortal,
  care_home_admin:                CaregiverPortal,
  home_admin:                     HomeAdminDashboard,
  home_director:                  HomeDirectorDashboard,
  executive_director:             ExecutiveDirectorDashboard,
  // Team Lead — NOT the Executive Dashboard (that was an error; see TeamLeadDashboard).
  compliance_manager:             TeamLeadDashboard,
  office_manager:                 OfficeManagerDashboard,
  accounting_manager:             AccountingManagerDashboard,
  placement_agent:                PlacementAgentDashboard,
  app_manager:                    AppManagerDashboard,
  resident_services_coordinator:  ResidentServicesCoordinatorDashboard,
  // Administrator Overseer (My Homes overseer portal). Having an entry here also keeps the company-wide fallback queries off.
  home_overseer:                  OverseerDashboard,
};

export default function Dashboard() {
  const { user, functionalRole } = useAuth();
  // Route every role to its own dedicated dashboard
  const RoleDashboard = ROLE_DASHBOARDS[functionalRole];

  const FIVE_MIN = 5 * 60 * 1000;
  // These queries feed ONLY the fallback screen below (a seat with no dashboard of its own). A seat that has one (`RoleDashboard`)
  // returns before using any of them, so they must not run for it: they used to load every resident, assignment, bed and staff row
  // (with pay columns) for a caregiver's home screen. `enabled: !RoleDashboard` keeps the hook order unchanged.

  const { data: facilities = [], isLoading: facilitiesLoading }   = useQuery({ queryKey: ["facilities"],           queryFn: () => base44.entities.Facility.list(),                    staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: rooms = [] }                                      = useQuery({ queryKey: ["all-rooms"],            queryFn: () => base44.entities.Room.list(),                        staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: beds = [], isLoading: bedsLoading }               = useQuery({ queryKey: ["all-beds"],             queryFn: () => base44.entities.Bed.list(),                         staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: assignments = [], isLoading: assignmentsLoading } = useQuery({ queryKey: ["assignments"],          queryFn: () => base44.entities.Assignment.list(),                  staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: residents = [], isLoading: residentsLoading }     = useQuery({ queryKey: ["residents", "all"],     queryFn: () => base44.entities.Resident.list(),                    staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: ledger = [] }          = useQuery({ queryKey: ["revenue-ledger"],       queryFn: () => base44.entities.RevenueLedger.list(),               staleTime: FIVE_MIN, enabled: !RoleDashboard });
  // Read the limited-data view, not the base table: this fires for EVERY seat
  // (the hook is above the `return <RoleDashboard/>` below), and the two alerts
  // it feeds need eight non-sensitive fields, not all seventy columns.
  const { data: billingProfiles = [] } = useQuery({ queryKey: BILLING_PROFILE_OPERATIONAL_KEY, queryFn: fetchOperationalBillingProfiles,                 staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: allStaff = [] }        = useQuery({ queryKey: ["staff"],                queryFn: () => base44.entities.Staff.list(),                       staleTime: FIVE_MIN, enabled: !RoleDashboard });
  const { data: timeLogs = [] }        = useQuery({ queryKey: ["all-timelogs"],         queryFn: () => base44.entities.TimeLog.list("-clock_in_time"),      staleTime: 60_000, enabled: !RoleDashboard });
  const { data: shifts = [] }          = useQuery({ queryKey: ["shifts"],               queryFn: () => base44.entities.Shift.list(),                       staleTime: 60_000, enabled: !RoleDashboard });
  const { data: backfillPlans = [] }   = useQuery({ queryKey: ["backfill-plans"],       queryFn: () => base44.entities.BackfillPlan.list(),                staleTime: FIVE_MIN, enabled: !RoleDashboard });



  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const staffMap    = useMemo(() => Object.fromEntries(allStaff.map(s => [s.id, s])),  [allStaff]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f.name])), [facilities]);

  // ── Occupancy ──────────────────────────────────────────────────────────────
  // One shared rule (src/lib/occupancyCounts.js): main homes only, occupied =
  // active assignment, vacant = bookable openings. Same as the Vacancy Tracker.
  const bedCounts    = useMemo(() => summarizeMainHomes(facilities, rooms, beds, assignments), [facilities, rooms, beds, assignments]);
  const totalBeds    = bedCounts.total;
  const occupiedBeds = bedCounts.occupied;
  const vacantBeds   = bedCounts.vacant;
  const occupancyPct = bedCounts.pct;

  // ── Residents ─────────────────────────────────────────────────────────────
  // Active Residents = count of residents with active assignments
  const activeResidents = useMemo(() => new Set(assignments.filter(a => a.status === "active").map(a => a.resident_id)).size, [assignments]);
  const thirtyDaysAgo    = daysAgo(30);
  // New Placements = active assignments created in last 30 days
  const newPlacements    = useMemo(() => assignments.filter(a => a.status === "active" && new Date(a.start_date) >= thirtyDaysAgo).length, [assignments, thirtyDaysAgo]);
  // Transfers = completed assignments in last 30 days
  const transfers        = useMemo(() => assignments.filter(a => a.status === "completed" && a.end_date && new Date(a.end_date) >= thirtyDaysAgo).length, [assignments, thirtyDaysAgo]);

  // ── Revenue ───────────────────────────────────────────────────────────────
  const nowPT      = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const monthStart = nowPT.slice(0, 7) + "-01";
  const monthLedger = ledger.filter(e => e.billing_period_start >= monthStart);
  const totalRevenue   = monthLedger.reduce((s, e) => s + (e.amount || 0), 0);
  const pendingRevenue = monthLedger.filter(e => e.status === "pending").reduce((s, e) => s + (e.amount || 0), 0);
  const paidRevenue    = monthLedger.filter(e => e.status === "paid").reduce((s, e) => s + (e.amount || 0), 0);

  const fmt$ = (n) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

  // ── Workforce ─────────────────────────────────────────────────────────────
  const clockedIn    = timeLogs.filter(l => !l.clock_out_time).length;
  const todayStr     = nowPT;
  const todayShifts  = shifts.filter(s => s.shift_date === todayStr);
  const scheduledToday = todayShifts.filter(s => s.status === "scheduled").length;
  const missedToday    = todayShifts.filter(s => s.status === "missed").length;

  // ── ALERTS ────────────────────────────────────────────────────────────────

  // A. Recuperative alerts (uses shared lib)
  const recoupAlerts = useMemo(() => {
    return billingProfiles
      .filter(p => p.billing_type === "recuperative" && p.status === "active")
      .map(p => {
        const status = calcRecuperativeStatus(p);
        if (status === "normal" || !status) return null;
        const days = calcRecuperativeDays(p);
        const resident = residentMap[p.resident_id];
        const name = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";
        const level = status === "exceeded" || status === "critical" ? "critical" : "warning";
        return { id: p.id, name, days, level, label: RECUPERATIVE_STATUS_LABELS[status] };
      })
      .filter(Boolean)
      .sort((a, b) => b.days - a.days);
  }, [billingProfiles, residentMap]);

  // B. Missing billing profiles (active assignment, no active billing profile)
  const missingBilling = useMemo(() => {
    const activeAssignments = assignments.filter(a => a.status === "active");
    return activeAssignments.filter(a => {
      const hasProfile = billingProfiles.some(p => p.resident_id === a.resident_id && p.status === "active");
      return !hasProfile;
    }).map(a => {
      const r = residentMap[a.resident_id];
      return { id: a.id, name: r ? `${r.first_name} ${r.last_name}` : "Unknown" };
    });
  }, [assignments, billingProfiles, residentMap]);

  // C. Open time logs (no clock-out)
  const openLogs = useMemo(() => {
    return timeLogs
      .filter(l => !l.clock_out_time)
      .map(l => {
        const s = staffMap[l.staff_id];
        const hours = daysSince(l.clock_in_time) * 24 + ((Date.now() - new Date(l.clock_in_time)) % 86400000) / 3600000;
        return {
          id: l.id,
          name: s ? `${s.first_name} ${s.last_name}` : "Unknown Staff",
          facility: facilityMap[l.facility_id] || "Unknown",
          since: formatDateOnly(l.clock_in_time?.slice(0, 10)),
          hours: ((Date.now() - new Date(l.clock_in_time)) / 3600000),
        };
      });
  }, [timeLogs, staffMap, facilityMap]);

  // D. Upcoming vacancies (within 7 days)
  const upcomingVacancies = useMemo(() => {
    return backfillPlans
      .filter(p => p.status !== "completed" && p.status !== "cancelled" && p.expected_vacancy_date)
      .map(p => ({ ...p, daysLeft: daysUntil(p.expected_vacancy_date) }))
      .filter(p => p.daysLeft !== null && p.daysLeft <= 7 && p.daysLeft >= 0)
      .sort((a, b) => a.daysLeft - b.daysLeft);
  }, [backfillPlans]);

  const totalAlerts = recoupAlerts.length + missingBilling.length + openLogs.length + upcomingVacancies.length;

  if (RoleDashboard) return <RoleDashboard user={user} />;

  // Roles without a dedicated dashboard component but with a default landing
  // (e.g. it_department → /security-dashboard) get redirected from "/".
  const defaultLanding = ROLE_DEFAULT_LANDING[functionalRole];
  if (defaultLanding) return <Navigate to={defaultLanding} replace />;

  const isLoading = facilitiesLoading || bedsLoading || assignmentsLoading || residentsLoading;
  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Operations Command Center" description="Live overview of occupancy, revenue, and workforce activity" />

      <TaskDashboardCards />

      {/* ── OCCUPANCY ────────────────────────────────────────────────────────── */}
       <SectionTitle>Occupancy</SectionTitle>
       <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
         <StatCard icon={Building2} label="Facilities"   value={facilities.length} />
         <StatCard icon={Building2} label="Occupancy %"  value={`${occupancyPct}%`} sub={`${occupiedBeds} of ${totalBeds} beds`} />
         <StatCard icon={Users}     label="Occupied"     value={occupiedBeds} accent="bg-primary" />
         <StatCard icon={Building2} label="Total Beds"   value={totalBeds} />
         <StatCard icon={Building2} label="Vacant"       value={vacantBeds} />
       </div>

       {/* ── RESIDENTS ────────────────────────────────────────────────────────── */}
       <SectionTitle>Residents</SectionTitle>
       <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
         <StatCard icon={Users} label="Active Residents"       value={activeResidents} />
         <StatCard icon={Users} label="New Placements (30d)"   value={newPlacements} />
         <StatCard icon={Users} label="Transfers (30d)"        value={transfers} />
       </div>

       {/* ── REVENUE ──────────────────────────────────────────────────────────── */}
       <SectionTitle>Revenue — Current Month</SectionTitle>
       <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
         <StatCard icon={DollarSign} label="Paid"           value={fmt$(paidRevenue)} />
         <StatCard icon={DollarSign} label="Pending"        value={fmt$(pendingRevenue)} sub="Not yet billed" />
         <StatCard icon={DollarSign} label="Total Charges"  value={fmt$(totalRevenue)} />
       </div>

       {/* ── WORKFORCE ────────────────────────────────────────────────────────── */}
       <SectionTitle>Workforce — Today</SectionTitle>
       <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
         <StatCard icon={Clock}    label="Currently Clocked In" value={clockedIn} accent={clockedIn > 0 ? "bg-emerald-500" : undefined} />
         <StatCard icon={AlertTriangle} label="Missed Shifts"   value={missedToday} accent={missedToday > 0 ? "bg-red-500" : undefined} />
         <StatCard icon={UserCog}  label="Shifts Scheduled"     value={scheduledToday} />
       </div>

      {/* ── INSURANCE ALERTS ─────────────────────────────────────────────────── */}
      <InsuranceAlertsBanner />

      {/* ── LIC 602 ALERTS ───────────────────────────────────────────────────── */}
      <LIC602AlertsBanner />

      {/* ── BILLING EXCEPTIONS ───────────────────────────────────────────────── */}
      <BillingExceptionsPanel />

      {/* ── ALERTS ───────────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between mb-3">
        <SectionTitle>Alerts</SectionTitle>
        {totalAlerts > 0 && (
          <Badge className="bg-red-100 text-red-700 border-0 mb-3">{totalAlerts} active</Badge>
        )}
      </div>

      {totalAlerts === 0 ? (
        <Card>
          <CardContent className="py-10 text-center">
            <ShieldCheck className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">No alerts — all systems look good.</p>
            <Link to="/system-health" className="text-xs text-primary underline mt-1 block">View System Health</Link>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">

          {/* Recuperative Alerts */}
          {recoupAlerts.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Recuperative Billing</p>
              <div className="space-y-2">
                {recoupAlerts.map(a => (
                  <AlertRow
                    key={a.id}
                    level={a.level}
                    icon={AlertCircle}
                    title={a.name}
                    detail={`${a.label} — ${a.days} days since billing start`}
                    linkTo="/residents"
                  />
                ))}
              </div>
            </div>
          )}

          {/* Missing Billing */}
          {missingBilling.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Missing Billing Profile</p>
              <div className="space-y-2">
                {missingBilling.map(r => (
                  <AlertRow
                    key={r.id}
                    level="warning"
                    icon={FileX}
                    title={r.name}
                    detail="Active assignment with no active billing profile"
                    linkTo="/residents"
                  />
                ))}
              </div>
            </div>
          )}

          {/* Open Time Logs */}
          {openLogs.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Open Time Logs (No Clock-Out)</p>
              <div className="space-y-2">
                {openLogs.map(l => (
                  <AlertRow
                    key={l.id}
                    level={l.hours > 12 ? "critical" : "info"}
                    icon={Clock}
                    title={l.name}
                    detail={`${l.facility} · Clocked in ${l.hours.toFixed(1)}h ago (since ${l.since})`}
                    linkTo="/timelogs"
                  />
                ))}
              </div>
            </div>
          )}

          {/* Upcoming Vacancies */}
          {upcomingVacancies.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Upcoming Vacancies (Next 7 Days)</p>
              <div className="space-y-2">
                {upcomingVacancies.map(p => (
                  <AlertRow
                    key={p.id}
                    level={p.daysLeft <= 2 ? "critical" : "warning"}
                    icon={CalendarOff}
                    title={`Vacancy in ${p.daysLeft === 0 ? "today" : `${p.daysLeft} day${p.daysLeft !== 1 ? "s" : ""}`}`}
                    detail={`Expected: ${formatDateOnly(p.expected_vacancy_date)}`}
                    linkTo={`/backfill/${p.id}`}
                  />
                ))}
              </div>
            </div>
          )}

        </div>
      )}
    </div>
  );
}
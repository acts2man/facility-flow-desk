import React, { useMemo, useEffect } from "react";
import { summarizeMainHomes } from "@/lib/occupancyCounts";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Building2, Users, DollarSign, Clock, AlertTriangle, ShieldCheck,
  BarChart2, ChevronRight, FileText, Kanban, TrendingUp
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import ReviewDueTile from "@/components/dashboard/ReviewDueTile";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import MasterCareReportReadyCard from "@/components/finance/MasterCareReportReadyCard";

function StatCard({ icon: Icon, label, value, sub, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground">{value ?? "—"}</p>
          {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function QuickLink({ label, to, icon: Icon }) {
  return (
    <Link to={to} className="flex items-center justify-between p-4 border rounded-lg bg-card hover:bg-accent transition-colors">
      <div className="flex items-center gap-3">
        <Icon className="w-4 h-4 text-primary" />
        <span className="text-sm font-medium">{label}</span>
      </div>
      <ChevronRight className="w-4 h-4 text-muted-foreground" />
    </Link>
  );
}

export default function ExecutiveDirectorDashboard({ user }) {
  const qc = useQueryClient();

  const { data: facilities = [] }      = useQuery({ queryKey: ["facilities"],        queryFn: () => base44.entities.Facility.list() });
  const { data: rooms = [] }           = useQuery({ queryKey: ["all-rooms"],         queryFn: () => base44.entities.Room.list() });
  const { data: beds = [] }            = useQuery({ queryKey: ["all-beds"],          queryFn: () => base44.entities.Bed.list() });
  const { data: assignments = [] }     = useQuery({ queryKey: ["assignments"],       queryFn: () => base44.entities.Assignment.list() });
  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],         queryFn: () => base44.entities.Resident.list() });
  const { data: timeLogs = [] }        = useQuery({ queryKey: ["all-timelogs"],      queryFn: () => base44.entities.TimeLog.list("-clock_in_time") });
  const { data: shifts = [] }          = useQuery({ queryKey: ["shifts"],            queryFn: () => base44.entities.Shift.list() });
  const { data: ledger = [] }          = useQuery({ queryKey: ["revenue-ledger"],    queryFn: () => base44.entities.RevenueLedger.list() });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["billing-profiles"],  queryFn: () => base44.entities.BillingProfile.list() });

  useEffect(() => {
    const unsubs = [
      base44.entities.Assignment.subscribe(() => qc.invalidateQueries({ queryKey: ["assignments"] })),
      base44.entities.TimeLog.subscribe(() => qc.invalidateQueries({ queryKey: ["all-timelogs"] })),
      base44.entities.Resident.subscribe(() => qc.invalidateQueries({ queryKey: ["residents", "all"] })),
    ];
    return () => unsubs.forEach(u => u());
  }, [qc]);

  const activeAssignments = useMemo(() => assignments.filter(a => a.status === "active"), [assignments]);
  // Shared rule (src/lib/occupancyCounts.js): main homes only, same as the Vacancy Tracker.
  const bedCounts = useMemo(() => summarizeMainHomes(facilities, rooms, beds, assignments), [facilities, rooms, beds, assignments]);
  const totalBeds = bedCounts.total;
  const occupiedBeds = bedCounts.occupied;
  const occupancyPct = bedCounts.pct;

  const nowPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const monthStart = nowPT.slice(0, 7) + "-01";
  const monthRevenue = ledger.filter(e => e.billing_period_start >= monthStart).reduce((s, e) => s + (e.amount || 0), 0);
  const openLogs = timeLogs.filter(l => !l.clock_out_time).length;
  const missedShifts = shifts.filter(s => s.shift_date === nowPT && s.status === "missed").length;

  const activeResidents = useMemo(() => new Set(activeAssignments.map(a => a.resident_id)).size, [activeAssignments]);

  return (
    <div>
      <PageHeader title="Executive Dashboard" description="Company-wide operations overview — full visibility" />

      <TaskDashboardCards />

      {/* Lawsuits due for review — renders only for canViewLawsuits seats; the
          database (review_due_items) returns nothing to anyone else. */}
      <ReviewDueTile />

      <MasterCareReportReadyCard className="mb-8" />

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Follow-ups</h2>
      <div className="mb-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MyFollowUpsWidget />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Occupancy</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard icon={Building2} label="Facilities"   value={facilities.length} />
        <StatCard icon={Users}     label="Active Residents" value={activeResidents} accent="bg-primary" />
        <StatCard icon={Building2} label="Beds Occupied" value={`${occupiedBeds}/${totalBeds}`} />
        <StatCard icon={TrendingUp} label="Occupancy"   value={`${occupancyPct}%`} />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Revenue — This Month</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={DollarSign} label="Total Charges" value={`$${monthRevenue.toLocaleString()}`} />
        <StatCard icon={DollarSign} label="Active Billing Profiles" value={billingProfiles.filter(p => p.status === "active").length} />
        <StatCard icon={DollarSign} label="All Residents" value={residents.length} sub="across all facilities" />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Workforce — Today</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-8">
        <StatCard icon={Clock}         label="Open Time Logs"  value={openLogs}     accent={openLogs > 0 ? "bg-amber-500" : undefined} />
        <StatCard icon={AlertTriangle} label="Missed Shifts"   value={missedShifts} accent={missedShifts > 0 ? "bg-red-500" : undefined} />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Executive Actions</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Executive Overview",    to: "/executive-overview",  icon: BarChart2 },
          { label: "Compliance Reports",    to: "/compliance-reports",  icon: ShieldCheck },
          { label: "All Residents",         to: "/residents",           icon: Users },
          { label: "Placement Pipeline",    to: "/pipeline",            icon: Kanban },
          { label: "Report Center",         to: "/reports",             icon: FileText },
          { label: "All Facilities",        to: "/facilities",          icon: Building2 },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>
    </div>
  );
}
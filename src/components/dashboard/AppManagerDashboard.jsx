import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import BillingExceptionsPanel from "@/components/billing/BillingExceptionsPanel";
import {
  Users, Building2, Settings, Shield, DatabaseZap, Zap,
  FileText, BarChart2, ChevronRight, ShieldCheck, CheckCircle, LinkIcon, AlertCircle
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import ReviewDueTile from "@/components/dashboard/ReviewDueTile";
import { calcRecuperativeStatus, calcRecuperativeDays, RECUPERATIVE_STATUS_LABELS } from "@/lib/recuperative";
import ReceiptsPendingWidget from "@/components/finance/ReceiptsPendingWidget";
import ReconciliationStatusWidget from "@/components/finance/ReconciliationStatusWidget";

function StatCard({ icon: Icon, label, value, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground">{value ?? "—"}</p>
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

export default function AppManagerDashboard({ user }) {
  const { data: users = [] }           = useQuery({ queryKey: ["all-users"],           queryFn: () => base44.entities.User.list() });
  const { data: facilities = [] }      = useQuery({ queryKey: ["facilities"],           queryFn: () => base44.entities.Facility.list() });
  const { data: staff = [] }           = useQuery({ queryKey: ["staff"],               queryFn: () => base44.entities.Staff.list() });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["all-billing-profiles"], queryFn: () => base44.entities.BillingProfile.list() });
  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],            queryFn: () => base44.entities.Resident.list() });

  const adminUsers = users.filter(u => u.role === "admin").length;

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  const recoupAlerts = useMemo(() => {
    return billingProfiles
      .filter(p => p.billing_type === "recuperative" && p.status === "active")
      .map(p => {
        const status = calcRecuperativeStatus(p);
        if (status === "normal" || !status) return null;
        const days = calcRecuperativeDays(p);
        const resident = residentMap[p.resident_id];
        if (!resident) return null;
        const name = `${resident.first_name} ${resident.last_name}`;
        const facility = facilityMap[resident.assigned_facility_id];
        const facilityName = facility?.name || "Unknown Facility";
        const daysRemaining = Math.max(0, 90 - days);
        const level = status === "exceeded" ? "exceeded" : status === "critical" ? "critical" : "warning";
        return { id: p.id, residentId: p.resident_id, name, days, daysRemaining, facilityName, level, label: RECUPERATIVE_STATUS_LABELS[status] };
      })
      .filter(Boolean)
      .sort((a, b) => b.days - a.days);
  }, [billingProfiles, residentMap, facilityMap]);

  const firstName = user?.first_name || (user?.full_name ? user.full_name.split(" ")[0] : null) || "there";

  return (
    <div>
      {firstName === "Troy" ? (
        <PageHeader title="Welcome back, Troy." description="Here's what's happening in your dashboard." />
      ) : (
        <PageHeader title="System Administration" description="Full system access — manage users, settings, and infrastructure" />
      )}

      <TaskDashboardCards />

      {/* Lawsuits due for review — renders only for canViewLawsuits seats; the
          database (review_due_items) returns nothing to anyone else. */}
      <ReviewDueTile />

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Follow-ups</h2>
      <div className="mb-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MyFollowUpsWidget />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">System Overview</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard icon={Users}     label="Total Users"     value={users.length} />
        <StatCard icon={Shield}    label="Admin Users"     value={adminUsers} />
        <StatCard icon={Building2} label="Facilities"      value={facilities.length} />
        <StatCard icon={Users}     label="Staff"           value={staff.length} />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">User & Access Management</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        {[
          { label: "User Access Control", to: "/AdminUsers",      icon: Users },
          { label: "User Management",     to: "/user-management", icon: Users },
          { label: "Roles & Permissions", to: "/RolesPermissions", icon: Shield },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">System Configuration</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        {[
          { label: "Settings",            to: "/AdminSettings",          icon: Settings },
          { label: "Feature Flags",       to: "/AdminToggle",            icon: Settings },
          { label: "Disclaimer Settings", to: "/DisclaimerSettings",     icon: FileText },
          { label: "Workflows",           to: "/WorkflowBuilder",        icon: Zap },
          { label: "Integrations",        to: "/AccountingIntegrations", icon: LinkIcon },
          { label: "LLC Directory",       to: "/LLCList",                icon: Building2 },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Finance Widgets</h2>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
        <ReceiptsPendingWidget />
        <ReconciliationStatusWidget />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Data & Infrastructure</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        {[
          { label: "System Health",       to: "/system-health",          icon: ShieldCheck },
          { label: "Data Audit",          to: "/data-audit",             icon: ShieldCheck },
          { label: "Audit Log",           to: "/audit-log",              icon: FileText },
          { label: "Accounting Exceptions", to: "/accounting-exceptions", icon: ShieldCheck },
          { label: "Resident Import",     to: "/resident-import",        icon: DatabaseZap },
          { label: "Duplicate Manager",   to: "/duplicate-manager",      icon: DatabaseZap },
          { label: "Pending Approvals",   to: "/PendingApprovals",       icon: CheckCircle },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>

      {recoupAlerts.length > 0 && (
        <>
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
            Recuperative Alerts
            <Badge className="ml-2 bg-red-100 text-red-700 border-0 normal-case text-xs font-semibold">{recoupAlerts.length}</Badge>
          </h2>
          <div className="space-y-2 mb-8">
            {recoupAlerts.map(a => {
              const colors = {
                exceeded: "border-l-red-500 bg-red-50",
                critical: "border-l-orange-500 bg-orange-50",
                warning:  "border-l-amber-400 bg-amber-50",
              };
              const iconColors = {
                exceeded: "text-red-500",
                critical: "text-orange-500",
                warning:  "text-amber-500",
              };
              const badgeColors = {
                exceeded: "bg-red-100 text-red-700",
                critical: "bg-orange-100 text-orange-700",
                warning:  "bg-amber-100 text-amber-700",
              };
              return (
                <div key={a.id} className={`border-l-4 rounded-r-lg px-4 py-3 flex items-center justify-between gap-3 ${colors[a.level]}`}>
                  <div className="flex items-center gap-3 min-w-0">
                    <AlertCircle className={`w-4 h-4 shrink-0 ${iconColors[a.level]}`} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-medium text-foreground">{a.name}</p>
                        <Badge className={`text-xs border-0 ${badgeColors[a.level]}`}>{a.label}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {a.facilityName} · {a.days} days used · {a.daysRemaining} days remaining
                      </p>
                    </div>
                  </div>
                  <Link
                    to={`/residents/${a.residentId}?tab=billing`}
                    className="shrink-0 text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5"
                  >
                    View <ChevronRight className="w-3 h-3" />
                  </Link>
                </div>
              );
            })}
          </div>
        </>
      )}

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Billing Operations</h2>
      <BillingExceptionsPanel />
    </div>
  );
}
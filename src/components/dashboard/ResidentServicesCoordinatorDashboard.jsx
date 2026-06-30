import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import {
  Users, ClipboardList, FileText, ChevronRight, AlertTriangle, Bell, ShieldCheck,
  ArrowLeftRight, MessageSquare,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import MasterCareReportReadyCard from "@/components/finance/MasterCareReportReadyCard";
import { useIntakeQueue } from "@/hooks/useIntakeQueue";
import { getPendingActivationResidents } from "@/lib/pendingActivations";

function ptToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

const SEVERITY_BADGE = {
  critical: "bg-red-100 text-red-700",
  warning: "bg-amber-100 text-amber-700",
  info: "bg-blue-100 text-blue-700",
};

// Clickable metric card.
function StatCard({ icon: Icon, label, value, sub, accent, to }) {
  const inner = (
    <Card className={to ? "hover:border-primary/40 transition-colors cursor-pointer h-full" : "h-full"}>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground leading-none">{value ?? "—"}</p>
          {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
  return to ? <Link to={to}>{inner}</Link> : inner;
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

function humanizeType(t) {
  if (!t) return "Other";
  return t.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

export default function ResidentServicesCoordinatorDashboard() {
  const { actualUser, functionalRole } = useAuth();
  const userId = actualUser?.id;
  const today = ptToday();

  // Shared intake aggregation (same source as the Compliance queue page).
  const { totalOpenResidents, countsByItemKey, itemSkeleton } = useIntakeQueue("compliance");

  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],         queryFn: () => base44.entities.Resident.list() });
  const { data: assignments = [] }     = useQuery({ queryKey: ["assignments"],              queryFn: () => base44.entities.Assignment.list() });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["all-billing-profiles"],     queryFn: () => base44.entities.BillingProfile.list() });
  const { data: facilities = [] }      = useQuery({ queryKey: ["facilities"],               queryFn: () => base44.entities.Facility.list() });
  const { data: systemAlerts = [] }    = useQuery({ queryKey: ["system-alerts-rsc"],        queryFn: () => base44.entities.SystemAlert.filter({ resolved_at: null }) });

  // My follow-ups — SAME query MyFollowUpsWidget uses.
  const { data: followUps = [] } = useQuery({
    queryKey: ["my-followups", userId],
    queryFn: () => base44.entities.NoteFollowUp.filter({ assigned_to_user_id: userId, status: "open" }, "due_date", 200),
    enabled: !!userId,
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  // Pending activations — shared predicate with the Pending Activations page so
  // the count matches exactly.
  const pendingActivations = getPendingActivationResidents(residents, assignments, billingProfiles, facilities).length;

  // Unified compliance alerts feed: domain === "compliance" + role-visible.
  const complianceAlerts = useMemo(() =>
    systemAlerts.filter(a =>
      a.alert_domain === "compliance" &&
      (!a.assigned_role || a.assigned_role === functionalRole)
    ),
    [systemAlerts, functionalRole]
  );

  const alertGroups = useMemo(() => {
    const groups = {};
    for (const a of complianceAlerts) {
      const k = a.alert_type || "other";
      (groups[k] = groups[k] || []).push(a);
    }
    return Object.entries(groups);
  }, [complianceAlerts]);

  // Follow-up counts (same shape as the widget).
  const myFollowUps = useMemo(() => (followUps || []).filter(f => !f.deleted_at), [followUps]);
  const followUpCount = myFollowUps.length;
  const followUpOverdue = myFollowUps.filter(f => f.due_date && f.due_date < today).length;

  return (
    <div>
      <PageHeader
        title="Compliance Hub"
        description="Intake compliance, alerts, and your worklist in one place"
      />

      <MasterCareReportReadyCard className="mb-8" />

      {/* Workload metrics */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Workload</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard
          icon={ShieldCheck}
          label="Open compliance items"
          value={totalOpenResidents}
          accent={totalOpenResidents > 0 ? "bg-amber-500" : undefined}
          to="/intake-queue/compliance"
        />
        <StatCard
          icon={AlertTriangle}
          label="Compliance alerts"
          value={complianceAlerts.length}
          accent={complianceAlerts.length > 0 ? "bg-red-500" : undefined}
          to="/alerts?category=compliance"
        />
        <StatCard
          icon={ClipboardList}
          label="Pending activations"
          value={pendingActivations}
          accent={pendingActivations > 0 ? "bg-amber-500" : undefined}
          to="/pending-activations"
        />
        <StatCard
          icon={Bell}
          label="My follow-ups"
          value={followUpCount}
          sub={followUpOverdue > 0 ? `${followUpOverdue} overdue` : undefined}
          accent={followUpOverdue > 0 ? "bg-red-500" : undefined}
        />
      </div>

      {/* Compliance queue preview — workload by item type */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Compliance Queue</h2>
        <Link to="/intake-queue/compliance" className="text-xs text-primary hover:underline flex items-center gap-0.5">
          View full queue <ChevronRight className="w-3 h-3" />
        </Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
        {itemSkeleton.map(it => (
          <Link key={it.key} to="/intake-queue/compliance">
            <Card className="hover:border-primary/40 transition-colors h-full">
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground truncate" title={it.label}>{it.label}</p>
                <p className="text-2xl font-bold">{countsByItemKey[it.key] || 0}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {/* Unified compliance alerts feed */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Compliance Alerts</h2>
        <Link to="/alerts?category=compliance" className="text-xs text-primary hover:underline flex items-center gap-0.5">
          View all <ChevronRight className="w-3 h-3" />
        </Link>
      </div>
      <div className="mb-8">
        {complianceAlerts.length === 0 ? (
          <Card className="border-emerald-200 bg-emerald-50">
            <CardContent className="p-6 text-center text-sm font-semibold text-emerald-700">
              All clear — no open compliance alerts
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {alertGroups.map(([type, alerts]) => (
              <Card key={type}>
                <CardContent className="p-3">
                  <div className="flex items-center gap-2 mb-2">
                    <p className="text-sm font-bold">{humanizeType(type)}</p>
                    <Badge className="bg-muted text-muted-foreground border-0">{alerts.length}</Badge>
                  </div>
                  <div className="space-y-1.5">
                    {alerts.slice(0, 5).map(a => {
                      const resident = a.resident_id ? residentMap[a.resident_id] : null;
                      const Row = (
                        <div className="flex items-start justify-between gap-2 py-1.5 px-2 rounded bg-muted/40 text-xs">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-foreground">{a.title || humanizeType(a.alert_type)}</span>
                              <Badge className={`text-[10px] border-0 ${SEVERITY_BADGE[a.severity] || "bg-gray-100 text-gray-700"}`}>
                                {a.severity || "info"}
                              </Badge>
                            </div>
                            {a.description && <p className="text-muted-foreground mt-0.5 line-clamp-1">{a.description}</p>}
                            {resident && (
                              <p className="text-muted-foreground mt-0.5">{resident.first_name} {resident.last_name}</p>
                            )}
                          </div>
                          <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
                        </div>
                      );
                      return a.action_url ? (
                        <Link key={a.id} to={a.action_url} className="block hover:bg-muted rounded">{Row}</Link>
                      ) : (
                        <div key={a.id}>{Row}</div>
                      );
                    })}
                    {alerts.length > 5 && (
                      <Link to="/alerts?category=compliance" className="text-xs text-primary hover:underline">
                        + {alerts.length - 5} more
                      </Link>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* My follow-ups widget */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Follow-ups</h2>
      <div className="mb-8">
        <MyFollowUpsWidget />
      </div>

      {/* Quick Links — compliance-relevant only */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Quick Access</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Residents",            to: "/residents",           icon: Users },
          { label: "Documents",            to: "/documents",           icon: FileText },
          { label: "Pending Activations",  to: "/pending-activations", icon: ClipboardList },
          { label: "Roster",               to: "/roster",              icon: ClipboardList },
          { label: "Transfers",            to: "/transfers",           icon: ArrowLeftRight },
          { label: "Communications",       to: "/communications",      icon: MessageSquare },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>
    </div>
  );
}

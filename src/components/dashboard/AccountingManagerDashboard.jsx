import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { useMyOpenFollowUps } from "@/hooks/useFollowUpAssignment";
import {
  DollarSign, Receipt, AlertTriangle, TrendingUp, ChevronRight, FileText, Users, CreditCard,
  Bell, ClipboardList, BadgeDollarSign,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import ReceiptsPendingWidget from "@/components/finance/ReceiptsPendingWidget";
import ReconciliationStatusWidget from "@/components/finance/ReconciliationStatusWidget";
import DeliveryQueuesWidget from "@/components/finance/DeliveryQueuesWidget";
import MasterCareReportReadyCard from "@/components/finance/MasterCareReportReadyCard";
import PniStatementsNeedingSendCard from "@/components/finance/PniStatementsNeedingSendCard";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import { useIntakeQueue } from "@/hooks/useIntakeQueue";
import { useFinanceAlerts } from "@/hooks/useFinanceAlerts";

function ptToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

const SEVERITY_BADGE = {
  critical: "bg-red-100 text-red-700",
  warning: "bg-amber-100 text-amber-700",
  info: "bg-blue-100 text-blue-700",
};

// Clickable metric card (mirrors the Compliance Hub).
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

export default function AccountingManagerDashboard() {
  const { functionalRole } = useAuth();
  const today = ptToday();
  const FIVE_MIN = 5 * 60 * 1000;

  // Shared aggregators (single source of truth with the queue page / finance alerts page).
  const { totalOpenResidents, countsByItemKey, itemSkeleton } = useIntakeQueue("billing");
  const { total: financeWorklistTotal } = useFinanceAlerts();

  const { data: ledger = [] }          = useQuery({ queryKey: ["revenue-ledger"],            queryFn: () => base44.entities.RevenueLedger.list(),   staleTime: FIVE_MIN });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["billing-profiles"],          queryFn: () => base44.entities.BillingProfile.list(),  staleTime: FIVE_MIN });
  const { data: collectionCases = [] } = useQuery({ queryKey: ["collection-cases", "dashboard"], queryFn: () => base44.entities.CollectionCase.list(), staleTime: FIVE_MIN });
  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],          queryFn: () => base44.entities.Resident.list(),        staleTime: FIVE_MIN });
  const { data: systemAlerts = [] }    = useQuery({ queryKey: ["system-alerts-acct"],        queryFn: () => base44.entities.SystemAlert.filter({ resolved_at: null }) });

  // My follow-ups — SAME source MyFollowUpsWidget uses (user- OR role-assigned).
  const { followUps: myFollowUps } = useMyOpenFollowUps({ limit: 200 });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  // Revenue — this month
  const nowPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const monthStart = nowPT.slice(0, 7) + "-01";
  const monthEntries = ledger.filter(e => e.billing_period_start >= monthStart);
  const totalRevenue   = monthEntries.reduce((s, e) => s + (e.amount || 0), 0);
  const paidRevenue    = monthEntries.filter(e => e.status === "paid").reduce((s, e) => s + (e.amount || 0), 0);
  const pendingRevenue = monthEntries.filter(e => e.status === "pending").reduce((s, e) => s + (e.amount || 0), 0);

  const activeProfiles = billingProfiles.filter(p => p.status === "active").length;
  const activeCases    = collectionCases.filter(c => c.status === "active").length;
  const totalBalance   = collectionCases.reduce((s, c) => s + (c.balance_due || 0), 0);

  // Unified billing alerts feed: domain === "billing" + role-visible.
  const billingAlerts = useMemo(() =>
    systemAlerts.filter(a =>
      a.alert_domain === "billing" &&
      (!a.assigned_role || a.assigned_role === functionalRole)
    ),
    [systemAlerts, functionalRole]
  );

  const alertGroups = useMemo(() => {
    const groups = {};
    for (const a of billingAlerts) {
      const k = a.alert_type || "other";
      (groups[k] = groups[k] || []).push(a);
    }
    return Object.entries(groups);
  }, [billingAlerts]);

  // Follow-up counts (same shape as the widget).
  const followUpCount = myFollowUps.length;
  const followUpOverdue = myFollowUps.filter(f => f.due_date && f.due_date < today).length;

  return (
    <div>
      <PageHeader title="Billing Hub" description="Billing workload, alerts, invoices, and collections in one place" />

      <TaskDashboardCards />

      {/* My Follow-ups — top of the dashboard, above all alert sections */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Follow-ups</h2>
      <div className="mb-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MyFollowUpsWidget />
      </div>

      {/* Workload metrics */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Workload</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard
          icon={ClipboardList}
          label="Open billing items"
          value={totalOpenResidents}
          accent={totalOpenResidents > 0 ? "bg-amber-500" : undefined}
          to="/intake-queue/billing"
        />
        <StatCard
          icon={AlertTriangle}
          label="Billing alerts"
          value={billingAlerts.length}
          accent={billingAlerts.length > 0 ? "bg-red-500" : undefined}
          to="/alerts?category=billing"
        />
        <StatCard
          icon={Receipt}
          label="Finance worklist"
          value={financeWorklistTotal}
          accent={financeWorklistTotal > 0 ? "bg-amber-500" : undefined}
          to="/finance-alerts"
        />
        <StatCard
          icon={Bell}
          label="My follow-ups"
          value={followUpCount}
          sub={followUpOverdue > 0 ? `${followUpOverdue} overdue` : undefined}
          accent={followUpOverdue > 0 ? "bg-red-500" : undefined}
        />
      </div>

      {/* Billing queue preview — workload by item type */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Billing Queue</h2>
        <Link to="/intake-queue/billing" className="text-xs text-primary hover:underline flex items-center gap-0.5">
          View full queue <ChevronRight className="w-3 h-3" />
        </Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
        {itemSkeleton.map(it => (
          <Link key={it.key} to="/intake-queue/billing">
            <Card className="hover:border-primary/40 transition-colors h-full">
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground truncate" title={it.label}>{it.label}</p>
                <p className="text-2xl font-bold">{countsByItemKey[it.key] || 0}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {/* Unified billing alerts feed (replaces BillingAlertsSection on this dashboard) */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Billing Alerts</h2>
        <Link to="/alerts?category=billing" className="text-xs text-primary hover:underline flex items-center gap-0.5">
          View all <ChevronRight className="w-3 h-3" />
        </Link>
      </div>
      <div className="mb-8">
        {billingAlerts.length === 0 ? (
          <Card className="border-emerald-200 bg-emerald-50">
            <CardContent className="p-6 text-center text-sm font-semibold text-emerald-700">
              All clear — no open billing alerts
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
                      <Link to="/alerts?category=billing" className="text-xs text-primary hover:underline">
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

      {/* Delivery Queues */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Delivery Queues</h2>
      <div className="mb-8">
        <MasterCareReportReadyCard className="mb-3" />
        <PniStatementsNeedingSendCard className="mb-3" />
        <DeliveryQueuesWidget />
      </div>

      {/* Revenue — This Month — unchanged */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Revenue — This Month</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={DollarSign} label="Total Charges"  value={`$${totalRevenue.toLocaleString()}`} />
        <StatCard icon={TrendingUp} label="Paid"           value={`$${paidRevenue.toLocaleString()}`}  accent="bg-emerald-500" />
        <StatCard icon={Receipt}    label="Pending"        value={`$${pendingRevenue.toLocaleString()}`} accent={pendingRevenue > 0 ? "bg-amber-500" : undefined} />
      </div>

      {/* Billing Overview — unchanged (Collections stat links to /finance-collections) */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Billing Overview</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={Users}         label="Active Billing Profiles" value={activeProfiles} />
        <StatCard icon={AlertTriangle} label="Active Collection Cases" value={activeCases} accent={activeCases > 0 ? "bg-red-500" : undefined} to="/finance-collections" />
        <StatCard icon={DollarSign}    label="Total Balance Due"       value={`$${totalBalance.toLocaleString()}`} />
      </div>

      {/* Key Widgets — unchanged */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Key Widgets</h2>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
        <ReceiptsPendingWidget />
        <ReconciliationStatusWidget />
      </div>

      {/* Accounting Tools — unchanged */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Accounting Tools</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Revenue Ledger",      to: "/finance-revenue",        icon: DollarSign },
          { label: "Collections",         to: "/finance-collections",    icon: AlertTriangle },
          { label: "Reconciliation",      to: "/transaction-reconciliation", icon: Receipt },
          { label: "GL Coding",           to: "/finance-gl",             icon: FileText },
          { label: "Billing Profiles",    to: "/billing-profiles",       icon: Users },
          { label: "Invoice Automation",  to: "/invoice-automation",     icon: CreditCard },
          { label: "Financial Reports",   to: "/finance-reports",        icon: TrendingUp },
          { label: "Export Wizard",       to: "/finance-export",         icon: FileText },
          { label: "Collector Performance", to: "/collector-performance", icon: TrendingUp },
          { label: "Custom Rates",        to: "/custom-rates",           icon: BadgeDollarSign },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>
    </div>
  );
}

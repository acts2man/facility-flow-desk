import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  DollarSign, Receipt, AlertTriangle, TrendingUp, ChevronRight, FileText, Users, CreditCard
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import PageHeader from "@/components/PageHeader";
import ReceiptsPendingWidget from "@/components/finance/ReceiptsPendingWidget";
import ReconciliationStatusWidget from "@/components/finance/ReconciliationStatusWidget";
import DeliveryQueuesWidget from "@/components/finance/DeliveryQueuesWidget";
import BillingAlertsSection from "@/components/system/BillingAlertsSection";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";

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

export default function AccountingManagerDashboard({ user }) {
  const FIVE_MIN = 5 * 60 * 1000;
  const { data: ledger = [] }          = useQuery({ queryKey: ["revenue-ledger"],            queryFn: () => base44.entities.RevenueLedger.list(),   staleTime: FIVE_MIN });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["billing-profiles"],          queryFn: () => base44.entities.BillingProfile.list(),  staleTime: FIVE_MIN });
  const { data: collectionCases = [] } = useQuery({ queryKey: ["collection-cases", "dashboard"], queryFn: () => base44.entities.CollectionCase.list(), staleTime: FIVE_MIN });
  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],          queryFn: () => base44.entities.Resident.list(),        staleTime: FIVE_MIN });

  const nowPT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const monthStart = nowPT.slice(0, 7) + "-01";
  const monthEntries = ledger.filter(e => e.billing_period_start >= monthStart);
  const totalRevenue  = monthEntries.reduce((s, e) => s + (e.amount || 0), 0);
  const paidRevenue   = monthEntries.filter(e => e.status === "paid").reduce((s, e) => s + (e.amount || 0), 0);
  const pendingRevenue = monthEntries.filter(e => e.status === "pending").reduce((s, e) => s + (e.amount || 0), 0);

  const activeProfiles  = billingProfiles.filter(p => p.status === "active").length;
  const activeCases     = collectionCases.filter(c => c.status === "active").length;
  const totalBalance    = collectionCases.reduce((s, c) => s + (c.balance_due || 0), 0);

  return (
    <div>
      <PageHeader title="Accounting Dashboard" description="Billing, invoices, payments, and collections" />

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Follow-ups</h2>
      <div className="mb-8 grid grid-cols-1 lg:grid-cols-2 gap-4">
        <MyFollowUpsWidget />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Delivery Queues</h2>
      <div className="mb-8">
        <DeliveryQueuesWidget />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Revenue — This Month</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={DollarSign} label="Total Charges"  value={`$${totalRevenue.toLocaleString()}`} />
        <StatCard icon={TrendingUp} label="Paid"           value={`$${paidRevenue.toLocaleString()}`}  accent="bg-emerald-500" />
        <StatCard icon={Receipt}    label="Pending"        value={`$${pendingRevenue.toLocaleString()}`} accent={pendingRevenue > 0 ? "bg-amber-500" : undefined} />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Billing Overview</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
        <StatCard icon={Users}         label="Active Billing Profiles" value={activeProfiles} />
        <StatCard icon={AlertTriangle} label="Active Collection Cases" value={activeCases} accent={activeCases > 0 ? "bg-red-500" : undefined} />
        <StatCard icon={DollarSign}    label="Total Balance Due"       value={`$${totalBalance.toLocaleString()}`} />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Key Widgets</h2>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
        <ReceiptsPendingWidget />
        <ReconciliationStatusWidget />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Billing Alerts</h2>
      <div className="mb-8">
        <BillingAlertsSection />
      </div>

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Accounting Tools</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Revenue Ledger",      to: "/finance-revenue",        icon: DollarSign },
          { label: "Collections",         to: "/finance-collections",    icon: AlertTriangle },
          { label: "Reconciliation",      to: "/finance-reconciliation", icon: Receipt },
          { label: "GL Coding",           to: "/finance-gl",             icon: FileText },
          { label: "Billing Profiles",    to: "/billing-profiles",       icon: Users },
          { label: "Invoice Automation",  to: "/invoice-automation",     icon: CreditCard },
          { label: "Financial Reports",   to: "/finance-reports",        icon: TrendingUp },
          { label: "Export Wizard",       to: "/finance-export",         icon: FileText },
          { label: "Collector Performance", to: "/collector-performance", icon: TrendingUp },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>
    </div>
  );
}
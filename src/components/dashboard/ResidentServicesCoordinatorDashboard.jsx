import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Users, ClipboardList, FileText, DollarSign, ChevronRight, AlertTriangle, Building2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import PageHeader from "@/components/PageHeader";
import InsuranceAlertsBanner from "@/components/dashboard/InsuranceAlertsBanner";
import LIC602AlertsBanner from "@/components/dashboard/LIC602AlertsBanner";
import LIC603AlertsBanner from "@/components/dashboard/LIC603AlertsBanner";
import LIC625AlertsBanner from "@/components/dashboard/LIC625AlertsBanner";
import BillingAlertsSection from "@/components/system/BillingAlertsSection";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";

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

export default function ResidentServicesCoordinatorDashboard({ user }) {
  const { data: residents = [] }       = useQuery({ queryKey: ["residents", "all"],            queryFn: () => base44.entities.Resident.list() });
  const { data: assignments = [] }     = useQuery({ queryKey: ["assignments"],          queryFn: () => base44.entities.Assignment.list() });
  const { data: billingProfiles = [] } = useQuery({ queryKey: ["all-billing-profiles"], queryFn: () => base44.entities.BillingProfile.list() });
  const { data: systemAlerts = [] }    = useQuery({ queryKey: ["system-alerts-rsc"],   queryFn: () => base44.entities.SystemAlert.filter({ resolved_at: null }) });

  const activeAssignments = assignments.filter(a => a.status === "active");
  const activeResidentIds = new Set(activeAssignments.map(a => a.resident_id));

  // Pending activations = active residents with no billing profile
  const pendingActivations = activeAssignments.filter(a => {
    return !billingProfiles.some(p => p.resident_id === a.resident_id && p.status === "active");
  }).length;

  const activationAlerts = systemAlerts.filter(a =>
    ["activation_incomplete", "cheema_appointment", "wrappacket_incomplete", "mc_notification_pending"].includes(a.alert_type)
  ).length;

  return (
    <div>
      <PageHeader
        title="Resident Services"
        description="Activation queue, compliance, and billing oversight"
      />

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Overview</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard icon={Users}         label="Active Residents"       value={activeResidentIds.size} />
        <StatCard icon={ClipboardList} label="Pending Activations"    value={pendingActivations}  accent={pendingActivations > 0 ? "bg-amber-500" : undefined} />
        <StatCard icon={AlertTriangle} label="Activation Alerts"      value={activationAlerts}    accent={activationAlerts > 0 ? "bg-red-500" : undefined} />
        <StatCard icon={DollarSign}    label="Active Billing Profiles" value={billingProfiles.filter(p => p.status === "active").length} />
      </div>

      {/* Priority queue link */}
      <div className="mb-8 p-4 rounded-lg border-2 border-primary/30 bg-primary/5 flex items-center justify-between">
        <div>
          <p className="font-semibold text-foreground">Pending Activations Queue</p>
          <p className="text-sm text-muted-foreground">Residents placed but not yet fully activated</p>
        </div>
        <Link to="/pending-activations">
          <button className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:bg-primary/90 transition-colors">
            View Queue →
          </button>
        </Link>
      </div>

      {/* Compliance Alerts */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Compliance Alerts</h2>
      <div className="mb-6">
        <InsuranceAlertsBanner />
        <LIC602AlertsBanner />
        <LIC603AlertsBanner />
        <LIC625AlertsBanner />
      </div>

      {/* Billing Alerts */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Billing Alerts</h2>
      <div className="mb-8">
        <BillingAlertsSection />
      </div>

      {/* Quick Links */}
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Quick Access</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Pending Activations",  to: "/pending-activations",    icon: ClipboardList },
          { label: "Residents",            to: "/residents",              icon: Users },
          { label: "Billing Profiles",     to: "/billing-profiles",       icon: DollarSign },
          { label: "Collections",          to: "/finance-collections",    icon: AlertTriangle },
          { label: "Revenue Ledger",       to: "/finance-revenue",        icon: DollarSign },
          { label: "Care Homes",           to: "/care-home",              icon: Building2 },
          { label: "Invoice Automation",   to: "/invoice-automation",     icon: FileText },
          { label: "Documents",            to: "/documents",              icon: FileText },
          { label: "Finance Dashboard",    to: "/finance-dashboard",      icon: DollarSign },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>
    </div>
  );
}
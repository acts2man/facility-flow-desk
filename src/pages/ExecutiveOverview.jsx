import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { llcShortName, sortLlcsByLabel } from "@/lib/llcLabel";
import { format, startOfMonth } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LIVE_RESIDENT_STATUSES } from "@/lib/residentStatus";
import { invoiceServiceMonth } from "@/lib/financeUtils";
import {
  LayoutDashboard, Users, Building2, DollarSign, RefreshCw,
  UserCog, AlertTriangle, CheckCircle2, TrendingUp
} from "lucide-react";

function MetricCard({ title, value, subtitle, color, icon: Icon, bg }) {
  const colorMap = {
    blue:   { text: "text-blue-600",   bg: "bg-blue-50",   icon: "text-blue-500"   },
    green:  { text: "text-green-600",  bg: "bg-green-50",  icon: "text-green-500"  },
    amber:  { text: "text-amber-600",  bg: "bg-amber-50",  icon: "text-amber-500"  },
    red:    { text: "text-red-600",    bg: "bg-red-50",    icon: "text-red-500"    },
    purple: { text: "text-purple-600", bg: "bg-purple-50", icon: "text-purple-500" },
    gray:   { text: "text-gray-600",   bg: "bg-gray-100",  icon: "text-gray-500"   },
    orange: { text: "text-orange-600", bg: "bg-orange-50", icon: "text-orange-500" },
  };
  const c = colorMap[color] || colorMap.gray;
  return (
    <Card className="border-0 shadow-sm hover:shadow-md transition-shadow">
      <CardContent className="p-5">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{title}</p>
            <p className={`text-3xl font-bold mt-1 ${c.text}`}>{value}</p>
            <p className="text-xs text-gray-400 mt-1">{subtitle}</p>
          </div>
          <div className={`p-2 rounded-lg ${c.bg}`}>
            <Icon className={`w-5 h-5 ${c.icon}`} />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

const fmt = (n) => {
  if (!n) return "$0";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
};

export default function ExecutiveOverview() {
  const [selectedLLC, setSelectedLLC] = useState("all");
  const [refreshKey, setRefreshKey] = useState(0);

  const monthStart = format(startOfMonth(new Date()), "yyyy-MM-dd");

  const { data: residents = [], isLoading: loadingR } = useQuery({ queryKey: ["residents", "exec", refreshKey], queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [], isLoading: loadingF } = useQuery({ queryKey: ["exec-facilities", refreshKey], queryFn: () => base44.entities.Facility.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["exec-llcs"], queryFn: () => base44.entities.LLC.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["exec-staff", refreshKey], queryFn: () => base44.entities.Staff.filter({ status: "active" }) });
  const { data: invoices = [] } = useQuery({ queryKey: ["accounting-invoices", "exec", refreshKey], queryFn: () => listAll("AccountingInvoice", "-date") });
  const { data: incidents = [] } = useQuery({ queryKey: ["exec-incidents", refreshKey], queryFn: () => base44.entities.IncidentReport.list() });

  const isLoading = loadingR || loadingF;

  const scopedResidents = useMemo(() =>
    selectedLLC === "all" ? residents : residents.filter(r => r.llc_id === selectedLLC),
  [residents, selectedLLC]);

  const scopedFacilities = useMemo(() =>
    selectedLLC === "all" ? facilities : facilities.filter(f => f.llc_id === selectedLLC),
  [facilities, selectedLLC]);

  // Census KPI — 'placed' counts as live, same as 'active' (LIVE_RESIDENT_STATUSES).
  const activeResidents = scopedResidents.filter(r => LIVE_RESIDENT_STATUSES.includes(r.status));
  const hospitalized = scopedResidents.filter(r => ["hospitalized", "er"].includes(r.status)).length;
  const openIncidents = incidents.filter(i => ["Open", "In Progress", "Escalated"].includes(i.status)).length;

  // Billed revenue for the current month — same basis as /profitability:
  // invoice.total for non-void, non-credit-memo invoices whose SERVICE PERIOD
  // falls in this month. Bucketing by service period (COALESCE(period_start,date))
  // — not by the issue `date` — keeps revenue in the month it was earned; an
  // invoice billed ahead or in arrears no longer lands in the wrong month.
  // Previously read FinancialLedger, a table that does NOT exist, so this tile
  // (and Avg Rev/Resident below) rendered a permanent $0 next to a real AR
  // figure. Now scoped to the selected LLC like the rest of the dashboard.
  const monthPrefix = monthStart.slice(0, 7); // "yyyy-MM"
  const scopedInvoices = useMemo(() =>
    selectedLLC === "all" ? invoices : invoices.filter(i => i.llc_id === selectedLLC),
  [invoices, selectedLLC]);

  const monthRevenue = scopedInvoices
    .filter(i => invoiceServiceMonth(i) === monthPrefix && i.status !== "void" && i.invoice_type !== "credit_memo")
    .reduce((s, i) => s + (i.total || 0), 0);

  const arBalance = scopedInvoices
    .filter(i => ["open", "overdue"].includes(i.status))
    .reduce((s, i) => s + (i.balance || 0), 0);

  const avgRevPerResident = activeResidents.length ? monthRevenue / activeResidents.length : 0;

  const Skeleton = () => <div className="h-8 w-16 bg-gray-100 rounded animate-pulse mt-2" />;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-gray-800 flex items-center justify-center">
            <LayoutDashboard className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">System Operations Dashboard</h1>
            <p className="text-sm text-gray-500">Operational control center · All modules</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Select value={selectedLLC} onValueChange={setSelectedLLC}>
            <SelectTrigger className="w-44"><SelectValue placeholder="All LLCs" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All LLCs</SelectItem>
              {/* Value = canonical custom llc_id (CLAUDE.md §3 rule 3); falls back to entity id only when custom code missing. */}
              {sortLlcsByLabel(llcs).map(l => <SelectItem key={l.id} value={l.llc_id || l.id}>{llcShortName(l)}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" onClick={() => setRefreshKey(k => k + 1)}>
            <RefreshCw className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Placement Operations */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wider mb-3 flex items-center gap-2">
          <Users className="w-4 h-4" /> Placement Operations
        </h2>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
          <MetricCard title="Total Active" value={isLoading ? <Skeleton /> : activeResidents.length} subtitle="Placed & accepted" color="blue" icon={Users} />
          <MetricCard title="Hospitalized" value={isLoading ? <Skeleton /> : hospitalized} subtitle="Currently out" color="orange" icon={TrendingUp} />
          <MetricCard title="Total Facilities" value={isLoading ? <Skeleton /> : scopedFacilities.length} subtitle="Active facilities" color="green" icon={Building2} />
          <MetricCard title="Open Incidents" value={isLoading ? <Skeleton /> : openIncidents} subtitle="Requiring attention" color="red" icon={AlertTriangle} />
          <MetricCard title="Staff (Active)" value={isLoading ? <Skeleton /> : staff.length} subtitle="On roster" color="purple" icon={UserCog} />
        </div>
      </section>

      <div className="border-t border-gray-200" />

      {/* Resident Operations */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wider mb-3 flex items-center gap-2">
          <Users className="w-4 h-4" /> Resident Operations
        </h2>
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard title="Total Active Residents" value={isLoading ? <Skeleton /> : activeResidents.length} subtitle="Placed & accepted" color="blue" icon={Users} />
          <MetricCard title="Hospitalized" value={isLoading ? <Skeleton /> : hospitalized} subtitle="Currently out" color="orange" icon={AlertTriangle} />
          <MetricCard title="New This Month" value={isLoading ? <Skeleton /> : scopedResidents.filter(r => r.created_date >= monthStart).length} subtitle="Added this month" color="green" icon={CheckCircle2} />
          <MetricCard title="Open Incidents" value={isLoading ? <Skeleton /> : openIncidents} subtitle="Requiring attention" color="red" icon={AlertTriangle} />
        </div>
      </section>

      <div className="border-t border-gray-200" />

      {/* Facility Operations */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wider mb-3 flex items-center gap-2">
          <Building2 className="w-4 h-4" /> Facility Operations
        </h2>
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50">
                  {["Facility", "Capacity", "Occupied", "Available", "Status"].map(h => (
                    <th key={h} className="text-left py-3 px-4 text-xs font-semibold text-gray-500 uppercase">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {scopedFacilities.map((f, i) => {
                  const occupied = activeResidents.filter(r => r.assigned_facility_id === f.id || r.llc_id === f.id).length;
                  const capacity = f.capacity || 6;
                  const available = Math.max(0, capacity - occupied);
                  const rate = capacity ? occupied / capacity : 0;
                  return (
                    <tr key={f.id} className={i % 2 === 0 ? "" : "bg-gray-50/30"}>
                      <td className="py-3 px-4 font-medium text-gray-900">{f.name}</td>
                      <td className="py-3 px-4">{capacity}</td>
                      <td className="py-3 px-4">{occupied}</td>
                      <td className="py-3 px-4">{available}</td>
                      <td className="py-3 px-4">
                        <Badge className={`border-0 ${rate >= 0.95 ? "bg-red-100 text-red-700" : rate < 0.80 ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"}`}>
                          {rate >= 0.95 ? "At Capacity" : rate < 0.80 ? "Under 80%" : "Healthy"}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
                {scopedFacilities.length === 0 && (
                  <tr><td colSpan={5} className="py-8 text-center text-gray-400">No facilities found</td></tr>
                )}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </section>

      <div className="border-t border-gray-200" />

      {/* Financial Snapshot */}
      <section>
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wider mb-3 flex items-center gap-2">
          <DollarSign className="w-4 h-4" /> Financial Snapshot
        </h2>
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard title="Month Revenue" value={isLoading ? <Skeleton /> : fmt(monthRevenue)} subtitle="Current month" color="green" icon={DollarSign} />
          <MetricCard title="AR Balance" value={isLoading ? <Skeleton /> : fmt(arBalance)} subtitle="Outstanding receivables" color="amber" icon={TrendingUp} />
          <MetricCard title="Avg Rev / Resident" value={isLoading ? <Skeleton /> : fmt(avgRevPerResident)} subtitle="This month" color="blue" icon={DollarSign} />
          <MetricCard title="Active Staff" value={isLoading ? <Skeleton /> : staff.length} subtitle="On roster" color="purple" icon={UserCog} />
        </div>
      </section>
    </div>
  );
}
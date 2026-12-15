import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, startOfMonth, endOfMonth, subMonths, startOfYear, isWithinInterval, differenceInDays, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { Users, CheckCircle2, Target, Activity, Download } from "lucide-react";

const COLORS = ["#3b82f6","#10b981","#f59e0b","#ef4444","#8b5cf6","#ec4899"];

function getDateRange(timeRange) {
  const now = new Date();
  const lastMonth = subMonths(now, 1);
  switch (timeRange) {
    case "this_month": return { start: startOfMonth(now), end: endOfMonth(now) };
    case "last_month": return { start: startOfMonth(lastMonth), end: endOfMonth(lastMonth) };
    case "last_3_months": return { start: subMonths(now, 3), end: now };
    case "last_6_months": return { start: subMonths(now, 6), end: now };
    case "this_year": return { start: new Date(now.getFullYear(), 0, 1), end: now };
    default: return { start: startOfMonth(now), end: endOfMonth(now) };
  }
}

export default function AgentMetrics() {
  const [timeRange, setTimeRange] = useState("this_month");
  const [selectedAgent, setSelectedAgent] = useState("all");

  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["staff-agents"], queryFn: () => base44.entities.Staff.filter({ status: "active" }) });

  const range = getDateRange(timeRange);

  const inRange = (d) => {
    try { return isWithinInterval(parseISO(d), range); } catch { return false; }
  };

  const rangeResidents = useMemo(() =>
    residents.filter(r => r.created_date && inRange(r.created_date)), [residents, timeRange]);

  const filteredResidents = useMemo(() =>
    selectedAgent === "all" ? rangeResidents : rangeResidents.filter(r => r.assigned_agent === selectedAgent),
  [rangeResidents, selectedAgent]);

  const totalLeads = filteredResidents.length;
  const totalPlacements = filteredResidents.filter(r => r.status === "placed").length;
  const overallConversion = totalLeads ? ((totalPlacements / totalLeads) * 100).toFixed(1) : "0.0";

  const agents = useMemo(() => {
    const agentSet = new Set(residents.map(r => r.assigned_agent).filter(Boolean));
    return Array.from(agentSet);
  }, [residents]);

  const agentMetrics = useMemo(() => agents.map(agent => {
    const agentLeads = rangeResidents.filter(r => r.assigned_agent === agent);
    const placements = agentLeads.filter(r => r.status === "placed").length;
    return {
      name: agent,
      totalLeads: agentLeads.length,
      placements,
      conversionRate: agentLeads.length ? ((placements / agentLeads.length) * 100).toFixed(1) : "0.0",
    };
  }).sort((a, b) => b.placements - a.placements), [rangeResidents, agents]);

  const statusDistribution = useMemo(() => {
    const counts = {};
    filteredResidents.forEach(r => { counts[r.status || "unknown"] = (counts[r.status || "unknown"] || 0) + 1; });
    return Object.entries(counts).map(([name, value]) => ({ name, value }));
  }, [filteredResidents]);

  const handleExportCSV = () => {
    const rows = [
      ["Agent Name", "Total Leads", "Placements", "Conversion Rate (%)"],
      ...agentMetrics.map(a => [a.name, a.totalLeads, a.placements, a.conversionRate]),
    ];
    const csv = rows.map(r => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `agent-metrics-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Agent Performance Metrics</h1>
          <p className="text-sm text-gray-500 mt-1">Track productivity and conversion rates</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Select value={timeRange} onValueChange={setTimeRange}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="this_month">This Month</SelectItem>
              <SelectItem value="last_month">Last Month</SelectItem>
              <SelectItem value="last_3_months">Last 3 Months</SelectItem>
              <SelectItem value="last_6_months">Last 6 Months</SelectItem>
              <SelectItem value="this_year">This Year</SelectItem>
            </SelectContent>
          </Select>
          <Select value={selectedAgent} onValueChange={setSelectedAgent}>
            <SelectTrigger className="w-48"><SelectValue placeholder="All Agents" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Agents</SelectItem>
              {agents.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" onClick={handleExportCSV} className="gap-2">
            <Download className="w-4 h-4" /> CSV
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Leads", value: totalLeads, icon: Users, color: "text-blue-600", bg: "bg-blue-50" },
          { label: "Total Placements", value: totalPlacements, icon: CheckCircle2, color: "text-green-600", bg: "bg-green-50" },
          { label: "Conversion Rate", value: `${overallConversion}%`, icon: Target, color: "text-purple-600", bg: "bg-purple-50" },
          { label: "Active Agents", value: agents.length, icon: Activity, color: "text-orange-600", bg: "bg-orange-50" },
        ].map(card => (
          <Card key={card.label}>
            <CardContent className="p-5">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{card.label}</p>
                  <p className={`text-3xl font-bold mt-1 ${card.color}`}>{card.value}</p>
                </div>
                <div className={`p-2 rounded-lg ${card.bg}`}>
                  <card.icon className={`w-5 h-5 ${card.color}`} />
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="max-md:overflow-hidden">
          <CardHeader><CardTitle className="text-base">Placements by Agent</CardTitle></CardHeader>
          <CardContent>
            {agentMetrics.length === 0 ? (
              <p className="text-sm text-gray-400 py-8 text-center">No data for selected period</p>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart data={agentMetrics.slice(0, 10)} margin={{ bottom: 60 }}>
                  <XAxis dataKey="name" angle={-45} textAnchor="end" tick={{ fontSize: 11 }} interval={0} />
                  <YAxis />
                  <Tooltip />
                  <Bar dataKey="placements" fill="#3b82f6" />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card className="max-md:overflow-hidden">
          <CardHeader><CardTitle className="text-base">Resident Status Distribution</CardTitle></CardHeader>
          <CardContent>
            {statusDistribution.length === 0 ? (
              <p className="text-sm text-gray-400 py-8 text-center">No data</p>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie data={statusDistribution} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={100}
                    label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(0)}%`} labelLine={false} fontSize={11}>
                    {statusDistribution.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Detailed Agent Metrics</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200">
                {["Agent", "Total Leads", "Placements", "Conversion"].map(h => (
                  <th key={h} className="text-left py-2 px-3 text-xs font-semibold text-gray-500 uppercase">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {agentMetrics.map(a => (
                <tr key={a.name} className="border-b border-gray-50 hover:bg-gray-50">
                  <td className="py-2.5 px-3 font-medium text-gray-900">{a.name}</td>
                  <td className="py-2.5 px-3">{a.totalLeads}</td>
                  <td className="py-2.5 px-3">
                    <Badge className="bg-green-100 text-green-800 border-0">{a.placements}</Badge>
                  </td>
                  <td className="py-2.5 px-3">
                    <Badge className={`border-0 ${
                      parseFloat(a.conversionRate) >= 50 ? "bg-emerald-100 text-emerald-800" :
                      parseFloat(a.conversionRate) >= 30 ? "bg-amber-100 text-amber-800" :
                      "bg-red-100 text-red-800"
                    }`}>{a.conversionRate}%</Badge>
                  </td>
                </tr>
              ))}
              {agentMetrics.length === 0 && (
                <tr><td colSpan={4} className="py-8 text-center text-gray-400 text-sm">No agent data for selected period</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
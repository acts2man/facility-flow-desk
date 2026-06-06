import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, startOfMonth, endOfMonth, startOfYear, parseISO, isWithinInterval, eachWeekOfInterval, endOfWeek } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { Trophy, DollarSign, Target, CheckCircle, Clock, Download } from "lucide-react";

const OUTCOME_COLORS = {
  paid: "#10b981", partial_payment: "#3b82f6", promise_to_pay: "#f59e0b",
  no_contact: "#6b7280", dispute: "#ef4444", refused: "#991b1b", other: "#9ca3af"
};

const formatCurrency = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(n || 0);

function getDateRange(period) {
  const today = new Date();
  if (period === "ytd") return { start: format(startOfYear(today), "yyyy-MM-dd"), end: format(today, "yyyy-MM-dd") };
  return { start: format(startOfMonth(today), "yyyy-MM-dd"), end: format(endOfMonth(today), "yyyy-MM-dd") };
}

export default function CollectorPerformance() {
  const [selectedPeriod, setSelectedPeriod] = useState("mtd");
  const [selectedLLC, setSelectedLLC] = useState("all");
  const [selectedCollector, setSelectedCollector] = useState("all");

  const dateRange = getDateRange(selectedPeriod);

  const { data: cases = [] } = useQuery({ queryKey: ["collector-cases", dateRange], queryFn: () => base44.entities.CollectionCase.list("-created_date", 2000) });
  const { data: efforts = [] } = useQuery({ queryKey: ["collector-efforts", dateRange], queryFn: () => base44.entities.CollectionEffort.list("-contact_date", 5000) });
  const { data: staff = [] } = useQuery({ queryKey: ["collector-staff"], queryFn: () => base44.entities.Staff.filter({ status: "active" }) });
  const { data: llcs = [] } = useQuery({ queryKey: ["collector-llcs"], queryFn: () => base44.entities.LLC.list() });

  const inRange = (d) => {
    try { return d >= dateRange.start && d <= dateRange.end; } catch { return false; }
  };

  const filteredCases = useMemo(() => cases.filter(c => {
    const inDateRange = !c.created_date || inRange(c.created_date.substring(0, 10));
    const inLLC = selectedLLC === "all" || c.llc_id === selectedLLC;
    return inDateRange && inLLC;
  }), [cases, selectedLLC, dateRange]);

  const filteredEfforts = useMemo(() => efforts.filter(e =>
    (!e.contact_date || inRange(e.contact_date.substring(0, 10)))
  ), [efforts, dateRange]);

  const collectorMetrics = useMemo(() => {
    const metrics = {};
    staff.forEach(s => {
      metrics[s.user_email || s.id] = {
        id: s.user_email || s.id,
        name: s.full_name || s.user_email || "Unknown",
        email: s.user_email || "",
        total_cases_assigned: 0, active_cases: 0, closed_cases: 0,
        total_recovered: 0, current_outstanding: 0,
        promises_made: 0, promises_kept: 0, efforts_count: 0,
      };
    });

    filteredCases.forEach(c => {
      const key = c.collector_id;
      if (!key) return;
      if (!metrics[key]) metrics[key] = { id: key, name: key, email: "", total_cases_assigned: 0, active_cases: 0, closed_cases: 0, total_recovered: 0, current_outstanding: 0, promises_made: 0, promises_kept: 0, efforts_count: 0 };
      const m = metrics[key];
      m.total_cases_assigned++;
      if (c.status === "closed") m.closed_cases++;
      if (["active", "payment_plan"].includes(c.status)) { m.active_cases++; m.current_outstanding += c.balance_due || 0; }
    });

    filteredEfforts.forEach(e => {
      const key = e.collector_id;
      if (!key || !metrics[key]) return;
      const m = metrics[key];
      m.efforts_count++;
      m.total_recovered += e.amount_collected || 0;
      if (e.outcome === "promise_to_pay") m.promises_made++;
      if (["paid", "partial_payment"].includes(e.outcome)) m.promises_kept++;
    });

    return Object.values(metrics)
      .filter(m => m.total_cases_assigned > 0 || m.efforts_count > 0)
      .sort((a, b) => b.total_recovered - a.total_recovered);
  }, [filteredCases, filteredEfforts, staff]);

  const filteredCollectors = useMemo(() =>
    selectedCollector === "all" ? collectorMetrics : collectorMetrics.filter(c => c.id === selectedCollector),
  [collectorMetrics, selectedCollector]);

  const totalRecovered = filteredCollectors.reduce((s, c) => s + c.total_recovered, 0);
  const activeCases = filteredCollectors.reduce((s, c) => s + c.active_cases, 0);
  const closedCases = filteredCollectors.reduce((s, c) => s + c.closed_cases, 0);
  const outstanding = filteredCollectors.reduce((s, c) => s + c.current_outstanding, 0);

  // Weekly trend
  const weeklyTrend = useMemo(() => {
    try {
      const start = parseISO(dateRange.start);
      const end = parseISO(dateRange.end);
      const weeks = eachWeekOfInterval({ start, end });
      return weeks.map(weekStart => {
        const weekEnd = endOfWeek(weekStart);
        const weekEfforts = filteredEfforts.filter(e => {
          const d = e.contact_date ? parseISO(e.contact_date) : null;
          return d && isWithinInterval(d, { start: weekStart, end: weekEnd });
        });
        return { week: format(weekStart, "MMM d"), recovered: weekEfforts.reduce((s, e) => s + (e.amount_collected || 0), 0) };
      });
    } catch { return []; }
  }, [filteredEfforts, dateRange]);

  // Outcome distribution
  const outcomeDistribution = useMemo(() => {
    const counts = {};
    filteredEfforts.forEach(e => { if (e.outcome) counts[e.outcome] = (counts[e.outcome] || 0) + 1; });
    return Object.entries(counts).map(([name, value]) => ({ name, value }));
  }, [filteredEfforts]);

  const rankEmoji = (i) => ["🥇","🥈","🥉"][i] || `${i + 1}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Trophy className="w-8 h-8 text-blue-600" /> Collector Performance Dashboard
        </h1>
        <Button variant="outline" className="gap-2">
          <Download className="w-4 h-4" /> Export PDF Report
        </Button>
      </div>
      <p className="text-sm text-gray-500 -mt-4">Monitor collector efficiency and recovery performance</p>

      {/* Filters */}
      <Card>
        <CardContent className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
          <div className="space-y-1">
            <p className="text-xs text-gray-500 font-medium">Period</p>
            <Select value={selectedPeriod} onValueChange={setSelectedPeriod}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mtd">Month to Date</SelectItem>
                <SelectItem value="ytd">Year to Date</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-gray-500 font-medium">LLC</p>
            <Select value={selectedLLC} onValueChange={setSelectedLLC}>
              <SelectTrigger><SelectValue placeholder="All LLCs" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All LLCs</SelectItem>
                {llcs.map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-gray-500 font-medium">Collector</p>
            <Select value={selectedCollector} onValueChange={setSelectedCollector}>
              <SelectTrigger><SelectValue placeholder="All Collectors" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Collectors</SelectItem>
                {collectorMetrics.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-gray-500 font-medium">Date Range</p>
            <div className="h-9 flex items-center px-3 border rounded-md bg-gray-50 text-sm text-gray-500">
              {format(parseISO(dateRange.start), "MMM d")} – {format(parseISO(dateRange.end), "MMM d, yyyy")}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Recovered", value: formatCurrency(totalRecovered), icon: DollarSign, color: "text-green-600", bg: "bg-green-50" },
          { label: "Active Cases", value: activeCases, icon: Target, color: "text-blue-600", bg: "bg-blue-50" },
          { label: "Closed Cases", value: closedCases, icon: CheckCircle, color: "text-gray-600", bg: "bg-gray-100" },
          { label: "Outstanding Balance", value: formatCurrency(outstanding), icon: Clock, color: "text-orange-600", bg: "bg-orange-50" },
        ].map(c => (
          <Card key={c.label}>
            <CardContent className="p-5">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{c.label}</p>
                  <p className={`text-2xl font-bold mt-1 ${c.color}`}>{c.value}</p>
                </div>
                <div className={`p-2 rounded-lg ${c.bg}`}>
                  <c.icon className={`w-5 h-5 ${c.color}`} />
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-base">Weekly Recovery Trend</CardTitle></CardHeader>
          <CardContent>
            {weeklyTrend.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-8">No data for selected period</p>
            ) : (
              <ResponsiveContainer width="100%" height={250}>
                <LineChart data={weeklyTrend}>
                  <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                  <YAxis tickFormatter={v => `$${v >= 1000 ? `${(v/1000).toFixed(0)}k` : v}`} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={v => formatCurrency(v)} />
                  <Line type="monotone" dataKey="recovered" stroke="#10b981" strokeWidth={2} name="Amount Recovered" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Contact Outcome Distribution</CardTitle></CardHeader>
          <CardContent>
            {outcomeDistribution.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-8">No effort data</p>
            ) : (
              <ResponsiveContainer width="100%" height={250}>
                <PieChart>
                  <Pie data={outcomeDistribution} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={90}
                    label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false} fontSize={10}>
                    {outcomeDistribution.map((item) => (
                      <Cell key={item.name} fill={OUTCOME_COLORS[item.name] || "#9ca3af"} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Leaderboard Table */}
      <Card>
        <CardHeader><CardTitle className="text-base">Collector Leaderboard</CardTitle></CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50">
                {["Rank","Collector","Total Recovered","Cases","Active","Closed","Promise Kept %","Outstanding"].map(h => (
                  <th key={h} className="text-left py-3 px-3 text-xs font-semibold text-gray-500 uppercase whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredCollectors.map((c, i) => {
                const promiseRate = c.promises_made > 0 ? ((c.promises_kept / c.promises_made) * 100).toFixed(1) : "0.0";
                const isTop3 = i < 3;
                return (
                  <tr key={c.id} className={`border-b border-gray-50 ${isTop3 ? "bg-green-50 hover:bg-green-100" : "hover:bg-gray-50"}`}>
                    <td className="py-3 px-3 text-lg">{rankEmoji(i)}</td>
                    <td className="py-3 px-3">
                      <p className="font-medium text-gray-900">{c.name}</p>
                      {c.email && <p className="text-xs text-gray-400">{c.email}</p>}
                    </td>
                    <td className="py-3 px-3 font-bold text-green-600">{formatCurrency(c.total_recovered)}</td>
                    <td className="py-3 px-3">{c.total_cases_assigned}</td>
                    <td className="py-3 px-3"><Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 text-xs">{c.active_cases}</Badge></td>
                    <td className="py-3 px-3"><Badge variant="outline" className="bg-green-50 text-green-700 border-green-200 text-xs">{c.closed_cases}</Badge></td>
                    <td className="py-3 px-3">
                      <Badge className={`border-0 text-xs ${parseFloat(promiseRate) >= 75 ? "bg-green-100 text-green-800" : parseFloat(promiseRate) >= 50 ? "bg-yellow-100 text-yellow-800" : "bg-red-100 text-red-800"}`}>
                        {promiseRate}%
                      </Badge>
                    </td>
                    <td className="py-3 px-3 font-mono text-orange-600 text-xs">{formatCurrency(c.current_outstanding)}</td>
                  </tr>
                );
              })}
              {filteredCollectors.length === 0 && (
                <tr><td colSpan={8} className="py-10 text-center text-gray-400">No collector data for selected period</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
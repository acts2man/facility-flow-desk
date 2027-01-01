import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, isPast, parseISO, differenceInDays } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Shield, FileText, CheckCircle2, AlertTriangle, Clock, RefreshCw, Download } from "lucide-react";
import { isLiveResidentStatus } from "@/lib/residentStatus";
import { pickableFacilities } from "@/lib/facilityPicker";

import { usePersonLabel } from "@/hooks/usePersonLabel";
const today = format(new Date(), "yyyy-MM-dd");

export default function ComplianceReports() {
  const who = usePersonLabel();
  const [activeTab, setActiveTab] = useState("tasks");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const { data: tasks = [] } = useQuery({ queryKey: ["compliance-tasks", refreshKey], queryFn: () => base44.entities.ComplianceTask.list() });
  const { data: incidents = [] } = useQuery({ queryKey: ["compliance-incidents", refreshKey], queryFn: () => base44.entities.IncidentReport.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["compliance-facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: lic602Records = [] } = useQuery({ queryKey: ["lic602-records", refreshKey], queryFn: () => base44.entities.LIC602Record.list() });
  const { data: lic603Records = [] } = useQuery({ queryKey: ["lic603-records", refreshKey], queryFn: () => base44.entities.LIC603Record.list() });
  const { data: lic625Records = [] } = useQuery({ queryKey: ["lic625-records", refreshKey], queryFn: () => base44.entities.LIC625Record.list() });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  const filteredTasks = useMemo(() => tasks.filter(t => {
    if (facilityFilter !== "all" && t.care_home_id !== facilityFilter && t.facility_id !== facilityFilter) return false;
    if (statusFilter !== "all" && (t.status || "").toLowerCase() !== statusFilter.toLowerCase()) return false;
    if (dateFrom && t.due_date && t.due_date < dateFrom) return false;
    if (dateTo && t.due_date && t.due_date > dateTo) return false;
    return true;
  }), [tasks, facilityFilter, statusFilter, dateFrom, dateTo]);

  const filteredIncidents = useMemo(() => incidents.filter(i => {
    if (facilityFilter !== "all" && i.care_home_id !== facilityFilter && i.facility_id !== facilityFilter) return false;
    if (dateFrom && i.reported_at && i.reported_at < dateFrom) return false;
    if (dateTo && i.reported_at && i.reported_at > dateTo) return false;
    return true;
  }), [incidents, facilityFilter, dateFrom, dateTo]);

  const completedTasks = filteredTasks.filter(t => t.status === "completed" || t.completed_flag).length;
  const overdueTasks = filteredTasks.filter(t => t.due_date < today && t.status !== "completed" && !t.completed_flag).length;
  const openIncidents = filteredIncidents.filter(i => ["Open", "In Progress", "Escalated"].includes(i.status)).length;

  // In-house census the compliance report is scoped to — 'active' and 'placed'.
  const placedResidents = residents.filter(r => isLiveResidentStatus(r.status));

  const exportCSV = (data, filename, headers) => {
    const rows = [headers, ...data];
    const csv = rows.map(r => r.map(v => `"${String(v || "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  };

  const tabs = [
    { id: "tasks", label: `Compliance Tasks (${filteredTasks.length})` },
    { id: "incidents", label: `Incidents (${filteredIncidents.length})` },
    { id: "lic602", label: "LIC602 Status" },
    { id: "lic603", label: "LIC603 Status" },
    { id: "lic625", label: "LIC625 Status" },
  ];

  const latestRecordByResident = (records) => {
    const m = {};
    for (const rec of records) {
      if (!m[rec.resident_id] || (rec.expiration_date || "") > (m[rec.resident_id].expiration_date || "")) {
        m[rec.resident_id] = rec;
      }
    }
    return m;
  };
  const lic602ByResident = useMemo(() => latestRecordByResident(lic602Records), [lic602Records]);
  const lic603ByResident = useMemo(() => latestRecordByResident(lic603Records), [lic603Records]);
  const lic625ByResident = useMemo(() => latestRecordByResident(lic625Records), [lic625Records]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-gray-800 flex items-center justify-center">
            <Shield className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Compliance Reports</h1>
            <p className="text-sm text-gray-500">Track tasks, incidents, and regulatory status</p>
          </div>
        </div>
        <Button variant="outline" size="icon" onClick={() => setRefreshKey(k => k + 1)}>
          <RefreshCw className="w-4 h-4" />
        </Button>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <Select value={facilityFilter} onValueChange={setFacilityFilter}>
            <SelectTrigger><SelectValue placeholder="All Facilities" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Facilities</SelectItem>
              {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger><SelectValue placeholder="All Statuses" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
              <SelectItem value="late">Late</SelectItem>
            </SelectContent>
          </Select>
          <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} placeholder="From" />
          <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} placeholder="To" />
        </CardContent>
      </Card>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Total Tasks", value: filteredTasks.length, icon: FileText, color: "text-blue-600", bg: "bg-blue-50" },
          { label: "Completed", value: completedTasks, icon: CheckCircle2, color: "text-green-600", bg: "bg-green-50" },
          { label: "Overdue", value: overdueTasks, icon: AlertTriangle, color: "text-red-600", bg: "bg-red-50" },
          { label: "Open Incidents", value: openIncidents, icon: Clock, color: "text-orange-600", bg: "bg-orange-50" },
        ].map(c => (
          <Card key={c.label}>
            <CardContent className="p-4 flex items-center gap-3">
              <div className={`p-2 rounded-lg ${c.bg}`}>
                <c.icon className={`w-5 h-5 ${c.color}`} />
              </div>
              <div>
                <p className={`text-2xl font-bold ${c.color}`}>{c.value}</p>
                <p className="text-xs text-gray-500">{c.label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-gray-200">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${activeTab === t.id ? "border-primary text-primary" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab: Tasks */}
      {activeTab === "tasks" && (
        <Card>
          <CardContent className="p-0">
            <div className="flex justify-end p-3 border-b border-gray-100">
              <Button variant="outline" size="sm" className="gap-1" onClick={() =>
                exportCSV(filteredTasks.map(t => [t.task_type || t.title, facilityMap[t.care_home_id]?.name || "—", t.due_date, t.status, t.completed_by || "—"]),
                  "compliance-tasks.csv", ["Task","Facility","Due Date","Status","Assigned To"])}>
                <Download className="w-3.5 h-3.5" /> Export CSV
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-gray-200 bg-gray-50">
                  {["Task","Facility","Due Date","Status","Assigned To"].map(h => (
                    <th key={h} className="text-left py-2 px-3 text-xs font-semibold text-gray-500 uppercase">{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {filteredTasks.map(t => {
                    const isOverdue = t.due_date && t.due_date < today && t.status !== "completed" && !t.completed_flag;
                    return (
                      <tr key={t.id} className="border-b border-gray-50 hover:bg-gray-50">
                        <td className="py-2.5 px-3 font-medium">{t.task_type || t.title || "—"}</td>
                        <td className="py-2.5 px-3 text-gray-500">{facilityMap[t.care_home_id]?.name || "—"}</td>
                        <td className={`py-2.5 px-3 font-mono text-xs ${isOverdue ? "text-red-600 font-bold" : ""}`}>{t.due_date || "—"}</td>
                        <td className="py-2.5 px-3">
                          <Badge className={`border-0 text-xs ${t.completed_flag || t.status === "completed" ? "bg-green-100 text-green-800" : isOverdue ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>
                            {t.completed_flag || t.status === "completed" ? "Completed" : isOverdue ? "Overdue" : t.status || "Pending"}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 text-gray-500 text-xs">{who(t.completed_by) || "—"}</td>
                      </tr>
                    );
                  })}
                  {filteredTasks.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-gray-400">No tasks found</td></tr>}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tab: Incidents */}
      {activeTab === "incidents" && (
        <Card>
          <CardContent className="p-0">
            <div className="flex justify-end p-3 border-b border-gray-100">
              <Button variant="outline" size="sm" className="gap-1" onClick={() =>
                exportCSV(filteredIncidents.map(i => {
                  const r = residentMap[i.client_profile_id] || {};
                  return [i.reported_at ? format(new Date(i.reported_at), "MMM d, yyyy") : "—",
                    `${r.first_name || ""} ${r.last_name || ""}`.trim() || "—",
                    facilityMap[i.care_home_id]?.name || "—", i.incident_type, i.status];
                }), "incidents.csv", ["Date","Resident","Facility","Type","Status"])}>
                <Download className="w-3.5 h-3.5" /> Export CSV
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-gray-200 bg-gray-50">
                  {["Date","Resident","Facility","Type","Status"].map(h => (
                    <th key={h} className="text-left py-2 px-3 text-xs font-semibold text-gray-500 uppercase">{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {filteredIncidents.map(i => {
                    const r = residentMap[i.client_profile_id] || {};
                    const name = `${r.first_name || ""} ${r.last_name || ""}`.trim() || "—";
                    return (
                      <tr key={i.id} className="border-b border-gray-50 hover:bg-gray-50">
                        <td className="py-2.5 px-3 font-mono text-xs text-gray-500">{i.reported_at ? format(new Date(i.reported_at), "MMM d, yyyy") : "—"}</td>
                        <td className="py-2.5 px-3 font-medium">{name}</td>
                        <td className="py-2.5 px-3 text-gray-500">{facilityMap[i.care_home_id]?.name || "—"}</td>
                        <td className="py-2.5 px-3 text-xs">{i.incident_type || "—"}</td>
                        <td className="py-2.5 px-3">
                          <Badge className={`border-0 text-xs ${i.status === "Closed" ? "bg-gray-100 text-gray-600" : i.status === "Escalated" ? "bg-red-100 text-red-700" : "bg-yellow-100 text-yellow-800"}`}>
                            {i.status}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredIncidents.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-gray-400">No incidents found</td></tr>}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tab: LIC602 */}
      {activeTab === "lic602" && (
        <Card>
          <CardContent className="p-0">
            <div className="flex justify-end p-3 border-b border-gray-100">
              <Button variant="outline" size="sm" className="gap-1" onClick={() =>
                exportCSV(placedResidents.map(r => {
                  const rec = lic602ByResident[r.id];
                  const expiry = rec?.expiration_date || null;
                  const days = expiry ? differenceInDays(new Date(expiry), new Date()) : null;
                  return [`${r.first_name} ${r.last_name}`, r.payer_type || "—", expiry || "No Date", days !== null ? days : "—", days === null ? "No Date" : days < 0 ? "Expired" : days <= 30 ? "Expiring Soon" : "Active"];
                }), "lic602-status.csv", ["Resident","Payer","LIC602 Expiry","Days Until Expiry","Status"])}>
                <Download className="w-3.5 h-3.5" /> Export CSV
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-gray-200 bg-gray-50">
                  {["Resident","Payer","LIC602 Expiry","Days Until Expiry","Status"].map(h => (
                    <th key={h} className="text-left py-2 px-3 text-xs font-semibold text-gray-500 uppercase">{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {placedResidents.map(r => {
                    const rec = lic602ByResident[r.id];
                    const expiry = rec?.expiration_date || null;
                    const days = expiry ? differenceInDays(new Date(expiry), new Date()) : null;
                    return (
                      <tr key={r.id} className="border-b border-gray-50 hover:bg-gray-50">
                        <td className="py-2.5 px-3 font-medium">{r.first_name} {r.last_name}</td>
                        <td className="py-2.5 px-3 text-xs text-gray-500">{r.payer_type || "—"}</td>
                        <td className="py-2.5 px-3 font-mono text-xs">{expiry || "—"}</td>
                        <td className={`py-2.5 px-3 text-xs font-mono ${days === null ? "text-gray-400" : days < 0 ? "text-red-600 font-bold" : days <= 30 ? "text-amber-600 font-semibold" : "text-green-600"}`}>
                          {days === null ? "—" : days < 0 ? `${Math.abs(days)}d overdue` : `${days}d`}
                        </td>
                        <td className="py-2.5 px-3">
                          <Badge className={`border-0 text-xs ${days === null ? "bg-gray-100 text-gray-500" : days < 0 ? "bg-red-100 text-red-800" : days <= 30 ? "bg-amber-100 text-amber-800" : "bg-green-100 text-green-800"}`}>
                            {days === null ? "No Date" : days < 0 ? "Expired" : days <= 30 ? "Expiring Soon" : "Active"}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                  {placedResidents.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-gray-400">No placed residents found</td></tr>}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tab: LIC603 */}
      {activeTab === "lic603" && (
        <LIC6xxStatusTab
          label="LIC603"
          residents={placedResidents}
          recordByResident={lic603ByResident}
          exportCSV={exportCSV}
        />
      )}

      {/* Tab: LIC625 */}
      {activeTab === "lic625" && (
        <LIC6xxStatusTab
          label="LIC625"
          residents={placedResidents}
          recordByResident={lic625ByResident}
          exportCSV={exportCSV}
        />
      )}
    </div>
  );
}

function LIC6xxStatusTab({ label, residents, recordByResident, exportCSV }) {
  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex justify-end p-3 border-b border-gray-100">
          <Button variant="outline" size="sm" className="gap-1" onClick={() =>
            exportCSV(residents.map(r => {
              const rec = recordByResident[r.id];
              const expiry = rec?.expiration_date || null;
              const days = expiry ? differenceInDays(new Date(expiry), new Date()) : null;
              return [`${r.first_name} ${r.last_name}`, r.payer_type || "—", expiry || "No Date", days !== null ? days : "—", days === null ? "No Date" : days < 0 ? "Expired" : days <= 30 ? "Expiring Soon" : "Active"];
            }), `${label.toLowerCase()}-status.csv`, ["Resident","Payer",`${label} Expiry`,"Days Until Expiry","Status"])}>
            <Download className="w-3.5 h-3.5" /> Export CSV
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-200 bg-gray-50">
              {["Resident","Payer",`${label} Expiry`,"Days Until Expiry","Status"].map(h => (
                <th key={h} className="text-left py-2 px-3 text-xs font-semibold text-gray-500 uppercase">{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {residents.map(r => {
                const rec = recordByResident[r.id];
                const expiry = rec?.expiration_date || null;
                const days = expiry ? differenceInDays(new Date(expiry), new Date()) : null;
                return (
                  <tr key={r.id} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="py-2.5 px-3 font-medium">{r.first_name} {r.last_name}</td>
                    <td className="py-2.5 px-3 text-xs text-gray-500">{r.payer_type || "—"}</td>
                    <td className="py-2.5 px-3 font-mono text-xs">{expiry || "—"}</td>
                    <td className={`py-2.5 px-3 text-xs font-mono ${days === null ? "text-gray-400" : days < 0 ? "text-red-600 font-bold" : days <= 30 ? "text-amber-600 font-semibold" : "text-green-600"}`}>
                      {days === null ? "—" : days < 0 ? `${Math.abs(days)}d overdue` : `${days}d`}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge className={`border-0 text-xs ${days === null ? "bg-gray-100 text-gray-500" : days < 0 ? "bg-red-100 text-red-800" : days <= 30 ? "bg-amber-100 text-amber-800" : "bg-green-100 text-green-800"}`}>
                        {days === null ? "No Date" : days < 0 ? "Expired" : days <= 30 ? "Expiring Soon" : "Active"}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
              {residents.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-gray-400">No placed residents found</td></tr>}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
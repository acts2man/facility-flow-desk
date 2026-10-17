import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, startOfMonth, endOfMonth } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Users, Building2, UserCog, CheckCircle2, Download, BarChart2, Cake } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { canViewBirthdayReport, BIRTHDAY_REPORT_PATH } from "@/lib/permissions";

export default function ReportCenter() {
  const [activeTab, setActiveTab] = useState("overview");
  const { functionalRole } = useAuth();

  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities-report"], queryFn: () => base44.entities.Facility.list() });
  const { data: staff = [] } = useQuery({ queryKey: ["staff-report"], queryFn: () => base44.entities.Staff.filter({ status: "active" }) });

  const placed = residents.filter(r => r.status === "placed").length;
  const activeLeads = residents.filter(r => r.status === "new" || r.status === "pending").length;

  const handleExportCSV = () => {
    const rows = [
      ["SAC Senior Care - Analytics Report"],
      [`Generated: ${new Date().toLocaleString()}`],
      [""],
      ["Metric", "Count"],
      ["Total Residents", residents.length],
      ["Placed Residents", placed],
      ["Active Leads", activeLeads],
      ["Total Facilities", facilities.length],
      ["Total Staff", staff.length],
    ];
    const csv = rows.map(r => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `analytics-report-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const tabs = ["overview", "residents", "staff"];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Reports & Analytics</h1>
          <p className="text-sm text-gray-500 mt-1">View performance metrics and export data</p>
        </div>
        <Button onClick={handleExportCSV} variant="outline" className="gap-2">
          <Download className="w-4 h-4" /> Export CSV
        </Button>
      </div>

      {canViewBirthdayReport(functionalRole) && (
        <Link to={BIRTHDAY_REPORT_PATH} className="block no-underline">
          <Card className="hover:border-primary transition-colors">
            <CardContent className="p-4 flex items-center gap-3">
              <Cake className="w-6 h-6 text-pink-500" />
              <div>
                <p className="font-medium text-gray-900">Weekly Birthday Report</p>
                <p className="text-sm text-gray-500">Next week's resident birthdays by LLC and home, ready to copy and send to care homes.</p>
              </div>
            </CardContent>
          </Card>
        </Link>
      )}

      <div className="flex gap-1 border-b border-gray-200">
        {tabs.map(t => (
          <button
            key={t}
            onClick={() => setActiveTab(t)}
            className={`px-4 py-2 text-sm font-medium capitalize transition-colors border-b-2 -mb-px ${
              activeTab === t ? "border-primary text-primary" : "border-transparent text-gray-500 hover:text-gray-700"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {activeTab === "overview" && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: "Total Residents", value: residents.length, icon: Users, color: "text-gray-900" },
            { label: "Placed", value: placed, icon: CheckCircle2, color: "text-green-600" },
            { label: "Active Leads", value: activeLeads, icon: BarChart2, color: "text-blue-600" },
            { label: "Staff Members", value: staff.length, icon: UserCog, color: "text-purple-600" },
          ].map(card => (
            <Card key={card.label}>
              <CardContent className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-500">{card.label}</p>
                    <p className={`text-3xl font-bold mt-1 ${card.color}`}>{card.value}</p>
                  </div>
                  <card.icon className={`w-8 h-8 ${card.color} opacity-60`} />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {activeTab === "residents" && (
        <Card>
          <CardHeader><CardTitle>Residents by Status</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4 max-w-sm">
              {[
                { label: "New / Leads", count: residents.filter(r => ["new","pending"].includes(r.status)).length },
                { label: "Placed", count: residents.filter(r => r.status === "placed").length },
                { label: "Active", count: residents.filter(r => r.status === "active").length },
                { label: "Discharged", count: residents.filter(r => r.status === "discharged").length },
              ].map(s => (
                <div key={s.label} className="flex items-center justify-between py-2 border-b border-gray-100">
                  <span className="text-sm text-gray-600">{s.label}</span>
                  <Badge variant="secondary">{s.count}</Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {activeTab === "staff" && (
        <Card>
          <CardHeader><CardTitle>Workforce Summary</CardTitle></CardHeader>
          <CardContent>
            <p className="text-3xl font-bold text-purple-600">{staff.length}</p>
            <p className="text-sm text-gray-500 mt-1">Total Active Staff</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
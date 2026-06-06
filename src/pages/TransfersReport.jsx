import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, subDays } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TrendingUp, Download, AlertTriangle, CheckCircle, Clock } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default function TransfersReport() {
  const [dateRange, setDateRange] = useState(30);

  const cutoffDate = format(subDays(new Date(), dateRange), "yyyy-MM-dd");

  const { data: moveHistory = [] } = useQuery({
    queryKey: ["move-history", dateRange],
    queryFn: () => base44.entities.MoveHistory.list("-move_in_date", 500)
  });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["transfers-facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: llcs = [] } = useQuery({ queryKey: ["transfers-llcs"], queryFn: () => base44.entities.LLC.list() });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const llcMap = useMemo(() => Object.fromEntries(llcs.map(l => [l.id, l])), [llcs]);

  const transfers = useMemo(() =>
    moveHistory.filter(t => t.move_in_date >= cutoffDate),
  [moveHistory, cutoffDate]);

  const inHouse = transfers.filter(t => t.transfer_type === "in_house_transfer").length;
  const toBedLease = transfers.filter(t => t.transfer_type === "to_bed_lease").length;
  const pendingReview = transfers.filter(t => t.needs_admin_review).length;

  const handleExportCSV = () => {
    const headers = ["Date","Resident","From Facility","From LLC","To Facility","To LLC","Type","Billing Closed","Accuracy Confirmed"];
    const rows = [headers, ...transfers.map(t => {
      const r = residentMap[t.resident_id] || {};
      const fromF = facilityMap[t.from_facility_id] || {};
      const toF = facilityMap[t.to_facility_id] || {};
      const fromL = llcMap[t.from_llc_id] || {};
      const toL = llcMap[t.to_llc_id] || {};
      return [
        t.move_in_date ? format(new Date(t.move_in_date), "MMM d, yyyy") : "—",
        `${r.first_name || ""} ${r.last_name || ""}`.trim() || "—",
        fromF.name || "—", fromL.name || "—",
        toF.name || "External", toL.name || "—",
        t.transfer_type || "Transfer",
        t.billing_closed ? "Yes" : "No",
        t.accuracy_confirmed ? "Yes" : "No",
      ];
    })].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");

    const blob = new Blob([rows], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `transfers_last_${dateRange}_days_${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <TrendingUp className="w-6 h-6 text-blue-600" /> Resident Transfers Report
        </h1>
        <div className="flex items-center gap-2 flex-wrap">
          {[7, 30, 90].map(d => (
            <Button key={d} variant="outline" onClick={() => setDateRange(d)}
              className={`text-sm ${dateRange === d ? "bg-blue-50 border-blue-300 text-blue-700" : ""}`}>
              Last {d} Days
            </Button>
          ))}
          <Button onClick={handleExportCSV} className="gap-2">
            <Download className="w-4 h-4" /> Export CSV
          </Button>
        </div>
      </div>

      <p className="text-sm text-gray-500 -mt-4">Track facility moves and billing transitions</p>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Total Transfers", value: transfers.length, color: "text-gray-900", bg: "bg-gray-100" },
          { label: "In-House", value: inHouse, color: "text-blue-600", bg: "bg-blue-50" },
          { label: "To Bed Lease", value: toBedLease, color: "text-purple-600", bg: "bg-purple-50" },
          { label: "Pending Review", value: pendingReview, color: "text-yellow-600", bg: "bg-yellow-50" },
        ].map(c => (
          <Card key={c.label}>
            <CardContent className="p-5">
              <p className={`text-3xl font-bold ${c.color}`}>{c.value}</p>
              <p className="text-sm text-gray-500 mt-1">{c.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Table */}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Resident</TableHead>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {transfers.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="text-center py-12 text-gray-400">No transfers in the selected period</TableCell></TableRow>
              ) : transfers.map(t => {
                const r = residentMap[t.resident_id] || {};
                const fromF = facilityMap[t.from_facility_id];
                const toF = facilityMap[t.to_facility_id];
                const fromL = llcMap[t.from_llc_id];
                const toL = llcMap[t.to_llc_id];
                const isComplete = t.billing_closed && t.accuracy_confirmed;
                return (
                  <TableRow key={t.id}>
                    <TableCell className="font-mono text-xs text-gray-500 whitespace-nowrap">
                      {t.move_in_date ? format(new Date(t.move_in_date), "MMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="font-medium">
                      {`${r.first_name || ""} ${r.last_name || ""}`.trim() || "—"}
                    </TableCell>
                    <TableCell>
                      <p className="text-sm font-medium">{fromF?.name || "—"}</p>
                      {fromL && <p className="text-xs text-gray-400">{fromL.name}</p>}
                    </TableCell>
                    <TableCell>
                      <p className="text-sm font-medium">{toF?.name || "External"}</p>
                      {toL && <p className="text-xs text-gray-400">{toL.name}</p>}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs capitalize">
                        {(t.transfer_type || "Transfer").replace(/_/g, " ")}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {t.needs_admin_review ? (
                        <Badge className="bg-yellow-100 text-yellow-700 border-0 gap-1">
                          <AlertTriangle className="w-3 h-3" /> Review
                        </Badge>
                      ) : isComplete ? (
                        <Badge className="bg-green-100 text-green-700 border-0 gap-1">
                          <CheckCircle className="w-3 h-3" /> Complete
                        </Badge>
                      ) : (
                        <Badge className="bg-blue-100 text-blue-700 border-0 gap-1">
                          <Clock className="w-3 h-3" /> In Progress
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
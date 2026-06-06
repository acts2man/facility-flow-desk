import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { subDays, format, parseISO, isAfter } from "date-fns";
import { Download, CheckCircle2, Clock, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";

const DATE_RANGES = [
  { label: "7d",  days: 7  },
  { label: "30d", days: 30 },
  { label: "90d", days: 90 },
];

const TYPE_LABELS = {
  in_house_transfer: "In-House",
  to_bed_lease:      "To Bed Lease",
};

function StatCard({ label, value, color = "text-foreground" }) {
  return (
    <Card>
      <CardContent className="p-4 text-center">
        <p className={`text-2xl font-bold ${color}`}>{value}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
      </CardContent>
    </Card>
  );
}

function StatusBadge({ record }) {
  if (record.needs_admin_review) {
    return (
      <Badge variant="outline" className="bg-yellow-50 text-yellow-700 border-yellow-200 gap-1">
        <AlertTriangle className="w-3 h-3" />Review
      </Badge>
    );
  }
  if (record.billing_closed && record.accuracy_confirmed) {
    return (
      <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 gap-1">
        <CheckCircle2 className="w-3 h-3" />Complete
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 gap-1">
      <Clock className="w-3 h-3" />In Progress
    </Badge>
  );
}

function TypeBadge({ type }) {
  const label = TYPE_LABELS[type] || (type || "").replace(/_/g, " ");
  const style = type === "in_house_transfer"
    ? "bg-purple-50 text-purple-700 border-purple-200"
    : type === "to_bed_lease"
    ? "bg-orange-50 text-orange-700 border-orange-200"
    : "bg-gray-100 text-gray-600 border-gray-200";
  return (
    <Badge variant="outline" className={`capitalize text-xs ${style}`}>{label}</Badge>
  );
}

function exportCSV(records, residentMap, facilityMap, llcMap, days) {
  const today = format(new Date(), "yyyy-MM-dd");
  const filename = `transfers_last_${days}_days_${today}.csv`;

  const escape = v => `"${String(v ?? "").replace(/"/g, '""')}"`;

  const header = [
    "Date", "Resident", "From Facility", "From LLC",
    "To Facility", "To LLC", "Type", "Reason",
    "Billing Closed", "Accuracy Confirmed"
  ].map(escape).join(",");

  const rows = records.map(r => [
    r.move_in_date ? format(parseISO(r.move_in_date), "MM/dd/yyyy") : "",
    residentMap[r.resident_id] ? `${residentMap[r.resident_id].first_name} ${residentMap[r.resident_id].last_name}` : r.resident_id,
    facilityMap[r.from_facility_id]?.name || "",
    llcMap[r.from_llc_id]?.name || "",
    facilityMap[r.to_facility_id]?.name || "",
    llcMap[r.to_llc_id]?.name || "",
    TYPE_LABELS[r.transfer_type] || (r.transfer_type || "").replace(/_/g, " "),
    r.transfer_reason || "",
    r.billing_closed ? "Yes" : "No",
    r.accuracy_confirmed ? "Yes" : "No",
  ].map(escape).join(","));

  const csv = [header, ...rows].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ResidentTransfers() {
  const [days, setDays] = useState(30);

  const cutoff = subDays(new Date(), days);

  const { data: moves = [], isLoading } = useQuery({
    queryKey: ["move-history", days],
    queryFn: () => base44.entities.MoveHistory.list("-move_in_date"),
  });

  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: llcs = [] }       = useQuery({ queryKey: ["llcs"],       queryFn: () => base44.entities.LLC.list() });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const llcMap      = useMemo(() => Object.fromEntries(llcs.map(l => [l.id, l])), [llcs]);

  // Client-side date filter
  const filtered = useMemo(() =>
    moves.filter(m => m.move_in_date && isAfter(parseISO(m.move_in_date), cutoff)),
    [moves, cutoff]
  );

  const totalTransfers  = filtered.length;
  const inHouse         = filtered.filter(m => m.transfer_type === "in_house_transfer").length;
  const toBedLease      = filtered.filter(m => m.transfer_type === "to_bed_lease").length;
  const pendingReview   = filtered.filter(m => m.needs_admin_review).length;

  return (
    <div>
      <PageHeader
        title="Resident Transfers Report"
        description="Track facility moves and billing transitions"
      >
        <div className="flex items-center gap-1 rounded-md border border-border overflow-hidden">
          {DATE_RANGES.map(r => (
            <button
              key={r.days}
              onClick={() => setDays(r.days)}
              className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                days === r.days
                  ? "bg-primary text-primary-foreground"
                  : "bg-background text-muted-foreground hover:bg-muted"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" onClick={() => exportCSV(filtered, residentMap, facilityMap, llcMap, days)}>
          <Download className="w-3.5 h-3.5 mr-1.5" />CSV
        </Button>
      </PageHeader>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
        <StatCard label="Total Transfers"  value={totalTransfers} />
        <StatCard label="In-House"         value={inHouse}        color="text-purple-600" />
        <StatCard label="To Bed Lease"     value={toBedLease}     color="text-orange-600" />
        <StatCard label="Pending Review"   value={pendingReview}  color={pendingReview > 0 ? "text-yellow-600" : "text-foreground"} />
      </div>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Clock}
              title="No transfers found"
              description={`No transfer records in the last ${days} days.`}
            />
          ) : (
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
                {filtered.map(move => {
                  const resident    = residentMap[move.resident_id];
                  const fromFacility = facilityMap[move.from_facility_id];
                  const fromLLC      = llcMap[move.from_llc_id];
                  const toFacility   = facilityMap[move.to_facility_id];
                  const toLLC        = llcMap[move.to_llc_id];

                  return (
                    <TableRow key={move.id}>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {move.move_in_date ? format(parseISO(move.move_in_date), "MMM d, yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-sm font-medium">
                        {resident ? `${resident.first_name} ${resident.last_name}` : <span className="text-muted-foreground italic">Unknown</span>}
                      </TableCell>
                      <TableCell className="text-sm">
                        <p className="font-medium">{fromFacility?.name || "—"}</p>
                        {fromLLC && <p className="text-xs text-muted-foreground">{fromLLC.name}</p>}
                      </TableCell>
                      <TableCell className="text-sm">
                        <p className="font-medium">{toFacility?.name || "—"}</p>
                        {toLLC && <p className="text-xs text-muted-foreground">{toLLC.name}</p>}
                      </TableCell>
                      <TableCell>
                        <TypeBadge type={move.transfer_type} />
                      </TableCell>
                      <TableCell>
                        <StatusBadge record={move} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, ExternalLink } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { PCP_STATUS_LABELS } from "@/lib/pcpStatus";
import { pickableFacilities } from "@/lib/facilityPicker";

export default function PCPOverrideReport() {
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const { data: residents = [] } = useQuery({
    queryKey: ["pcp-overrides"],
    queryFn: () => base44.entities.Resident.filter({ pcp_status: "override" }),
  });

  const { data: legacyOverrides = [] } = useQuery({
    queryKey: ["pcp-overrides-legacy"],
    queryFn: () => base44.entities.Resident.list(),
    select: (data) => data.filter(r => !r.pcp_status && r.pcp_override_reason),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const facilityMap = useMemo(() => {
    const m = {};
    facilities.forEach(f => { m[f.id] = f.name; });
    return m;
  }, [facilities]);

  const allOverrides = useMemo(() => {
    return [...residents, ...legacyOverrides].sort((a, b) => {
      const aDate = a.pcp_override_date || a.move_in_date || "";
      const bDate = b.pcp_override_date || b.move_in_date || "";
      return bDate.localeCompare(aDate);
    });
  }, [residents, legacyOverrides]);

  const filtered = useMemo(() => {
    return allOverrides.filter(r => {
      if (facilityFilter !== "all" && r.assigned_facility_id !== facilityFilter) return false;
      if (dateFrom && r.pcp_override_date && r.pcp_override_date < dateFrom) return false;
      if (dateTo && r.pcp_override_date && r.pcp_override_date > dateTo + "T23:59:59") return false;
      return true;
    });
  }, [allOverrides, facilityFilter, dateFrom, dateTo]);

  const hasSinceUpdated = (r) => r.pcp_status && r.pcp_status !== "override";

  return (
    <div className="min-h-screen bg-background p-6">
      <PageHeader
        title="PCP Override Report"
        description={`${filtered.length} resident${filtered.length !== 1 ? "s" : ""} with bypassed PCP appointments`}
      />

      {/* Filters */}
      <Card className="mb-6">
        <CardContent className="pt-4 pb-4">
          <div className="flex flex-wrap gap-4 items-end">
            <div className="w-52">
              <Label className="text-xs">Facility</Label>
              <Select value={facilityFilter} onValueChange={setFacilityFilter}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Facilities</SelectItem>
                  {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Override Date From</Label>
              <Input type="date" className="mt-1 w-40" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Override Date To</Label>
              <Input type="date" className="mt-1 w-40" value={dateTo} onChange={e => setDateTo(e.target.value)} />
            </div>
          </div>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <AlertTriangle className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No PCP overrides found</p>
          <p className="text-sm mt-1">All residents have scheduled PCP appointments.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map(r => {
            const updated = hasSinceUpdated(r);
            return (
              <Card key={r.id} className={`border-l-4 ${updated ? "border-l-green-400" : "border-l-destructive"}`}>
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-1 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link to={`/residents/${r.id}`} className="font-semibold text-foreground hover:text-primary flex items-center gap-1">
                          {r.first_name} {r.last_name}
                          <ExternalLink className="w-3 h-3" />
                        </Link>
                        {updated ? (
                          <Badge className="bg-green-100 text-green-800 border-green-300 text-xs">Updated Since Override</Badge>
                        ) : (
                          <Badge variant="destructive" className="text-xs">Override Active</Badge>
                        )}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-1 text-sm mt-2">
                        <div>
                          <span className="text-xs text-muted-foreground block">Facility</span>
                          <span>{facilityMap[r.assigned_facility_id] || "—"}</span>
                        </div>
                        <div>
                          <span className="text-xs text-muted-foreground block">Move-In Date</span>
                          <span>{r.move_in_date ? format(parseISO(r.move_in_date), "MMM d, yyyy") : "—"}</span>
                        </div>
                        <div>
                          <span className="text-xs text-muted-foreground block">Override Date</span>
                          <span>{r.pcp_override_date ? format(new Date(r.pcp_override_date), "MMM d, yyyy") : "—"}</span>
                        </div>
                        <div>
                          <span className="text-xs text-muted-foreground block">Entered By</span>
                          <span>{r.pcp_override_by || "—"}</span>
                        </div>
                      </div>
                      <div className="mt-2">
                        <span className="text-xs text-muted-foreground block">Override Reason</span>
                        <span className="text-sm text-foreground">{r.pcp_override_reason || "—"}</span>
                      </div>
                      {updated && (
                        <div className="mt-1">
                          <span className="text-xs text-muted-foreground block">Current PCP Status</span>
                          <span className="text-sm font-medium text-green-700">{PCP_STATUS_LABELS[r.pcp_status] || r.pcp_status}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
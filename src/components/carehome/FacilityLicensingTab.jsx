import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FileCheck, AlertTriangle, CheckCircle, Clock, Filter, ExternalLink } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";
import { useAuth } from "@/lib/AuthContext";
import { canViewLicensing } from "@/lib/permissions";
import { todayLA } from "@/lib/dateLA";
import { KIND_SHORT, isDeadlinePassed, stageLabel } from "@/lib/licensingItems";
import { listItemSummariesForFacility } from "@/lib/licensingItemsData";

// Facility Licensing: this home's licensing items (applications, license changes, enforcement, appeals, annual
// visits) from the live Licensing section (`licensing_item_summary` by facility_id). It used to read the retired
// ComplianceTask table and always showed nothing. Licenses and CCLD visits are under Operations -> Licenses / Licensing.

export function licensingBucket(row, today) {
  if (row?.resolved_on) return "resolved";
  if (isDeadlinePassed(row?.next_deadline_date, today)) return "overdue";
  return "open";
}

function ItemRow({ row, today }) {
  const bucket = licensingBucket(row, today);
  return (
    <div className="flex items-start justify-between py-3 border-b border-border last:border-0 gap-3" data-testid="facility-licensing-row">
      <div className="flex-1 min-w-0">
        <Link to={`/licensing/${row.id}`} className="text-sm font-medium text-primary hover:underline">{row.nickname || "Licensing item"}</Link>
        <p className="text-xs text-muted-foreground">
          {KIND_SHORT[row.kind] || row.kind} · {stageLabel(row.stage) || row.stage}
          {row.next_deadline_date ? ` · Deadline ${row.next_deadline_date}` : ""}
        </p>
        {row.status_summary && <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">{row.status_summary}</p>}
      </div>
      <div className="shrink-0">
        {bucket === "resolved" ? (
          <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Resolved</Badge>
        ) : bucket === "overdue" ? (
          <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Deadline due</Badge>
        ) : (
          <Badge className="bg-blue-100 text-blue-700 text-xs gap-1"><Clock className="w-3 h-3" />Open</Badge>
        )}
      </div>
    </div>
  );
}

export default function FacilityLicensingTab({ careHome, onOpenOperationsLicensing }) {
  const { functionalRole } = useAuth();
  const [filter, setFilter] = useState("open");
  const today = todayLA();
  const facilityId = careHome?.facility_id || null;
  const allowed = canViewLicensing(functionalRole);

  const { data: rows = [], isLoading, isError } = useQuery({
    queryKey: ["facility-licensing-items", facilityId],
    queryFn: () => listItemSummariesForFacility(facilityId),
    enabled: !!facilityId && allowed,
  });

  const opsLink = onOpenOperationsLicensing && (
    <Button size="sm" variant="outline" onClick={onOpenOperationsLicensing}>
      Licenses and CCLD visits <ExternalLink className="w-3.5 h-3.5 ml-1" />
    </Button>
  );

  if (!allowed) {
    return <EmptyState icon={FileCheck} title="Licensing" description="Licensing items are open to executives, Home Directors and Team Leads." />;
  }
  if (!facilityId) return <EmptyState icon={FileCheck} title="No licensing items" description="This home is not linked to a facility." />;
  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  if (isError) return <EmptyState icon={AlertTriangle} title="Could not load licensing items" description="Please reload the page." />;

  const counts = { open: 0, overdue: 0, resolved: 0 };
  for (const r of rows) counts[licensingBucket(r, today)] += 1;
  const shown = rows.filter((r) => {
    const b = licensingBucket(r, today);
    if (filter === "open") return b !== "resolved";
    if (filter === "overdue") return b === "overdue";
    if (filter === "resolved") return b === "resolved";
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Open", value: counts.open + counts.overdue, color: "text-blue-600" },
          { label: "Deadline due", value: counts.overdue, color: "text-red-600" },
          { label: "Resolved", value: counts.resolved, color: "text-green-600" },
        ].map((s) => (
          <Card key={s.label}>
            <CardContent className="p-3 text-center">
              <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Filter className="w-3.5 h-3.5 text-muted-foreground" />
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="h-7 text-xs w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open ({counts.open + counts.overdue})</SelectItem>
            <SelectItem value="overdue">Deadline due ({counts.overdue})</SelectItem>
            <SelectItem value="resolved">Resolved ({counts.resolved})</SelectItem>
            <SelectItem value="all">All ({rows.length})</SelectItem>
          </SelectContent>
        </Select>
        <div className="ml-auto flex gap-2">
          {opsLink}
          <Button size="sm" variant="outline" asChild><Link to="/licensing">All licensing</Link></Button>
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon={FileCheck} title="No licensing items" description="No licensing items for this home match this filter." />
      ) : (
        <Card><CardContent className="p-4">{shown.map((r) => <ItemRow key={r.id} row={r} today={today} />)}</CardContent></Card>
      )}
    </div>
  );
}

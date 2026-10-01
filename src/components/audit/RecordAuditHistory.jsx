import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { History, ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import {
  formatPacificDateTime, auditActor, auditActionLabel, auditEntityLabel,
  describeAuditChanges, fetchAuditPage, ACTOR_FILTERS, UNKNOWN_ACTOR,
} from "@/lib/auditHistory";
import AuditActor, { useActorNames } from "./AuditActor";

const PAGE_SIZE = 25;
const ALL = "__all__"; // Radix SelectItem cannot use an empty-string value.

const ACTION_BADGE = {
  insert: "bg-emerald-100 text-emerald-700",
  update: "bg-blue-100 text-blue-700",
  delete: "bg-red-100 text-red-600",
};

/**
 * Change history for one resident (optionally one record), read from the
 * universal audit_log via the list_audit_log RPC — the table that carries the
 * actor, timestamp and field-level {old, new} changes.
 *
 * Newest first, paginated. The record picker narrows to one entity_id (the RPC's
 * p_search matches entity_id). activity_log is consulted ONLY when audit_log has
 * no rows at all for this resident — it carries a description but no actor or
 * field detail, so it is a last-resort fallback, not a second source.
 *
 * Caller must only render this for seats that pass the audit_log read gate
 * (_can_read_audit_log); for anyone else RLS returns zero rows.
 */
export default function RecordAuditHistory({ residentId, initialEntityId = "" }) {
  const [entityId, setEntityId] = useState(initialEntityId || "");
  const [actorFilter, setActorFilter] = useState("all");
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [entityId, actorFilter]);

  const { data: profiles = [] } = useQuery({
    queryKey: ["billing-profiles", residentId, "for-audit-history"],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 60000,
  });

  const auditQ = useQuery({
    queryKey: ["resident-audit-history", residentId, entityId, actorFilter, page],
    queryFn: () => fetchAuditPage(
      async (params) => (await base44.functions.invoke("listAuditLog", params))?.data,
      { resident_id: residentId, search: entityId || null },
      actorFilter,
      PAGE_SIZE,
      page * PAGE_SIZE,
    ),
    enabled: !!residentId,
    keepPreviousData: true,
  });

  // p_search is an ilike over entity_id / notes / ip, so a full id could in
  // theory match a note that quotes it. Keep only rows for the chosen record.
  const rows = useMemo(() => {
    const all = auditQ.data?.rows || [];
    return entityId ? all.filter(r => r.entity_id === entityId) : all;
  }, [auditQ.data, entityId]);
  const total = auditQ.data?.total_count || 0;
  const nameByEmail = useActorNames(rows);

  const noAuditRows = auditQ.isSuccess && !entityId && actorFilter === "all" && total === 0;
  const recordIds = useMemo(
    () => [residentId, ...profiles.map(p => p.id)].filter(Boolean),
    [residentId, profiles],
  );
  const fallbackQ = useQuery({
    queryKey: ["resident-activity-fallback", residentId, recordIds],
    queryFn: () => base44.entities.ActivityLog.filter({ entity_id: { $in: recordIds } }, "-created_date", 100),
    enabled: noAuditRows && recordIds.length > 0,
  });

  const profileLabel = (p) =>
    `Billing profile — ${p.payer_name || "Unnamed payer"}${p.status && p.status !== "active" ? ` (${p.status})` : ""}`;
  const recordNameById = useMemo(() => {
    const m = { [residentId]: "Resident profile" };
    for (const p of profiles) m[p.id] = profileLabel(p);
    return m;
  }, [profiles, residentId]);

  const start = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const end = Math.min((page + 1) * PAGE_SIZE, total);

  const fullLogHref = `/audit-log?resident_id=${encodeURIComponent(residentId || "")}${
    entityId ? `&entity_id=${encodeURIComponent(entityId)}` : ""
  }`;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="text-base flex items-center gap-2">
            <History className="w-4 h-4" /> Change History
          </CardTitle>
          <div className="flex items-center gap-2 flex-wrap">
            <Select value={actorFilter} onValueChange={setActorFilter}>
              <SelectTrigger className="h-8 w-[140px] text-xs" aria-label="Who made the change">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACTOR_FILTERS.map(f => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={entityId || ALL} onValueChange={v => setEntityId(v === ALL ? "" : v)}>
              <SelectTrigger className="h-8 w-[280px] text-xs">
                <SelectValue placeholder="All records" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All records for this resident</SelectItem>
                <SelectItem value={residentId}>Resident profile</SelectItem>
                {profiles.map(p => (
                  <SelectItem key={p.id} value={p.id}>{profileLabel(p)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button asChild size="sm" variant="outline" className="h-8 text-xs">
              <Link to={fullLogHref}>
                <ExternalLink className="w-3.5 h-3.5 mr-1" /> Open in Audit Log
              </Link>
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {auditQ.isError ? (
          <p className="text-sm text-red-500 text-center py-6">
            Couldn&#39;t load the change history.
          </p>
        ) : auditQ.isLoading ? (
          <div className="flex justify-center py-6"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
        ) : rows.length > 0 ? (
          <>
            <div className="space-y-2">
              {rows.map(row => {
                const { kind, lines } = describeAuditChanges(row, { recordedBy: auditActor(row, nameByEmail).label });
                return (
                  <div key={row.id} className="flex items-start gap-3 py-2.5 px-3 rounded-lg border text-sm">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge className={`text-xs border-0 ${ACTION_BADGE[row.action] || "bg-gray-100 text-gray-700"}`}>
                          {auditActionLabel(row.action)}
                        </Badge>
                        <span className="text-xs font-medium text-foreground">
                          {recordNameById[row.entity_id] || auditEntityLabel(row.entity_type)}
                        </span>
                      </div>
                      {kind === "no_changes" ? (
                        <p className="text-xs text-muted-foreground italic mt-1">Saved with no changes</p>
                      ) : lines.length > 0 ? (
                        <ul className="mt-1 space-y-0.5">
                          {lines.map((l, i) => (
                            <li key={i} className="text-xs break-words">
                              {l.label ? <><span className="text-muted-foreground">{l.label}:</span>{" "}</> : null}
                              <span className={kind === "changes" ? "font-medium text-foreground" : "text-foreground"}>{l.value}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {row.notes ? <p className="text-xs text-muted-foreground mt-0.5">{row.notes}</p> : null}
                    </div>
                    <div className="text-right text-xs text-muted-foreground shrink-0 max-w-[200px]">
                      <p><AuditActor row={row} nameByEmail={nameByEmail} /></p>
                      <p className="mt-0.5">{formatPacificDateTime(row.occurred_at)}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 pt-3 border-t flex items-center justify-between">
              <span className="text-xs text-muted-foreground">
                Showing {start}–{end} of {total}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>
                  <ChevronLeft className="w-3.5 h-3.5 mr-1" /> Newer
                </Button>
                <Button size="sm" variant="outline" disabled={end >= total} onClick={() => setPage(p => p + 1)}>
                  Older <ChevronRight className="w-3.5 h-3.5 ml-1" />
                </Button>
              </div>
            </div>
          </>
        ) : noAuditRows && (fallbackQ.data || []).length > 0 ? (
          <div className="space-y-2">
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
              No detailed audit records exist for this resident. Showing the older activity log,
              which records a description only (no field-level changes).
            </p>
            {fallbackQ.data.map(a => (
              <div key={a.id} className="flex items-start gap-3 py-2.5 px-3 rounded-lg border text-sm">
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-foreground">{a.description || auditActionLabel(a.action_type)}</p>
                </div>
                <div className="text-right text-xs text-muted-foreground shrink-0">
                  <p>{a.user_email || UNKNOWN_ACTOR}</p>
                  <p>{formatPacificDateTime(a.created_at || a.created_date)}</p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground text-center py-6">
            {entityId || actorFilter !== "all" ? "No changes match these filters." : "No changes recorded yet."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

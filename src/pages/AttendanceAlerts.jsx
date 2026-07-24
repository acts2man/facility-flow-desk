import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertCircle, AlertTriangle, Info, CheckCircle2, PhoneOff, UserX, Clock, ExternalLink } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  fetchAttendanceAlerts,
  resolveAttendanceAlert,
  attendanceAlertVisible,
  useAttendanceAlertScope,
  ATTENDANCE_ALERT_TYPES,
} from "@/lib/attendanceAlertsData";

const TZ = "America/Los_Angeles";

// Per-alert_type visual treatment; falls back to a neutral row for unknown types.
const TYPE_STYLE = {
  no_call_no_show: { icon: PhoneOff, badge: "bg-red-600 text-white" },
  caregiver_absent: { icon: UserX, badge: "bg-red-100 text-red-700" },
  caregiver_late: { icon: Clock, badge: "bg-yellow-100 text-yellow-800" },
};

const SEVERITY_STYLE = {
  critical: { icon: AlertCircle, badge: "bg-red-100 text-red-700" },
  warning: { icon: AlertTriangle, badge: "bg-yellow-100 text-yellow-700" },
  info: { icon: Info, badge: "bg-blue-100 text-blue-700" },
};

function typeLabel(alert) {
  return (
    ATTENDANCE_ALERT_TYPES[alert.alert_type]?.label ||
    (alert.alert_type || "alert").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

// Full timestamp in Pacific (these are instants, not calendar dates).
function fmtInstant(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    timeZone: TZ,
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
}

export default function AttendanceAlerts() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const scope = useAttendanceAlertScope();

  const [includeResolved, setIncludeResolved] = useState(false);
  const [homeFilter, setHomeFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [pendingResolve, setPendingResolve] = useState(null);
  const [resolveNotes, setResolveNotes] = useState("");

  // Alerts (unresolved by default). Row-level visibility is applied client-side
  // from the viewer's scope so it exactly matches the sidebar badge.
  const { data: rawAlerts = [], isLoading, error } = useQuery({
    queryKey: ["attendance-alerts", includeResolved],
    queryFn: () => fetchAttendanceAlerts({ includeResolved }),
    enabled: scope.isReady,
    staleTime: 5000,
  });

  // Facility names for display + the Home filter options.
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities", "attendance-alerts"],
    queryFn: () => base44.entities.Facility.list("", 500),
    staleTime: 5 * 60 * 1000,
  });
  const facById = useMemo(() => {
    const m = {};
    facilities.forEach((f) => { m[f.id] = f; });
    return m;
  }, [facilities]);
  const homeName = (facilityId) => {
    const f = facById[facilityId];
    if (!f) return "—";
    return f.name || (f.home_number ? `#${f.home_number} ${f.display_name || ""}`.trim() : f.display_name) || "—";
  };

  // Visible = scope filter (role + home). Newest first from the query already.
  const visible = useMemo(
    () => rawAlerts.filter((a) => attendanceAlertVisible(a, scope)),
    [rawAlerts, scope],
  );

  // Home options: only the homes that actually appear in the viewer's alerts.
  const homeOptions = useMemo(() => {
    const seen = new Map();
    visible.forEach((a) => {
      if (a.facility_id && !seen.has(a.facility_id)) seen.set(a.facility_id, homeName(a.facility_id));
    });
    return [...seen.entries()].map(([id, name]) => ({ id, name })).sort((x, y) => x.name.localeCompare(y.name));
  }, [visible, facById]);

  const filtered = useMemo(
    () =>
      visible.filter(
        (a) =>
          (homeFilter === "all" || a.facility_id === homeFilter) &&
          (severityFilter === "all" || a.severity === severityFilter),
      ),
    [visible, homeFilter, severityFilter],
  );

  const resolveMutation = useMutation({
    mutationFn: ({ id, notes }) =>
      resolveAttendanceAlert(id, { resolvedBy: user?.email, notes }),
    onSuccess: () => {
      // Refresh every attendance-alerts view (both toggle states) + the badge.
      qc.invalidateQueries({ queryKey: ["attendance-alerts"] });
      toast({ title: "Alert resolved" });
      setPendingResolve(null);
      setResolveNotes("");
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openResolve = (alert) => {
    setResolveNotes("");
    setPendingResolve(alert);
  };

  const loading = !scope.isReady || isLoading;

  return (
    <div>
      <PageHeader
        title="Attendance Alerts"
        description={
          includeResolved
            ? "Caregiver no-shows, absences, and late arrivals — including resolved."
            : "Open caregiver no-shows, absences, and late arrivals. All times Pacific."
        }
      >
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={includeResolved ? "outline" : "default"}
            onClick={() => setIncludeResolved(false)}
          >
            Unresolved
          </Button>
          <Button
            size="sm"
            variant={includeResolved ? "default" : "outline"}
            onClick={() => setIncludeResolved(true)}
          >
            Include resolved
          </Button>
        </div>
      </PageHeader>

      {/* Filters */}
      <Card className="mb-6">
        <CardContent className="grid grid-cols-1 gap-3 pt-6 sm:grid-cols-2 md:grid-cols-3">
          <div>
            <Label className="text-xs text-muted-foreground">Home</Label>
            <Select value={homeFilter} onValueChange={setHomeFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All homes</SelectItem>
                {homeOptions.map((h) => (
                  <SelectItem key={h.id} value={h.id}>{h.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Severity</Label>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All severities</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="warning">Warning</SelectItem>
                <SelectItem value="info">Info</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          Failed to load: {error.message || String(error)}
        </div>
      )}

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-slate-200 border-t-slate-800" />
        </div>
      ) : filtered.length === 0 ? (
        <Card className="border-emerald-200 bg-emerald-50">
          <CardContent className="p-6 text-center">
            <CheckCircle2 className="mx-auto mb-2 h-10 w-10 text-emerald-500" />
            <p className="text-sm font-semibold text-emerald-700">
              {includeResolved ? "No attendance alerts." : "All clear — no open attendance alerts."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {filtered.map((alert) => {
            const ts = TYPE_STYLE[alert.alert_type] || { icon: AlertTriangle, badge: "bg-slate-200 text-slate-700" };
            const sev = SEVERITY_STYLE[alert.severity] || SEVERITY_STYLE.info;
            const TypeIcon = ts.icon;
            const resolved = !!alert.resolved_at;
            return (
              <Card key={alert.id} className={resolved ? "opacity-70" : ""}>
                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 flex-1 gap-3">
                    <TypeIcon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">{alert.title}</span>
                        <Badge className={`border-0 text-xs ${ts.badge}`}>{typeLabel(alert)}</Badge>
                        <Badge className={`border-0 text-xs ${sev.badge}`}>{alert.severity}</Badge>
                        {resolved && (
                          <Badge className="border-0 bg-emerald-100 text-xs text-emerald-700">Resolved</Badge>
                        )}
                      </div>
                      {alert.description && (
                        <p className="mt-1 text-sm text-muted-foreground">{alert.description}</p>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>{homeName(alert.facility_id)}</span>
                        <span>·</span>
                        <span>{fmtInstant(alert.triggered_at)}</span>
                        {alert.action_url && (
                          <>
                            <span>·</span>
                            <Link
                              to={alert.action_url}
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              Open <ExternalLink className="h-3 w-3" />
                            </Link>
                          </>
                        )}
                      </div>
                      {resolved && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Resolved {fmtInstant(alert.resolved_at)}
                          {alert.resolved_by ? ` by ${alert.resolved_by}` : ""}
                          {alert.resolved_notes ? ` — ${alert.resolved_notes}` : ""}
                        </p>
                      )}
                    </div>
                  </div>
                  {!resolved && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => openResolve(alert)}
                      disabled={resolveMutation.isPending}
                    >
                      Resolve
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Resolve dialog with optional notes */}
      <Dialog open={!!pendingResolve} onOpenChange={(o) => { if (!o) setPendingResolve(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Resolve attendance alert</DialogTitle>
          </DialogHeader>
          {pendingResolve && (
            <p className="text-sm text-muted-foreground">{pendingResolve.title}</p>
          )}
          <div>
            <Label className="text-xs text-muted-foreground">Notes (optional)</Label>
            <Textarea
              value={resolveNotes}
              onChange={(e) => setResolveNotes(e.target.value)}
              placeholder="How was this handled? (e.g. coverage arranged, spoke with caregiver)"
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingResolve(null)}>Cancel</Button>
            <Button
              onClick={() => resolveMutation.mutate({ id: pendingResolve.id, notes: resolveNotes })}
              disabled={resolveMutation.isPending}
            >
              {resolveMutation.isPending ? "Resolving…" : "Mark resolved"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

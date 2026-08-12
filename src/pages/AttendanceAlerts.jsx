import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  AlertCircle, AlertTriangle, Info, CheckCircle2, PhoneOff, UserX, Clock,
  ExternalLink, MailWarning, Banknote, CalendarClock,
} from "lucide-react";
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
  fetchNoticeDetails,
  resolveAttendanceAlert,
  attendanceAlertVisible,
  useAttendanceAlertScope,
  ATTENDANCE_ALERT_TYPES,
} from "@/lib/attendanceAlertsData";
import { splitAlertSections, sortNotices } from "@/lib/attendanceAlertSections";
import { useCoverageAlertEmails } from "@/lib/useCoverageAlertEmails";
import { formatNotice, formatNoticeDates } from "@/lib/unavailability";

const TZ = "America/Los_Angeles";

// Per-alert_type visual treatment; falls back to a neutral row for unknown types.
const TYPE_STYLE = {
  no_call_no_show: { icon: PhoneOff, badge: "bg-red-600 text-white" },
  caregiver_absent: { icon: UserX, badge: "bg-red-100 text-red-700" },
  caregiver_late: { icon: Clock, badge: "bg-yellow-100 text-yellow-800" },
  link_send_failure: { icon: MailWarning, badge: "bg-red-600 text-white" },
  unavailability_notice: { icon: CalendarClock, badge: "bg-slate-200 text-slate-700" },
  ach_enrollment_gap: { icon: Banknote, badge: "bg-slate-200 text-slate-700" },
};

const SEVERITY_STYLE = {
  critical: { icon: AlertCircle, badge: "bg-red-100 text-red-700" },
  warning: { icon: AlertTriangle, badge: "bg-yellow-100 text-yellow-700" },
  info: { icon: Info, badge: "bg-blue-100 text-blue-700" },
};

// Display labels for the types that reach this page but are not in
// ATTENDANCE_ALERT_TYPES (which only names the three the attendance trigger
// writes). Anything absent from both still renders via the generic fallback.
const EXTRA_TYPE_LABELS = {
  link_send_failure: "Links Not Sending",
  unavailability_notice: "Unavailability Notice",
  ach_enrollment_gap: "ACH Enrollment Gap",
};

function typeLabel(alert) {
  return (
    ATTENDANCE_ALERT_TYPES[alert.alert_type]?.label ||
    EXTRA_TYPE_LABELS[alert.alert_type] ||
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

// ── One alert row ───────────────────────────────────────────────────────────
// Defined at module scope, NOT inside the page: a component declared inside
// another component is a new type on every render, so React unmounts and
// remounts every row whenever the page re-renders (and this page re-renders on
// every refetch). `meta` is the extra line a notice row carries — the dates and
// the notice period. `muted` is the quieter treatment the non-coverage sections
// use.
function AlertRow({ alert, meta, muted, homeName, onResolve, resolving }) {
  const ts = TYPE_STYLE[alert.alert_type] || { icon: AlertTriangle, badge: "bg-slate-200 text-slate-700" };
  const sev = SEVERITY_STYLE[alert.severity] || SEVERITY_STYLE.info;
  const TypeIcon = ts.icon;
  const resolved = !!alert.resolved_at;
  return (
    <Card className={`${resolved ? "opacity-70" : ""} ${muted ? "border-slate-200 bg-slate-50/60 dark:bg-slate-900/30" : ""}`}>
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-1 gap-3">
          <TypeIcon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={muted ? "font-medium text-foreground" : "font-semibold text-foreground"}>
                {alert.title}
              </span>
              <Badge className={`border-0 text-xs ${ts.badge}`}>{typeLabel(alert)}</Badge>
              <Badge className={`border-0 text-xs ${sev.badge}`}>{alert.severity}</Badge>
              {resolved && (
                <Badge className="border-0 bg-emerald-100 text-xs text-emerald-700">Resolved</Badge>
              )}
            </div>
            {meta}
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
            onClick={() => onResolve(alert)}
            disabled={resolving}
          >
            Resolve
          </Button>
        )}
      </CardContent>
    </Card>
  );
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

  // Email the Team Leads on fresh coverage alerts. Sends at most once per alert
  // (row-level compare-and-swap — see lib/attendanceAlertEmails.js) and NEVER on
  // an unavailability_notice. Runs on the unfiltered set: whether a home is
  // uncovered does not depend on who happens to be looking at the page.
  useCoverageAlertEmails(rawAlerts, { enabled: scope.isReady && !includeResolved });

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

  const sections = useMemo(() => splitAlertSections(filtered), [filtered]);

  // Notice start dates, read from the time_off rows the notice alerts point at.
  // system_alert has no date column, so the ordering this section exists for
  // cannot come from the alert row itself — see fetchNoticeDetails.
  const noticeIds = useMemo(
    () => sections.notice.map((a) => a.id).sort().join(","),
    [sections.notice],
  );
  const { data: noticeDetails = {} } = useQuery({
    queryKey: ["attendance-alert-notice-dates", noticeIds],
    queryFn: () => fetchNoticeDetails(sections.notice),
    enabled: sections.notice.length > 0,
    staleTime: 60 * 1000,
  });

  // Soonest start date first. A notice for Aug 14 outranks one for Sep 21 no
  // matter which arrived first — the opposite of the old triggered_at ordering.
  const notices = useMemo(() => {
    const startsOnById = {};
    Object.entries(noticeDetails).forEach(([id, d]) => { startsOnById[id] = d?.startsOn || null; });
    return sortNotices(sections.notice, startsOnById);
  }, [sections.notice, noticeDetails]);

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

  // Props every row needs, gathered once.
  const rowProps = {
    homeName,
    onResolve: openResolve,
    resolving: resolveMutation.isPending,
  };

  return (
    <div>
      <PageHeader
        title="Attendance Alerts"
        description={
          includeResolved
            ? "Coverage emergencies and unavailability notices — including resolved."
            : "Coverage emergencies first, then unavailability notices. All times Pacific."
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
      ) : (
        <div className="space-y-10">
          {/* ── NEEDS COVERAGE NOW ────────────────────────────────────────────
              Renders FIRST and ALWAYS, empty or not. "No coverage issues right
              now" is a fact somebody needs to read; a section that vanishes
              when clear makes the reader guess whether it is clear or broken.  */}
          <section>
            <div className="mb-3 flex items-center gap-2 border-b-2 border-red-200 pb-2">
              <AlertCircle className="h-6 w-6 text-red-600" />
              <h2 className="text-xl font-bold text-foreground">Needs coverage now</h2>
              {sections.urgent.length > 0 && (
                <Badge className="border-0 bg-red-600 text-xs text-white">{sections.urgent.length}</Badge>
              )}
            </div>
            <p className="mb-3 text-sm text-muted-foreground">
              A home may be uncovered today. Someone has to act on these now.
            </p>
            {sections.urgent.length === 0 ? (
              <Card className="border-emerald-200 bg-emerald-50">
                <CardContent className="flex items-center gap-3 p-5">
                  <CheckCircle2 className="h-8 w-8 shrink-0 text-emerald-500" />
                  <div>
                    <p className="text-sm font-semibold text-emerald-800">No coverage issues right now.</p>
                    <p className="text-xs text-emerald-700">
                      No no-shows, absences, late arrivals or link failures are open
                      {homeFilter !== "all" || severityFilter !== "all" ? " for the current filters." : "."}
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-2">
                {sections.urgent.map((alert) => (
                  <AlertRow key={alert.id} alert={alert} {...rowProps} />
                ))}
              </div>
            )}
          </section>

          {/* ── UNAVAILABILITY NOTICES ────────────────────────────────────────
              Quieter on purpose. These need a decision, not a scramble.       */}
          <section>
            <div className="mb-3 flex items-center gap-2 border-b border-slate-200 pb-2">
              <CalendarClock className="h-5 w-5 text-slate-500" />
              <h2 className="text-lg font-semibold text-muted-foreground">Unavailability notices</h2>
              {notices.length > 0 && (
                <Badge className="border-0 bg-slate-200 text-xs text-slate-700">{notices.length}</Badge>
              )}
            </div>
            <p className="mb-3 text-sm text-muted-foreground">
              Caregivers have told us about upcoming days, soonest first. Acknowledge or flag a
              conflict on{" "}
              <Link to="/unavailability" className="text-primary hover:underline">/unavailability</Link>{" "}
              and the alert clears itself.
            </p>
            {notices.length === 0 ? (
              <p className="rounded-md border border-dashed border-slate-200 p-4 text-sm text-muted-foreground">
                No open unavailability notices.
              </p>
            ) : (
              <div className="space-y-2">
                {notices.map((alert) => {
                  const d = noticeDetails[alert.id];
                  return (
                    <AlertRow
                      key={alert.id}
                      alert={alert}
                      muted
                      {...rowProps}
                      meta={
                        d?.startsOn ? (
                          <p className="mt-1 text-sm font-medium text-foreground">
                            {formatNoticeDates(d.startsOn, d.endsOn)}
                            <span className={`ml-2 text-xs font-normal ${d.shortNotice ? "text-amber-700" : "text-muted-foreground"}`}>
                              {formatNotice(d.noticeDays)}
                            </span>
                          </p>
                        ) : null
                      }
                    />
                  );
                })}
              </div>
            )}
          </section>

          {/* ── ACH ENROLLMENT ────────────────────────────────────────────────
              Payroll hygiene. Real, but it is not coverage — so it sits under
              both sections above and only appears when there is something.    */}
          {sections.payroll.length > 0 && (
            <section>
              <div className="mb-3 flex items-center gap-2 border-b border-slate-200 pb-2">
                <Banknote className="h-5 w-5 text-slate-500" />
                <h2 className="text-lg font-semibold text-muted-foreground">ACH enrollment gaps</h2>
                <Badge className="border-0 bg-slate-200 text-xs text-slate-700">{sections.payroll.length}</Badge>
              </div>
              <div className="space-y-2">
                {sections.payroll.map((alert) => (
                  <AlertRow key={alert.id} alert={alert} muted {...rowProps} />
                ))}
              </div>
            </section>
          )}

          {/* Anything this page has never seen. It renders rather than
              disappearing — a new workforce alert_type must never be silently
              dropped just because this file predates it. */}
          {sections.other.length > 0 && (
            <section>
              <div className="mb-3 flex items-center gap-2 border-b border-slate-200 pb-2">
                <AlertTriangle className="h-5 w-5 text-slate-500" />
                <h2 className="text-lg font-semibold text-muted-foreground">Other workforce alerts</h2>
                <Badge className="border-0 bg-slate-200 text-xs text-slate-700">{sections.other.length}</Badge>
              </div>
              <div className="space-y-2">
                {sections.other.map((alert) => (
                  <AlertRow key={alert.id} alert={alert} muted {...rowProps} />
                ))}
              </div>
            </section>
          )}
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

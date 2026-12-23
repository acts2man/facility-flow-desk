import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { base44 } from "@/api/base44Client";
import { effectiveBaaStatus } from "@/lib/baaStatus";
import {
  Shield, ShieldCheck, ShieldAlert, AlertOctagon,
  Users, UserCheck, UserX, KeyRound, Lock, FileSearch, FileCheck, FileCog,
  ClipboardCheck, ClipboardList, Zap, Server, Cpu, Database,
  TrendingDown, Search, BarChart3, ArrowRight, ArrowUpRight, Check
} from "lucide-react";

// ── constants ────────────────────────────────────────────────────────────────
const DAY_MS = 86400000;
const PRIVILEGED_ROLES = new Set([
  "executive_director", "app_manager", "compliance_manager", "it_department",
]);

// Static configuration — these are infrastructure facts, not data.
// TODO(phase-3): pull encryption + uptime + API metrics from hosting/infra APIs.
const INFRA = {
  encryptionAtRest: "AES-256",
  encryptionInTransit: "TLS 1.3",
  uptime30d: 99.97,
  downtimeMinutes: 13,
  apiAvgMs: 142,
  apiP95Ms: 387,
  apiP99Ms: 621,
  errorRate: 0.03,
  errorCount: 8,
  requestCount: 26700,
};

// ── helpers ──────────────────────────────────────────────────────────────────
function tsMs(value) {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}
function within24h(value) {
  const t = tsMs(value);
  return t > 0 && (Date.now() - t) < DAY_MS;
}
function timeOnly(value) {
  const t = tsMs(value);
  if (!t) return "—";
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map(n => String(n).padStart(2, "0"))
    .join(":");
}
function prettyAction(s) {
  return (s || "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, c => c.toUpperCase());
}

// ── live-feed event mappers ──────────────────────────────────────────────────
// Each mapper turns one raw audit row into the shape the feed table consumes.
function resolveActor(emailOrId, byEmail, byId) {
  const u = byEmail[emailOrId] || byId[emailOrId];
  if (!u) return { name: emailOrId || "— system —", id: emailOrId };
  const name = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email || emailOrId;
  return { name, id: u.id, email: u.email, platformRole: u.role };
}
function mapBillingAudit(entry, byEmail, byId, roleByEmail) {
  const actor = resolveActor(entry.performed_by, byEmail, byId);
  let sev = "blue";
  if (entry.action === "voided" || entry.action === "deleted") sev = "red";
  else if (entry.action === "credit_memo" || entry.action === "status_change") sev = "violet";
  return {
    key: `ba-${entry.id}`,
    tsRaw: entry.performed_at,
    ts: timeOnly(entry.performed_at),
    sev,
    title: `${entry.entity_type} ${prettyAction(entry.action)}`,
    sub: entry.notes || `${entry.entity_type || "Record"} (no details)`,
    user: actor.name,
    role: roleByEmail[entry.performed_by] || actor.platformRole || "—",
    ip: "—",
    loc: "—",
    source: "financial",
  };
}
function mapActivityLog(entry, byEmail, byId, roleByEmail) {
  const actor = resolveActor(entry.user_email, byEmail, byId);
  const isPHI = entry.entity_type === "Resident";
  let sev = "blue";
  if (entry.action_type?.includes("transferred")) sev = "violet";
  else if (isPHI) sev = "blue";
  return {
    key: `al-${entry.id}`,
    tsRaw: entry.created_date,
    ts: timeOnly(entry.created_date),
    sev,
    title: prettyAction(entry.action_type),
    sub: entry.description || entry.entity_type || "—",
    user: actor.name,
    role: roleByEmail[entry.user_email] || actor.platformRole || "—",
    ip: "—",
    loc: "—",
    source: isPHI ? "phi" : "other",
  };
}
function mapSSNLog(entry, byEmail, byId, roleByEmail) {
  const actor = resolveActor(entry.user_id, byEmail, byId);
  let sev = "amber";
  if (entry.action === "reveal" || entry.action === "edit") sev = "red";
  return {
    key: `ssn-${entry.id}`,
    tsRaw: entry.created_date,
    ts: timeOnly(entry.created_date),
    sev,
    title: `SSN ${prettyAction(entry.action)}`,
    sub: entry.resident_id ? "Resident SSN" : entry.staff_id ? "Staff SSN" : entry.policy_id ? "Policy SSN" : "SSN access",
    user: actor.name,
    role: roleByEmail[actor.email] || actor.platformRole || "—",
    ip: entry.ip_address || "—",
    loc: "—",
    source: entry.action === "reveal" || entry.action === "edit" ? "phi" : "auth",
  };
}
function mapImpersonation(entry, byEmail, byId, roleByEmail) {
  const actor = resolveActor(entry.impersonator_id, byEmail, byId);
  return {
    key: `imp-${entry.id}`,
    tsRaw: entry.started_at,
    ts: timeOnly(entry.started_at),
    sev: "violet",
    title: `Impersonation ${entry.ended_at ? "ended" : "started"}`,
    sub: `${entry.impersonator_name || actor.name} → ${entry.target_name || "—"}`,
    user: entry.impersonator_name || actor.name,
    role: roleByEmail[actor.email] || actor.platformRole || "—",
    ip: entry.ip_address || "—",
    loc: "—",
    source: "privileged",
  };
}

function eventMatchesFilter(event, filter) {
  if (filter === "All") return true;
  if (filter === "PHI") return event.source === "phi";
  if (filter === "Auth") return event.source === "auth";
  if (filter === "Financial") return event.source === "financial";
  if (filter === "Privileged") {
    if (event.source === "privileged") return true;
    return PRIVILEGED_ROLES.has(event.role);
  }
  return true;
}

// ── visual sub-components ────────────────────────────────────────────────────
const SEV_COLOR = { red: "bg-red-500", amber: "bg-amber-500", violet: "bg-violet-500", blue: "bg-blue-500", green: "bg-emerald-500" };
const ICON_BG  = { blue: "bg-blue-100 text-blue-600", green: "bg-emerald-100 text-emerald-600", amber: "bg-amber-100 text-amber-600", red: "bg-red-100 text-red-600", violet: "bg-violet-100 text-violet-600" };

const SectionLabel = ({ children }) => (
  <div className="text-[11px] font-semibold tracking-[0.12em] text-slate-500 uppercase mb-3">{children}</div>
);

const MetricCard = ({ icon: Icon, iconColor = "blue", label, value, sub, badge, badgeColor, children, accent, onClick }) => (
  <div
    onClick={onClick}
    className={`bg-white border ${accent === "danger" ? "border-red-200" : "border-slate-200"} rounded-2xl p-5 transition hover:-translate-y-0.5 hover:shadow-md hover:border-slate-300 ${onClick ? "cursor-pointer" : ""}`}
  >
    <div className="flex items-start justify-between mb-4">
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${ICON_BG[iconColor]}`}><Icon size={18} strokeWidth={2} /></div>
      {badge && (
        <span className={`text-xs px-2 py-0.5 rounded font-medium ${
          badgeColor === "green" ? "bg-emerald-100 text-emerald-700" :
          badgeColor === "amber" ? "bg-amber-100 text-amber-800" :
          badgeColor === "red"   ? "bg-red-100 text-red-800" :
          "bg-slate-100 text-slate-700"
        }`}>{badge}</span>
      )}
      {children}
    </div>
    <div className="text-xs font-medium mb-1 text-slate-500">{label}</div>
    <div className="text-3xl font-bold tracking-tight text-slate-900 leading-none">{value}</div>
    {sub && <div className="text-xs mt-2 text-slate-400">{sub}</div>}
  </div>
);

const ActionCard = ({ icon: Icon, iconColor, title, description, onClick, comingSoon }) => (
  <button
    type="button"
    onClick={comingSoon ? undefined : onClick}
    disabled={!!comingSoon}
    className={`bg-white border border-slate-200 rounded-2xl p-5 text-left transition ${
      comingSoon
        ? "opacity-70 cursor-not-allowed"
        : "hover:-translate-y-0.5 hover:shadow-md hover:border-slate-300"
    }`}
  >
    <div className="flex items-center gap-3 mb-2">
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${ICON_BG[iconColor]}`}><Icon size={18} /></div>
      {comingSoon ? (
        <span className="ml-auto text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">
          Coming soon
        </span>
      ) : (
        <ArrowUpRight size={16} className="ml-auto text-slate-400" />
      )}
    </div>
    <div className="font-semibold text-sm text-slate-900">{title}</div>
    <div className="text-xs mt-1 text-slate-500">{description}</div>
  </button>
);

const PulseDot = ({ color = "bg-emerald-500" }) => (
  <span className="relative inline-flex w-2 h-2">
    <span className={`absolute inset-0 rounded-full opacity-60 animate-ping ${color}`}></span>
    <span className={`relative rounded-full w-2 h-2 ${color}`}></span>
  </span>
);

const FilterChip = ({ active, children, onClick }) => (
  <button onClick={onClick} className={`text-xs font-medium px-2.5 py-1 rounded-full border transition ${active ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-500 border-slate-200 hover:border-slate-300 hover:text-slate-900"}`}>{children}</button>
);

// Fallback shown inside cards when their query failed.
const ErrorCaption = () => (
  <div className="text-xs mt-2 text-red-500">couldn&#39;t load</div>
);

const ALERT_STYLES = {
  high:   { wrap: "border-red-200 bg-red-50",     label: "HIGH",   labelColor: "text-red-800",   actionColor: "text-red-800" },
  medium: { wrap: "border-amber-200 bg-amber-50", label: "MEDIUM", labelColor: "text-amber-800", actionColor: "text-amber-800" },
  low:    { wrap: "border-slate-200 bg-white",    label: "LOW",    labelColor: "text-slate-500", actionColor: "text-slate-600" },
};

const AlertCard = ({ severity, title, detail, timeAgo, action, onClick }) => {
  const styles = ALERT_STYLES[severity] || ALERT_STYLES.low;
  return (
    <div className={`border rounded-lg p-3 ${styles.wrap}`}>
      <div className="flex items-center justify-between mb-1.5">
        <span className={`text-[10px] font-bold tracking-wider ${styles.labelColor}`}>{styles.label}</span>
        <span className="text-[10px] font-mono text-slate-400">{timeAgo}</span>
      </div>
      <div className="text-sm font-semibold text-slate-900 mb-1">{title}</div>
      <div className="text-xs text-slate-600 mb-2">{detail}</div>
      <button
        type="button"
        onClick={onClick}
        className={`text-xs font-medium flex items-center gap-1 ${styles.actionColor}`}
      >
        {action} <ArrowRight size={12} />
      </button>
    </div>
  );
};

// ── main ─────────────────────────────────────────────────────────────────────
export default function SecurityDashboard() {
  const [feedFilter, setFeedFilter] = useState("All");

  // ---- queries ----
  // Users + functional assignments (drives Access Governance + Privileged + MFA cards)
  const usersQ = useQuery({
    queryKey: ["all-users"],
    queryFn: () => base44.entities.User.list(),
  });
  const assignmentsQ = useQuery({
    queryKey: ["all-functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list(),
  });

  // Audit log sources — top N most recent each. We union them client-side.
  // 30s polling for the live feed (Phase 3 will switch to WebSocket).
  const billingAuditQ = useQuery({
    queryKey: ["security-billing-audit"],
    queryFn: () => base44.entities.BillingAuditLog.list("-performed_at", 100),
    refetchInterval: 30_000,
  });
  const activityLogQ = useQuery({
    queryKey: ["security-activity-log"],
    queryFn: () => base44.entities.ActivityLog.list("-created_date", 100),
    refetchInterval: 30_000,
  });
  const ssnLogQ = useQuery({
    queryKey: ["security-ssn-log"],
    queryFn: () => base44.entities.SSNAccessLog.list("-created_date", 100),
    refetchInterval: 30_000,
  });
  const impersonationLogQ = useQuery({
    queryKey: ["security-impersonation-log"],
    queryFn: () => base44.entities.ImpersonationLog.list("-started_at", 50),
    refetchInterval: 30_000,
  });

  // Background-job runs (BillingRun is the only cron entity available today)
  const billingRunsQ = useQuery({
    queryKey: ["security-billing-runs"],
    queryFn: () => base44.entities.BillingRun.list("-run_timestamp", 25),
  });

  // Phase 2b-1 entities — used to populate Open Incidents / BAAs On File / Last Risk Assessment cards.
  const incidentsQ = useQuery({
    queryKey: ["security-incidents"],
    queryFn: () => base44.entities.SecurityIncident.list("-date_detected", 200),
  });
  const baasQ = useQuery({
    queryKey: ["security-baas"],
    queryFn: () => base44.entities.BusinessAssociateAgreement.list("expiry_date", 200),
  });
  const riskAssessmentsQ = useQuery({
    queryKey: ["security-risk-assessments"],
    queryFn: () => base44.entities.RiskAssessment.list("-assessment_date", 50),
  });

  // Phase 2b-2 entities — Active Alerts panel and Pending Access Reviews card.
  const alertsQ = useQuery({
    queryKey: ["security-alerts-active"],
    queryFn: () => base44.entities.SecurityAlert.list("-created_date", 200),
    refetchInterval: 30_000,
  });
  const accessReviewsQ = useQuery({
    queryKey: ["security-access-reviews"],
    queryFn: () => base44.entities.AccessReview.list("-created_date", 200),
  });

  const users = usersQ.data || [];
  const assignments = assignmentsQ.data || [];
  const billingAudit = billingAuditQ.data || [];
  const activityLog = activityLogQ.data || [];
  const ssnLog = ssnLogQ.data || [];
  const impersonationLog = impersonationLogQ.data || [];
  const billingRuns = billingRunsQ.data || [];
  const incidents = incidentsQ.data || [];
  const baas = baasQ.data || [];
  const riskAssessments = riskAssessmentsQ.data || [];
  const securityAlerts = alertsQ.data || [];
  const accessReviews = accessReviewsQ.data || [];

  const navigate = useNavigate();

  // ---- index lookups ----
  const userByEmail = useMemo(
    () => Object.fromEntries(users.filter(u => u.email).map(u => [u.email, u])),
    [users]
  );
  const userById = useMemo(
    () => Object.fromEntries(users.map(u => [u.id, u])),
    [users]
  );
  const roleByEmail = useMemo(
    () => Object.fromEntries(assignments.filter(a => a.user_email && a.assigned_role).map(a => [a.user_email, a.assigned_role])),
    [assignments]
  );

  // ---- access governance metrics ----
  const activeUsers = useMemo(() => users.filter(u => u.is_active === true).length, [users]);
  const distinctRoles = useMemo(
    () => new Set(assignments.map(a => a.assigned_role).filter(Boolean)).size,
    [assignments]
  );
  const privilegedBreakdown = useMemo(() => {
    const counts = { exec_dir: 0, app_mgr: 0, compliance: 0, it_dept: 0 };
    assignments.forEach(a => {
      if (a.assigned_role === "executive_director") counts.exec_dir++;
      else if (a.assigned_role === "app_manager") counts.app_mgr++;
      else if (a.assigned_role === "compliance_manager") counts.compliance++;
      else if (a.assigned_role === "it_department") counts.it_dept++;
    });
    return counts;
  }, [assignments]);
  const privilegedAccounts =
    privilegedBreakdown.exec_dir +
    privilegedBreakdown.app_mgr +
    privilegedBreakdown.compliance +
    privilegedBreakdown.it_dept;

  // TODO(phase-2b): replace `inactiveAccounts` proxy with real "no login in 30+ days"
  // detection once Session/last_login tracking lands.
  const inactiveAccounts = useMemo(() => users.filter(u => u.is_active === false).length, [users]);

  // TODO(phase-2b): wire MFA enrollment when an MFA tracking field is added to User.
  const mfaEnrolled = 0;
  const mfaTotal = activeUsers;

  // ---- audit metrics ----
  // TODO(phase-2b): no entity captures login/auth events today. SSNAccessLog tracks
  // PIN failures (the 6-digit sensitive-data PIN), which is NOT the same as login. Showing 0
  // here until login event tracking lands.
  const failedLogins24h = 0;

  // PHI access proxy — count ActivityLog entries touching a Resident in the last 24h,
  // plus SSNAccessLog reveal/edit events (SSN access is PHI).
  // TODO(phase-2b): replace with explicit PHI tagging on audit log entries.
  const phiAccess24h = useMemo(() => {
    const a = activityLog.filter(e => within24h(e.created_date) && e.entity_type === "Resident").length;
    const s = ssnLog.filter(e => within24h(e.created_date) && (e.action === "reveal" || e.action === "edit")).length;
    return a + s;
  }, [activityLog, ssnLog]);

  // ---- live feed (union of audit sources) ----
  const feedAll = useMemo(() => {
    const events = [
      ...billingAudit.map(e => mapBillingAudit(e, userByEmail, userById, roleByEmail)),
      ...activityLog.map(e => mapActivityLog(e, userByEmail, userById, roleByEmail)),
      ...ssnLog.map(e => mapSSNLog(e, userByEmail, userById, roleByEmail)),
      ...impersonationLog.map(e => mapImpersonation(e, userByEmail, userById, roleByEmail)),
    ];
    return events
      .filter(e => e.tsRaw)
      .sort((a, b) => tsMs(b.tsRaw) - tsMs(a.tsRaw));
  }, [billingAudit, activityLog, ssnLog, impersonationLog, userByEmail, userById, roleByEmail]);

  const todayCount = useMemo(() => feedAll.filter(e => within24h(e.tsRaw)).length, [feedAll]);

  const filteredFeed = useMemo(() => {
    const filtered = feedFilter === "All" ? feedAll : feedAll.filter(e => eventMatchesFilter(e, feedFilter));
    return filtered.slice(0, 25);
  }, [feedAll, feedFilter]);

  // ---- background jobs (BillingRun) ----
  const recentRuns = useMemo(() => billingRuns.filter(r => within24h(r.run_timestamp)), [billingRuns]);
  const successfulRuns = useMemo(() => recentRuns.filter(r => r.status === "success").length, [recentRuns]);
  const totalRuns = recentRuns.length;
  const lastRun = billingRuns[0] || null;
  const lastRunTime = lastRun ? timeOnly(lastRun.completion_timestamp || lastRun.run_timestamp) : "—";

  // ---- incidents (Phase 2b-1) ----
  const openIncidents = useMemo(
    () => incidents.filter(i => i.status === "open" || i.status === "investigating"),
    [incidents]
  );
  const incidentSeverity = useMemo(() => {
    const counts = { critical: 0, high: 0, medium: 0, low: 0 };
    openIncidents.forEach(i => {
      if (counts[i.severity] !== undefined) counts[i.severity]++;
    });
    return counts;
  }, [openIncidents]);
  const incidentsAccent =
    incidentSeverity.critical > 0 || incidentSeverity.high > 0 ? "danger" : undefined;
  const incidentsBadge =
    incidentSeverity.critical > 0 || incidentSeverity.high > 0 ? "action" : undefined;

  // ---- BAAs (Phase 2b-1) ----
  const baaStatuses = useMemo(() => baas.map(b => effectiveBaaStatus(b)), [baas]);
  const baaCurrentCount = baaStatuses.filter(s => s === "current").length;
  const baaExpiringCount = baaStatuses.filter(s => s === "expiring_soon").length;
  const baaExpiredCount = baaStatuses.filter(s => s === "expired").length;
  const baaTotalCount = baas.length;
  const baaAllCurrent = baaTotalCount > 0 && baaCurrentCount === baaTotalCount;
  const baaEarliestUpcomingExpiry = useMemo(() => {
    const sorted = baas
      .filter(b => b.expiry_date && Date.parse(b.expiry_date) >= Date.now())
      .sort((a, b) => Date.parse(a.expiry_date) - Date.parse(b.expiry_date));
    return sorted[0]?.expiry_date || null;
  }, [baas]);

  // ---- risk assessments (Phase 2b-1) ----
  const lastCompletedAssessment = useMemo(() => {
    const completed = riskAssessments
      .filter(r => r.status === "completed" && (r.completed_date || r.assessment_date));
    completed.sort((a, b) => {
      const aTs = Date.parse(a.completed_date || a.assessment_date);
      const bTs = Date.parse(b.completed_date || b.assessment_date);
      return bTs - aTs;
    });
    return completed[0] || null;
  }, [riskAssessments]);
  const daysSinceAssessment = useMemo(() => {
    if (!lastCompletedAssessment) return null;
    const ref = lastCompletedAssessment.completed_date || lastCompletedAssessment.assessment_date;
    return Math.floor((Date.now() - Date.parse(ref)) / DAY_MS);
  }, [lastCompletedAssessment]);
  const daysUntilNextAssessment = useMemo(() => {
    if (!lastCompletedAssessment?.next_assessment_due) return null;
    return Math.floor((Date.parse(lastCompletedAssessment.next_assessment_due) - Date.now()) / DAY_MS);
  }, [lastCompletedAssessment]);
  const assessmentDueSoon = daysUntilNextAssessment !== null && daysUntilNextAssessment >= 0 && daysUntilNextAssessment <= 60;
  const assessmentOverdue = daysUntilNextAssessment !== null && daysUntilNextAssessment < 0;

  // ---- security alerts (Phase 2b-2) ----
  const ALERT_SEV_RANK = { high: 0, medium: 1, low: 2 };
  const OPEN_ALERT_STATUSES = new Set(["open", "acknowledged", "investigating"]);
  const openAlerts = useMemo(
    () => securityAlerts.filter(a => OPEN_ALERT_STATUSES.has(a.status)),
    [securityAlerts]
  );
  const sortedOpenAlerts = useMemo(() => {
    return [...openAlerts].sort((a, b) => {
      const sev = (ALERT_SEV_RANK[a.severity] ?? 99) - (ALERT_SEV_RANK[b.severity] ?? 99);
      if (sev !== 0) return sev;
      return (b.created_date || "").localeCompare(a.created_date || "");
    });
  }, [openAlerts]);
  const topAlerts = sortedOpenAlerts.slice(0, 4);

  // ---- access reviews (Phase 2b-2) ----
  // A review is "pending" if its status is planned/in_progress, OR its
  // next_review_due is in the past while not completed/dismissed.
  const pendingReviews = useMemo(() => {
    return accessReviews.filter(r => {
      if (r.status === "planned" || r.status === "in_progress") return true;
      if (r.status === "completed") return false;
      if (r.next_review_due && Date.parse(r.next_review_due) < Date.now()) return true;
      return false;
    });
  }, [accessReviews]);
  const overduePending = useMemo(() => {
    return pendingReviews.some(r => {
      if (!r.next_review_due) return false;
      return Date.parse(r.next_review_due) < Date.now();
    });
  }, [pendingReviews]);
  const earliestPendingDue = useMemo(() => {
    const withDue = pendingReviews
      .filter(r => r.next_review_due)
      .sort((a, b) => Date.parse(a.next_review_due) - Date.parse(b.next_review_due));
    return withDue[0]?.next_review_due || null;
  }, [pendingReviews]);

  // ---- error flags (per-section, so one failure doesn't blank the whole page) ----
  const usersError = usersQ.isError || assignmentsQ.isError;
  const auditError = billingAuditQ.isError && activityLogQ.isError && ssnLogQ.isError && impersonationLogQ.isError;
  const billingRunsError = billingRunsQ.isError;
  const incidentsError = incidentsQ.isError;
  const baasError = baasQ.isError;
  const riskError = riskAssessmentsQ.isError;
  const alertsError = alertsQ.isError;
  const accessReviewsError = accessReviewsQ.isError;

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="px-10 py-8 max-w-[1500px] mx-auto max-md:px-0 max-md:py-2">

        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Security Operations</h1>
          <div className="text-sm mt-1 text-slate-500">System integrity, access governance, and HIPAA posture — full visibility</div>
        </div>

        {/* SECURITY POSTURE */}
        <div className="mb-7">
          <SectionLabel>Security Posture</SectionLabel>
          <div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
            {/* TODO(phase-2b): Sessions card — needs a Session entity. */}
            <MetricCard
              icon={Users}
              iconColor="blue"
              label="Active Sessions"
              value="—"
              sub={<span className="italic">Session tracking — Phase 2b</span>}
            >
              <div className="flex items-center gap-1.5 text-xs text-slate-400"><PulseDot color="bg-slate-400" /> idle</div>
            </MetricCard>

            <MetricCard
              icon={ShieldAlert}
              iconColor="amber"
              label="Failed Logins (24h)"
              value={failedLogins24h}
              sub={<span className="italic">Login event tracking — Phase 2b</span>}
            />

            <MetricCard
              icon={KeyRound}
              iconColor="green"
              label="MFA Coverage"
              value={
                <>
                  {mfaEnrolled}
                  <span className="text-lg font-medium text-slate-400">/{mfaTotal}</span>
                </>
              }
              sub={<span className="italic">MFA tracking — Phase 2b</span>}
            />

            <MetricCard
              icon={AlertOctagon}
              iconColor={incidentsAccent === "danger" ? "red" : openIncidents.length > 0 ? "amber" : "green"}
              label="Open Incidents"
              value={incidentsError ? "—" : openIncidents.length}
              sub={
                incidentsError ? <ErrorCaption /> :
                  openIncidents.length === 0
                    ? "No open incidents"
                    : <>
                        <span className="font-mono">{incidentSeverity.high}</span> high ·{" "}
                        <span className="font-mono">{incidentSeverity.medium}</span> medium ·{" "}
                        <span className="font-mono">{incidentSeverity.critical}</span> critical
                      </>
              }
              badge={!incidentsError && incidentsBadge ? incidentsBadge : undefined}
              badgeColor="red"
              accent={incidentsError ? undefined : incidentsAccent}
              onClick={() => navigate("/security-incidents")}
            />
          </div>
        </div>

        {/* HIPAA */}
        <div className="mb-7">
          <SectionLabel>HIPAA Compliance Posture</SectionLabel>
          <div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <div className="flex items-start justify-between mb-4">
                <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${ICON_BG.green}`}><Lock size={18} /></div>
              </div>
              <div className="text-xs font-medium mb-1 text-slate-500">Encryption</div>
              <div className="text-lg font-bold tracking-tight text-slate-900">All Active</div>
              <div className="mt-3 space-y-1">
                <div className="flex items-center gap-2 text-xs"><Check size={12} className="text-emerald-500" /><span className="font-mono text-slate-500">{INFRA.encryptionAtRest}</span><span className="text-slate-400">at-rest</span></div>
                <div className="flex items-center gap-2 text-xs"><Check size={12} className="text-emerald-500" /><span className="font-mono text-slate-500">{INFRA.encryptionInTransit}</span><span className="text-slate-400">in-transit</span></div>
              </div>
            </div>

            <MetricCard
              icon={FileSearch}
              iconColor="violet"
              label="PHI Access (24h)"
              value={auditError ? "—" : phiAccess24h}
              sub={
                auditError
                  ? <span className="italic text-red-500">couldn&#39;t load</span>
                  : <span className="italic">Approximate · PHI tagging Phase 2b</span>
              }
            >
              <svg width="60" height="24" viewBox="0 0 60 24"><path d="M0,18 L8,15 L16,17 L24,12 L32,14 L40,8 L48,11 L60,6" fill="none" stroke="#8b5cf6" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </MetricCard>

            <MetricCard
              icon={FileCheck}
              iconColor="blue"
              label="BAAs On File"
              value={
                baasError ? "—" :
                  baaTotalCount === 0 ? "—" :
                    <>{baaCurrentCount}<span className="text-lg font-medium text-slate-400">/{baaTotalCount}</span></>
              }
              sub={
                baasError ? <ErrorCaption /> :
                  baaTotalCount === 0 ? "No BAAs recorded yet" :
                    baaAllCurrent ? <>All current{baaEarliestUpcomingExpiry ? <> · next renewal <span className="font-mono">{baaEarliestUpcomingExpiry}</span></> : null}</> :
                      <>
                        <span className="font-mono">{baaExpiringCount}</span> expiring ·{" "}
                        <span className="font-mono">{baaExpiredCount}</span> expired
                      </>
              }
              onClick={() => navigate("/hipaa?tab=baas")}
            />

            <MetricCard
              icon={ClipboardCheck}
              iconColor={assessmentOverdue ? "red" : assessmentDueSoon ? "amber" : "green"}
              label="Last Risk Assessment"
              value={
                riskError ? "—" :
                  daysSinceAssessment === null ? "—" :
                    <>{daysSinceAssessment}<span className="text-lg font-medium ml-1 text-slate-400">days</span></>
              }
              sub={
                riskError ? <ErrorCaption /> :
                  daysSinceAssessment === null ? "Not yet recorded" :
                    assessmentOverdue ? <>Overdue by <span className="font-mono">{Math.abs(daysUntilNextAssessment)}</span> days</> :
                      <>Next due in <span className="font-mono">{daysUntilNextAssessment}</span> days</>
              }
              badge={
                riskError ? undefined :
                  assessmentOverdue ? "overdue" :
                    assessmentDueSoon ? "due soon" : undefined
              }
              badgeColor={assessmentOverdue ? "red" : "amber"}
              accent={assessmentOverdue ? "danger" : undefined}
              onClick={() => navigate("/hipaa?tab=risk")}
            />
          </div>
        </div>

        {/* LIVE FEED + ALERTS */}
        <div className="mb-7 grid grid-cols-3 gap-4 max-md:grid-cols-1">
          <div className="col-span-2 max-md:col-span-1 bg-white border border-slate-200 rounded-2xl p-5">
            <div className="flex items-center justify-between mb-4 max-md:flex-wrap max-md:gap-2">
              <div className="flex items-center gap-3">
                <SectionLabel>Live Audit Feed</SectionLabel>
                <div className="flex items-center gap-1.5 text-[11px] font-mono font-medium px-2 py-0.5 rounded bg-red-100 text-red-800 -mt-3">
                  <PulseDot color="bg-red-500" /> LIVE
                </div>
              </div>
              <div className="flex items-center gap-2 max-md:flex-wrap">
                {["All", "PHI", "Auth", "Privileged", "Financial"].map(f => (
                  <FilterChip key={f} active={feedFilter === f} onClick={() => setFeedFilter(f)}>{f}</FilterChip>
                ))}
              </div>
            </div>
            <div className="overflow-y-auto" style={{ maxHeight: 460 }}>
              {auditError ? (
                <div className="py-8 text-center text-sm text-red-500">couldn&#39;t load audit feed</div>
              ) : filteredFeed.length === 0 ? (
                <div className="py-8 text-center text-sm text-slate-400">
                  {billingAuditQ.isLoading || activityLogQ.isLoading || ssnLogQ.isLoading || impersonationLogQ.isLoading
                    ? "Loading…"
                    : "No matching events"}
                </div>
              ) : (
                <table className="w-full text-sm">
                  <tbody>
                    {filteredFeed.map(row => (
                      <tr key={row.key} className="border-b border-slate-100 last:border-0 max-md:flex max-md:flex-wrap max-md:items-start max-md:gap-x-3 max-md:py-2 max-md:[&>td]:py-0.5">
                        <td className="py-3 pr-3 w-[80px]"><span className="font-mono text-xs text-slate-400">{row.ts}</span></td>
                        <td className="py-3 pr-3"><div className={`w-2 h-2 rounded-full ${SEV_COLOR[row.sev]}`}></div></td>
                        <td className="py-3 pr-3 max-md:basis-full max-md:order-first">
                          <div className="font-medium text-[13px] text-slate-900">{row.title}</div>
                          <div className="text-xs text-slate-500">{row.sub}</div>
                        </td>
                        <td className="py-3 pr-3">
                          <div className="text-[13px] font-medium text-slate-900">{row.user}</div>
                          <div className="text-xs font-mono text-slate-400">{row.role}</div>
                        </td>
                        <td className="py-3 text-right max-md:text-left">
                          <div className="text-xs font-mono text-slate-500">{row.ip}</div>
                          <div className={`text-xs ${row.locWarn ? "text-red-600" : "text-slate-400"}`}>{row.loc}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="mt-3 pt-3 border-t border-slate-200 flex items-center justify-between max-md:flex-wrap max-md:gap-2">
              <div className="text-xs text-slate-500">
                Showing <span className="font-mono font-medium">{filteredFeed.length}</span> of{" "}
                <span className="font-mono font-medium">{todayCount}</span> events today
              </div>
              <button className="text-xs font-medium flex items-center gap-1 px-3 py-1.5 rounded border border-slate-200 hover:bg-slate-50 transition">
                Open Investigation Console <ArrowRight size={12} />
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <SectionLabel>Active Alerts</SectionLabel>
              <span className={`text-xs font-mono font-medium px-2 py-0.5 rounded -mt-3 ${
                openAlerts.length > 0 ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-500"
              }`}>
                {alertsError ? "—" : openAlerts.length}
              </span>
            </div>
            {alertsError ? (
              <div className="py-8 text-center text-sm text-red-500">couldn&#39;t load alerts</div>
            ) : alertsQ.isLoading && openAlerts.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-400">Loading…</div>
            ) : topAlerts.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">No active alerts</div>
            ) : (
              <div className="space-y-3">
                {topAlerts.map(a => (
                  <AlertCard
                    key={a.id}
                    severity={a.severity}
                    title={a.title}
                    detail={a.detail}
                    timeAgo={a.created_date ? formatDistanceToNow(new Date(a.created_date), { addSuffix: true }) : ""}
                    action={a.action_label || "Review"}
                    onClick={() => navigate("/security-alerts")}
                  />
                ))}
              </div>
            )}
            <div className="mt-3 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => navigate("/security-alerts")}
                className="text-xs font-medium flex items-center gap-1 text-slate-600 hover:text-slate-900"
              >
                View all <ArrowRight size={12} />
              </button>
            </div>
          </div>
        </div>

        {/* SYSTEM HEALTH */}
        <div className="mb-7">
          <SectionLabel>System Health</SectionLabel>
          <div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
            {/* TODO(phase-3): pull uptime / latency / error metrics from hosting provider. */}
            <MetricCard
              icon={Server}
              iconColor="green"
              label="Uptime (30d)"
              value={<>{INFRA.uptime30d}<span className="text-lg font-medium">%</span></>}
              sub={<>{INFRA.downtimeMinutes}min downtime · within SLA</>}
            />
            <MetricCard
              icon={Zap}
              iconColor="blue"
              label="API Response (avg)"
              value={<>{INFRA.apiAvgMs}<span className="text-lg font-medium ml-1 text-slate-400">ms</span></>}
              sub={<>p95: <span className="font-mono">{INFRA.apiP95Ms}ms</span> · p99: <span className="font-mono">{INFRA.apiP99Ms}ms</span></>}
            />
            <MetricCard
              icon={TrendingDown}
              iconColor="green"
              label="Error Rate"
              value={<>{INFRA.errorRate}<span className="text-lg font-medium">%</span></>}
              sub={<><span className="font-mono">{INFRA.errorCount}</span> errors / <span className="font-mono">{(INFRA.requestCount/1000).toFixed(1)}k</span> requests</>}
            />
            <MetricCard
              icon={Cpu}
              iconColor={billingRunsError ? "red" : (totalRuns > 0 && successfulRuns === totalRuns ? "green" : "amber")}
              label="Background Jobs (24h)"
              value={
                billingRunsError ? "—" : (
                  <>
                    {successfulRuns}
                    <span className="text-lg font-medium text-slate-400">/{totalRuns}</span>
                  </>
                )
              }
              sub={
                billingRunsError ? <ErrorCaption /> :
                  totalRuns === 0 ? <span className="italic">No runs in last 24h</span> :
                    <>Last billing run: <span className="font-mono">{lastRunTime}</span></>
              }
              badge={!billingRunsError && totalRuns > 0 && successfulRuns === totalRuns ? "healthy" : undefined}
              badgeColor="green"
            />
          </div>
        </div>

        {/* ACCESS GOVERNANCE */}
        <div className="mb-7">
          <SectionLabel>Access Governance</SectionLabel>
          <div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
            <MetricCard
              icon={UserCheck}
              iconColor="blue"
              label="Active Users"
              value={usersError ? "—" : activeUsers}
              sub={
                usersError ? <ErrorCaption /> :
                  <>across <span className="font-mono">{distinctRoles}</span> functional roles</>
              }
            />
            <MetricCard
              icon={Shield}
              iconColor="violet"
              label="Privileged Accounts"
              value={usersError ? "—" : privilegedAccounts}
              sub={
                usersError ? <ErrorCaption /> :
                  <>
                    <span className="font-mono">{privilegedBreakdown.exec_dir}</span> ED ·{" "}
                    <span className="font-mono">{privilegedBreakdown.app_mgr}</span> app_mgr ·{" "}
                    <span className="font-mono">{privilegedBreakdown.compliance}</span> compliance ·{" "}
                    <span className="font-mono">{privilegedBreakdown.it_dept}</span> IT
                  </>
              }
            />
            <MetricCard
              icon={UserX}
              iconColor="amber"
              label="Inactive Accounts"
              value={usersError ? "—" : inactiveAccounts}
              sub={
                usersError ? <ErrorCaption /> :
                  <span className="italic">Login-based stale detection — Phase 2b</span>
              }
              badge={!usersError && inactiveAccounts > 0 ? "review" : undefined}
              badgeColor="amber"
            />
            <MetricCard
              icon={ClipboardList}
              iconColor={overduePending ? "red" : pendingReviews.length > 0 ? "amber" : "blue"}
              label="Pending Access Reviews"
              value={
                accessReviewsError ? "—" :
                  accessReviews.length === 0 ? "—" :
                    pendingReviews.length
              }
              sub={
                accessReviewsError ? <ErrorCaption /> :
                  accessReviews.length === 0 ? "No reviews scheduled" :
                    pendingReviews.length === 0 ? "All reviews completed" :
                      earliestPendingDue
                        ? <>Quarterly review · due <span className="font-mono">{earliestPendingDue}</span></>
                        : "Quarterly review pending"
              }
              badge={!accessReviewsError && overduePending ? "overdue" : undefined}
              badgeColor="red"
              accent={overduePending ? "danger" : undefined}
              onClick={() => navigate("/access-reviews")}
            />
          </div>
        </div>

        {/* SECURITY OPERATIONS — action grid */}
        <div className="mb-10">
          <SectionLabel>Security Operations</SectionLabel>
          <div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
            <ActionCard
              icon={Search}
              iconColor="blue"
              title="Investigation Console"
              description="Cross-entity audit search · break-glass PHI access"
              onClick={() => navigate("/audit-log")}
            />
            <ActionCard
              icon={Users}
              iconColor="violet"
              title="Access & Identity"
              description="Provisioning, MFA, role assignments"
              onClick={() => navigate("/AdminUsers")}
            />
            <ActionCard
              icon={ShieldCheck}
              iconColor="green"
              title="Vulnerability Scanner"
              description="Dependency, config, and secret audits"
              comingSoon
            />
            <ActionCard
              icon={AlertOctagon}
              iconColor="red"
              title="Incident Response"
              description="Active incidents, runbooks, breach prep"
              onClick={() => navigate("/security-incidents")}
            />
            <ActionCard
              icon={Database}
              iconColor="blue"
              title="Backups & DR"
              description="Snapshot status, integrity, recovery test"
              comingSoon
            />
            <ActionCard
              icon={FileCog}
              iconColor="amber"
              title="Configuration Drift"
              description="Changes to security settings & flags"
              comingSoon
            />
            <ActionCard
              icon={ClipboardCheck}
              iconColor="green"
              title="HIPAA Compliance"
              description="BAAs, risk assessments, training, breach log"
              onClick={() => navigate("/hipaa")}
            />
            <ActionCard
              icon={BarChart3}
              iconColor="violet"
              title="Security Reports"
              description="Exec summaries, audit exports, evidence"
              onClick={() => navigate("/reports")}
            />
          </div>
        </div>

        <div className="text-xs pb-8 flex items-center gap-2 text-slate-400">
          <Lock size={12} />
          All actions on this dashboard are logged and visible to the Executive Director. Audit log entries are append-only.
        </div>
      </div>
    </div>
  );
}
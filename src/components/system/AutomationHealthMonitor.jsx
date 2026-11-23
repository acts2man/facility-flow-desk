import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { fetchQueuedOperationalInvoicesSorted } from "@/lib/invoiceOperationalApi";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ShieldCheck,
  AlertTriangle,
  Clock,
  RefreshCw,
  Activity,
  Mail,
  Calendar,
} from "lucide-react";
import { formatDistanceToNow, parseISO, format, differenceInMinutes, differenceInHours } from "date-fns";

// ============================================================================
// TUNING CONSTANTS — adjust these based on real-world observation
// ============================================================================

// How many minutes past scheduled_send_at before we treat a queued invoice as stuck.
// Lower = more aggressive alerts (risk: false positives from slow Pingram responses).
// Higher = more conservative (risk: slow to detect real scheduler outages).
// 45 = balanced — catches real outages within ~1 work-hour without crying wolf.
const SCHEDULER_STUCK_THRESHOLD_MINUTES = 45;

// How many hours past hold_start before a MasterCare hold should have been notified.
// MasterCare rule is 48 hours, so we alert if > 48h AND still not notified.
const HOLD_NOTIFICATION_THRESHOLD_HOURS = 48;

// How many hours past midnight today before we expect today's BillingRun to have completed.
// Daily billing run is scheduled for 8am PT. We give it until noon before alerting.
// If it's before this hour, we don't alert on "no run today yet" because it may not be due.
const BILLING_RUN_EXPECTED_BY_HOUR = 12; // noon local time

// Query limits — we fetch then filter client-side since .filter() doesn't support date ranges
const INVOICE_FETCH_LIMIT = 500;
const HOLD_FETCH_LIMIT = 500;
const BILLING_RUN_FETCH_LIMIT = 50;

// Auto-refresh interval for the live data
const REFRESH_INTERVAL_MS = 60 * 1000; // 60 seconds

// ============================================================================
// DATA FETCHERS
// ============================================================================

async function fetchStuckQueuedInvoices() {
  // Pull all queued invoices; filter client-side by scheduled_send_at threshold.
  // Limited-data view -- this monitor is on /system-health. It reads only
  // number / scheduled_send_at, both of which the view carries.
  const queued = await fetchQueuedOperationalInvoicesSorted(
    "-scheduled_send_at",
    INVOICE_FETCH_LIMIT
  );

  const now = new Date();
  const stuck = (queued || []).filter((inv) => {
    if (!inv.scheduled_send_at) return false;
    try {
      const scheduledAt = parseISO(inv.scheduled_send_at);
      const minutesPast = differenceInMinutes(now, scheduledAt);
      return minutesPast >= SCHEDULER_STUCK_THRESHOLD_MINUTES;
    } catch {
      return false;
    }
  });

  return stuck;
}

async function fetchOverdueHoldNotifications() {
  // Pull active holds; filter client-side for those past 48h still not notified.
  const activeHolds = await base44.entities.ResidentHoldEvent.filter(
    { status: "active" },
    "-hold_start",
    HOLD_FETCH_LIMIT
  );

  const now = new Date();
  const overdue = (activeHolds || []).filter((hold) => {
    if (hold.notification_sent === true) return false;
    if (!hold.hold_start) return false;
    // Only MasterCare holds expect the 48h notification. Other payers don't.
    const canonical = (hold.payer_alias_canonical || "").toLowerCase();
    const isMasterCare = canonical.includes("mastercare");
    if (!isMasterCare) return false;
    try {
      const start = parseISO(hold.hold_start);
      const hoursPast = differenceInHours(now, start);
      return hoursPast >= HOLD_NOTIFICATION_THRESHOLD_HOURS;
    } catch {
      return false;
    }
  });

  return overdue;
}

async function fetchRecentBillingRuns() {
  // Pull the most recent billing runs to check if today's (or yesterday's) ran.
  const runs = await base44.entities.BillingRun.list("-run_timestamp", BILLING_RUN_FETCH_LIMIT);
  return runs || [];
}

// ============================================================================
// ANALYSIS HELPERS
// ============================================================================

function analyzeBillingRunHealth(runs) {
  const now = new Date();
  const todayStr = format(now, "yyyy-MM-dd");
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = format(yesterday, "yyyy-MM-dd");

  const todayRun = runs.find((r) => r.run_date === todayStr);
  const yesterdayRun = runs.find((r) => r.run_date === yesterdayStr);
  const lastSuccessful = runs.find((r) => r.status === "success");

  const currentHour = now.getHours();
  const pastExpectedRunTime = currentHour >= BILLING_RUN_EXPECTED_BY_HOUR;

  // Severity logic:
  // - If today's run exists and succeeded: HEALTHY
  // - If today's run exists and failed: FAILING
  // - If today's run exists and is still "running": WATCH
  // - If no run today AND we're past expected time: WARNING
  // - If no run today AND we're before expected time: PENDING (not alerted)
  // - If no run yesterday either: CRITICAL

  let state = "healthy";
  let message = "";

  if (todayRun) {
    if (todayRun.status === "success") {
      state = "healthy";
      message = `Today's run completed successfully (${todayRun.total_invoices_created || 0} invoices created)`;
    } else if (todayRun.status === "failure") {
      state = "failing";
      message = `Today's run FAILED: ${todayRun.error_message || "unknown error"}`;
    } else if (todayRun.status === "running") {
      state = "watch";
      message = "Today's run is still in progress";
    }
  } else if (pastExpectedRunTime) {
    if (yesterdayRun && yesterdayRun.status === "success") {
      state = "warning";
      message = `No billing run has executed today. Last successful run: ${yesterdayRun.run_date}`;
    } else {
      state = "critical";
      message = "No successful billing run today OR yesterday. Recurring billing may be dead.";
    }
  } else {
    state = "pending";
    message = `Today's billing run not yet due (expected by ${BILLING_RUN_EXPECTED_BY_HOUR}:00 local time)`;
  }

  return { state, message, todayRun, yesterdayRun, lastSuccessful };
}

// ============================================================================
// SUB-COMPONENTS
// ============================================================================

function HealthRow({ icon: Icon, title, state, message, detail, children }) {
  const stateConfig = {
    healthy: {
      badgeClass: "bg-emerald-100 text-emerald-700 border-emerald-200",
      iconClass: "text-emerald-600",
      label: "HEALTHY",
      borderClass: "border-l-emerald-400",
    },
    watch: {
      badgeClass: "bg-blue-100 text-blue-700 border-blue-200",
      iconClass: "text-blue-600",
      label: "IN PROGRESS",
      borderClass: "border-l-blue-400",
    },
    pending: {
      badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
      iconClass: "text-slate-500",
      label: "NOT YET DUE",
      borderClass: "border-l-slate-300",
    },
    warning: {
      badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
      iconClass: "text-amber-600",
      label: "WARNING",
      borderClass: "border-l-amber-400",
    },
    failing: {
      badgeClass: "bg-red-100 text-red-700 border-red-200",
      iconClass: "text-red-600",
      label: "FAILING",
      borderClass: "border-l-red-500",
    },
    critical: {
      badgeClass: "bg-red-200 text-red-900 border-red-300",
      iconClass: "text-red-700",
      label: "CRITICAL",
      borderClass: "border-l-red-600",
    },
  };

  const cfg = stateConfig[state] || stateConfig.healthy;

  return (
    <div className={`border-l-4 ${cfg.borderClass} bg-card pl-4 pr-3 py-3 rounded-r-md mb-3 shadow-sm`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3 flex-1 min-w-0">
          <Icon className={`w-5 h-5 ${cfg.iconClass} mt-0.5 shrink-0`} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-semibold text-sm">{title}</h4>
              <Badge variant="outline" className={`${cfg.badgeClass} text-xs font-semibold`}>
                {cfg.label}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mt-1">{message}</p>
            {detail && <p className="text-xs text-muted-foreground mt-1">{detail}</p>}
          </div>
        </div>
      </div>
      {children && <div className="mt-3 ml-8">{children}</div>}
    </div>
  );
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

export default function AutomationHealthMonitor() {
  const queryClient = useQueryClient();

  const {
    data: stuckInvoices = [],
    isLoading: loadingInvoices,
    error: invoicesError,
  } = useQuery({
    queryKey: ["automation-health", "stuck-invoices"],
    queryFn: fetchStuckQueuedInvoices,
    refetchInterval: REFRESH_INTERVAL_MS,
  });

  const {
    data: overdueHolds = [],
    isLoading: loadingHolds,
    error: holdsError,
  } = useQuery({
    queryKey: ["automation-health", "overdue-holds"],
    queryFn: fetchOverdueHoldNotifications,
    refetchInterval: REFRESH_INTERVAL_MS,
  });

  const {
    data: billingRuns = [],
    isLoading: loadingRuns,
    error: runsError,
  } = useQuery({
    queryKey: ["automation-health", "billing-runs"],
    queryFn: fetchRecentBillingRuns,
    refetchInterval: REFRESH_INTERVAL_MS,
  });

  const isLoading = loadingInvoices || loadingHolds || loadingRuns;
  const hasError = invoicesError || holdsError || runsError;

  const billingHealth = analyzeBillingRunHealth(billingRuns);

  // ---- Scheduler state ----
  const schedulerState = stuckInvoices.length === 0 ? "healthy" : "critical";
  const schedulerMessage =
    stuckInvoices.length === 0
      ? `No invoices stuck past the ${SCHEDULER_STUCK_THRESHOLD_MINUTES}-minute threshold`
      : `${stuckInvoices.length} invoice${stuckInvoices.length === 1 ? "" : "s"} stuck in queue past ${SCHEDULER_STUCK_THRESHOLD_MINUTES}-minute threshold`;

  // ---- Hold notification state ----
  const holdsState = overdueHolds.length === 0 ? "healthy" : "warning";
  const holdsMessage =
    overdueHolds.length === 0
      ? "No MasterCare holds are overdue for notification"
      : `${overdueHolds.length} MasterCare hold${overdueHolds.length === 1 ? "" : "s"} past 48h without notification`;

  // ---- Overall alert count ----
  const alertCount =
    (schedulerState === "failing" ? 1 : 0) +
    (holdsState === "warning" ? 1 : 0) +
    (["warning", "failing", "critical"].includes(billingHealth.state) ? 1 : 0);

  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await queryClient.invalidateQueries({ queryKey: ["automation-health"] });
    // Keep spinner visible briefly so user sees the refresh happened
    setTimeout(() => setIsRefreshing(false), 1500);
  };

  return (
    <Card className={alertCount > 0 ? "border-red-300 mb-4" : "border-border mb-4"}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="flex items-center gap-2 text-lg">
            {alertCount > 0 ? (
              <AlertTriangle className="w-5 h-5 text-red-600" />
            ) : (
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
            )}
            Automation Health Monitor
            {alertCount > 0 && (
              <Badge variant="destructive" className="ml-1">
                {alertCount} issue{alertCount === 1 ? "" : "s"}
              </Badge>
            )}
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            disabled={isRefreshing || isLoading}
            className="h-8"
          >
            <RefreshCw className={`w-3 h-3 mr-2 ${isRefreshing || isLoading ? "animate-spin" : ""}`} />
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          Live signals detect silent automation failures. Auto-refreshes every 60 seconds.
        </p>
      </CardHeader>

      <CardContent className="pt-0">
        {hasError && (
          <div className="bg-red-50 border border-red-200 rounded-md p-3 mb-3">
            <p className="text-sm text-red-700">
              <strong>Monitor error:</strong> one or more health checks failed to load. Click Refresh to retry.
            </p>
          </div>
        )}

        {/* Invoice Delivery Scheduler */}
        <HealthRow
          icon={Mail}
          title="Invoice Delivery Scheduler"
          state={schedulerState}
          message={schedulerMessage}
          detail={`Function: scheduleInvoiceDelivery · Threshold: invoices queued > ${SCHEDULER_STUCK_THRESHOLD_MINUTES} min past scheduled_send_at`}
        >
          {stuckInvoices.length > 0 && (
            <div className="mt-2 bg-red-50 border border-red-200 rounded-md p-3">
              <p className="text-xs font-semibold text-red-800 mb-2">
                Stuck invoices (oldest first):
              </p>
              <ul className="text-xs text-red-900 space-y-1 max-h-40 overflow-auto">
                {stuckInvoices.slice(0, 10).map((inv) => {
                  const scheduledAt = inv.scheduled_send_at ? parseISO(inv.scheduled_send_at) : null;
                  const stuckFor = scheduledAt ? formatDistanceToNow(scheduledAt) : "unknown";
                  return (
                    <li key={inv.id} className="flex justify-between gap-3">
                      <span className="font-mono">{inv.number || inv.id.slice(0, 8)}</span>
                      <span className="text-muted-foreground">stuck {stuckFor}</span>
                    </li>
                  );
                })}
                {stuckInvoices.length > 10 && (
                  <li className="text-muted-foreground italic">
                    ...and {stuckInvoices.length - 10} more
                  </li>
                )}
              </ul>
            </div>
          )}
        </HealthRow>

        {/* Hold Notification Checker */}
        <HealthRow
          icon={Clock}
          title="MasterCare Hold Notification Checker"
          state={holdsState}
          message={holdsMessage}
          detail={`Function: holdNotificationCheck · Threshold: active MasterCare holds > ${HOLD_NOTIFICATION_THRESHOLD_HOURS}h without notification_sent`}
        >
          {overdueHolds.length > 0 && (
            <div className="mt-2 bg-amber-50 border border-amber-200 rounded-md p-3">
              <p className="text-xs font-semibold text-amber-800 mb-2">
                Holds awaiting notification:
              </p>
              <ul className="text-xs text-amber-900 space-y-1 max-h-40 overflow-auto">
                {overdueHolds.slice(0, 10).map((hold) => {
                  const start = hold.hold_start ? parseISO(hold.hold_start) : null;
                  const ageStr = start ? formatDistanceToNow(start) + " ago" : "unknown age";
                  return (
                    <li key={hold.id} className="flex justify-between gap-3">
                      <span className="font-mono">{hold.id.slice(0, 8)}</span>
                      <span className="text-muted-foreground">
                        {hold.payer_name || "MasterCare"} · started {ageStr}
                      </span>
                    </li>
                  );
                })}
                {overdueHolds.length > 10 && (
                  <li className="text-muted-foreground italic">
                    ...and {overdueHolds.length - 10} more
                  </li>
                )}
              </ul>
            </div>
          )}
        </HealthRow>

        {/* Recurring Billing Run */}
        <HealthRow
          icon={Calendar}
          title="Recurring Billing Run"
          state={billingHealth.state}
          message={billingHealth.message}
          detail={(() => {
            const ls = billingHealth.lastSuccessful;
            if (!ls) return "Function: recurringBillingRun · No successful runs found in recent history";
            const ts = ls.run_timestamp || ls.completion_timestamp;
            const timeStr = ts
              ? format(parseISO(ts), "MMM d, yyyy") + " at " + new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles", timeZoneName: "short" }).format(new Date(ts))
              : ls.run_date;
            return `Function: recurringBillingRun · Last successful run: ${timeStr}`;
          })()}
        >
          {billingHealth.todayRun && billingHealth.todayRun.status === "failure" && (
            <div className="mt-2 bg-red-50 border border-red-200 rounded-md p-3">
              <p className="text-xs font-semibold text-red-800 mb-1">Today's run details:</p>
              <p className="text-xs text-red-900">
                Residents processed: {billingHealth.todayRun.total_residents_processed || 0} ·
                Failed: {billingHealth.todayRun.total_residents_failed || 0} ·
                Invoices created: {billingHealth.todayRun.total_invoices_created || 0}
              </p>
              {billingHealth.todayRun.error_message && (
                <p className="text-xs text-red-900 mt-1">
                  <strong>Error:</strong> {billingHealth.todayRun.error_message}
                </p>
              )}
            </div>
          )}
        </HealthRow>

        {/* Monitor info footer */}
        <div className="mt-4 pt-3 border-t border-border flex items-center gap-2 text-xs text-muted-foreground">
          <Activity className="w-3 h-3" />
          <span>
            Monitor uses proxy signals from live entity data. A healthy status means expected side
            effects are present, not that automations were individually verified. For signals marked
            HEALTHY where no qualifying data exists (e.g., no active holds), state is ambiguous.
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
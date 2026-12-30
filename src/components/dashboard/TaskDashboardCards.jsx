import { listAll } from "@/lib/paginatedFetch";
import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  ClipboardList, AlertTriangle, Users, ChevronRight, CheckCircle2,
} from "lucide-react";
import { isSnoozed } from "@/lib/taskSnooze";

/**
 * Dashboard task cards — display only.
 *
 * <TaskDashboardCards /> renders on every role's dashboard for every user:
 *   • "My Tasks"   — always (quiet empty state when the user has no open tasks)
 *   • "Team Tasks" — only when the user is the reviewer or assigned_by on at
 *                    least one open task (gated on actual oversight, NOT on
 *                    functional_role).
 *
 * Reads exclusively from the `v_task_metrics` view (one row per task; columns
 * assignee/reviewer/assigned_by/status/priority/due_date/is_overdue/days_late,
 * all snake_case). This component never writes, never creates tasks, never
 * sends email/alerts, and never touches permissions — it only surfaces work
 * that already exists. Click-through goes to /tasks.
 */

// Pacific "today" as YYYY-MM-DD — matches how the sweep + view compute overdue.
function ptToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

// Format a YYYY-MM-DD due string as "Mon D" without any timezone shift.
function fmtDue(due) {
  if (!due) return "No due date";
  const [y, m, d] = due.split("-").map(Number);
  if (!y || !m || !d) return due;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const PRIORITY_BADGE = {
  high:   "bg-red-100 text-red-700",
  normal: "bg-blue-100 text-blue-700",
  low:    "bg-slate-100 text-slate-600",
};

const displayName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

// One count tile inside a card header row.
function Count({ label, value, tone }) {
  const tones = {
    plain:  "text-foreground",
    red:    "text-red-600",
    amber:  "text-amber-600",
    slate:  "text-slate-600",
  };
  return (
    <div className="min-w-0">
      <p className={`text-2xl font-bold leading-none ${tones[tone] || tones.plain}`}>{value}</p>
      <p className="text-xs text-muted-foreground mt-1 leading-tight">{label}</p>
    </div>
  );
}

function MyTasksCard({ myActive, counts }) {
  const next3 = useMemo(() => {
    return [...myActive]
      .sort((a, b) => {
        // due date ascending; tasks with no due date sink to the bottom
        if (!a.due_date && !b.due_date) return 0;
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0;
      })
      .slice(0, 3);
  }, [myActive]);

  const hasTasks = myActive.length > 0;

  return (
    <Card className="h-full">
      <CardContent className="p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-primary/10">
              <ClipboardList className="w-4 h-4 text-primary" />
            </div>
            <h3 className="text-sm font-semibold text-foreground">My Tasks</h3>
          </div>
          <Link to="/tasks" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
            View all <ChevronRight className="w-3 h-3" />
          </Link>
        </div>

        {!hasTasks ? (
          <div className="flex items-center gap-2.5 py-4 text-muted-foreground">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <p className="text-sm">No open tasks — you're all caught up.</p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-3 mb-4 max-md:grid-cols-2">
              <Count label="Open"      value={counts.open}     tone="plain" />
              <Count label="Due today" value={counts.dueToday} tone={counts.dueToday > 0 ? "amber" : "plain"} />
              <Count label="Overdue"   value={counts.overdue}  tone={counts.overdue > 0 ? "red" : "plain"} />
              <Count label="Sent back" value={counts.sentBack} tone={counts.sentBack > 0 ? "amber" : "plain"} />
            </div>

            <div className="space-y-1.5">
              {next3.map((t) => (
                <Link
                  key={t.task_id}
                  to="/tasks"
                  className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 hover:bg-accent transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{t.title || "Untitled task"}</p>
                    <p className={`text-xs mt-0.5 ${t.is_overdue ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
                      {t.due_date ? `Due ${fmtDue(t.due_date)}` : "No due date"}
                    </p>
                  </div>
                  <Badge className={`shrink-0 border-0 capitalize ${PRIORITY_BADGE[t.priority] || PRIORITY_BADGE.normal}`}>
                    {t.priority || "normal"}
                  </Badge>
                </Link>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function TeamTasksCard({ teamOpen, awaitingReview, nameFor }) {
  const teamOverdue = useMemo(
    () => teamOpen.filter((t) => t.is_overdue).sort((a, b) => (b.days_late || 0) - (a.days_late || 0)),
    [teamOpen],
  );

  return (
    <Card className="h-full">
      <CardContent className="p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-primary/10">
              <Users className="w-4 h-4 text-primary" />
            </div>
            <h3 className="text-sm font-semibold text-foreground">Team Tasks</h3>
          </div>
          <Link to="/tasks" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
            View all <ChevronRight className="w-3 h-3" />
          </Link>
        </div>

        <div className="grid grid-cols-3 gap-3 mb-4">
          <Count label="Team open"          value={teamOpen.length}     tone="plain" />
          <Count label="Team overdue"       value={teamOverdue.length}  tone={teamOverdue.length > 0 ? "red" : "plain"} />
          <Count label="Awaiting my review" value={awaitingReview}      tone={awaitingReview > 0 ? "amber" : "plain"} />
        </div>

        {teamOverdue.length === 0 ? (
          <div className="flex items-center gap-2.5 py-2 text-muted-foreground">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <p className="text-sm">No overdue tasks on your team.</p>
          </div>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-red-500" /> Overdue
            </p>
            {teamOverdue.map((t) => (
              <Link
                key={t.task_id}
                to="/tasks"
                className="flex items-center justify-between gap-3 rounded-md border border-l-4 border-l-red-500 px-3 py-2 hover:bg-accent transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{t.title || "Untitled task"}</p>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">{nameFor(t.assignee)}</p>
                </div>
                <span className="shrink-0 text-xs font-medium text-red-600">
                  {t.days_late || 0}d late
                </span>
              </Link>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function TaskDashboardCards({ className = "" }) {
  const { user } = useAuth();
  const userId = user?.id;

  const { data: rawMetrics = [], isLoading } = useQuery({
    queryKey: ["task-metrics"],
    // Paginated: a bare list() stops silently at 1,000 of ~2,400 rows (same query key as the Tasks page).
    queryFn: () => listAll("VTaskMetrics", "task_id"),
    staleTime: 60_000,
    enabled: !!userId,
  });

  // Snoozed tasks are hidden here for the same reason they are hidden on
  // /tasks: a snooze is "not now", and a dashboard tile that keeps counting one
  // makes the switch pointless. v_task_metrics carries no snoozed_until, so the
  // flag comes off the task rows themselves — read through the EXACT query key
  // and shape the Tasks page uses, so this is normally served from cache rather
  // than re-fetched. There is no "Show snoozed" here: the dashboard is a
  // summary, and /tasks is where the toggle lives.
  const { data: taskRows = [] } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const rows = await listAll("Task", "-created_at");
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 5000,
    enabled: !!userId,
  });
  const snoozedIds = useMemo(
    () => new Set(taskRows.filter((t) => isSnoozed(t)).map((t) => t.id)),
    [taskRows],
  );
  const metrics = useMemo(
    () => rawMetrics.filter((r) => !snoozedIds.has(r.task_id)),
    [rawMetrics, snoozedIds],
  );

  // Reuse the exact query key/shape the Tasks page uses so the cache is shared.
  const { data: activeUsers = [] } = useQuery({
    queryKey: ["active-users"],
    queryFn: () => base44.entities.User.filter({ is_active: true }),
    staleTime: 5 * 60 * 1000,
    enabled: !!userId,
  });
  const userMap = useMemo(
    () => Object.fromEntries(activeUsers.map((u) => [u.id, u])),
    [activeUsers],
  );
  const nameFor = (id) => displayName(userMap[id]);

  const today = ptToday();

  const { myActive, counts } = useMemo(() => {
    const mine = metrics.filter((r) => r.assignee === userId);
    const active = mine.filter((r) => r.status === "pending" || r.status === "rework");
    return {
      myActive: active,
      counts: {
        open:     active.length,
        dueToday: active.filter((r) => r.due_date === today).length,
        overdue:  active.filter((r) => r.is_overdue).length,
        sentBack: mine.filter((r) => r.status === "rework").length,
      },
    };
  }, [metrics, userId, today]);

  // Team scope: OPEN tasks the user oversees (reviewer OR assigned_by) that
  // belong to someone else. Gates the Team Tasks card on real oversight, not on
  // functional_role. "Open" = not yet approved/cancelled.
  const teamOpen = useMemo(
    () =>
      metrics.filter(
        (r) =>
          (r.reviewer === userId || r.assigned_by === userId) &&
          r.assignee !== userId &&
          (r.status === "pending" || r.status === "rework" || r.status === "submitted"),
      ),
    [metrics, userId],
  );
  const awaitingReview = useMemo(
    () => metrics.filter((r) => r.reviewer === userId && r.status === "submitted").length,
    [metrics, userId],
  );

  if (!userId || isLoading) return null;

  const showTeam = teamOpen.length > 0;

  return (
    <div className={`grid grid-cols-1 ${showTeam ? "lg:grid-cols-2" : ""} gap-4 mb-8 ${className}`}>
      <MyTasksCard myActive={myActive} counts={counts} />
      {showTeam && (
        <TeamTasksCard teamOpen={teamOpen} awaitingReview={awaitingReview} nameFor={nameFor} />
      )}
    </div>
  );
}

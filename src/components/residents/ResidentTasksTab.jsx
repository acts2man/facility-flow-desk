import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Plus, Loader2, ListChecks, Clock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { STATUS_BADGE, statusLabelFor } from "@/lib/taskDisplay";
import { taskTypeBucket, taskTypeLabel, TASK_TYPE_TASK } from "@/lib/taskTypes";
import { departmentLabel } from "@/lib/taskDepartments";
import { todayLA } from "@/lib/dateLA";
import { filterSnoozed, snoozedCount } from "@/lib/taskSnooze";
import { SnoozedBadge } from "@/components/tasks/SnoozeMenu";

const userDisplayName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unassigned";

// Same overdue rule the Tasks page uses: only work still owed (open / sent
// back) can be late. A due date is a plain 'YYYY-MM-DD' calendar date, so it is
// compared against today in PACIFIC time (todayLA) — a UTC "today" rolls
// forward after ~4pm PT and would mark tasks late a day early.
const isOverdue = (t) =>
  t.due_date && ["pending", "rework"].includes(t.status) && t.due_date < todayLA();

// Still owed: open, sent back, or waiting on review.
const OPEN_STATUSES = new Set(["pending", "rework", "submitted"]);

/**
 * Every task linked to this resident (task.resident_id), newest first.
 *
 * Read-only: tasks are created, worked and closed on /tasks. Each row deep-links
 * to ?task=<id> there, which opens that task's detail/timeline dialog, and the
 * "New task for this resident" button opens the create dialog with the resident
 * already filled in.
 */
export default function ResidentTasksTab({ residentId }) {
  // Same rule as /tasks: a snoozed task is hidden until its date passes, or
  // until the viewer asks to see them. See src/lib/taskSnooze.js.
  const [showSnoozed, setShowSnoozed] = React.useState(false);
  const { data: allTasks = [], isLoading } = useQuery({
    queryKey: ["resident-tasks", residentId],
    queryFn: async () => {
      const rows = await base44.entities.Task.filter(
        { resident_id: residentId },
        "-created_at",
        200,
      );
      return Array.isArray(rows) ? rows : [];
    },
    enabled: !!residentId,
    staleTime: 30000,
  });

  // Assignee names. Shared query key with the Tasks page, so this is normally
  // served from cache.
  const { data: activeUsers = [] } = useQuery({
    queryKey: ["active-users"],
    queryFn: async () => {
      const rows = await base44.entities.User.filter({ is_active: true });
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 60000,
  });

  const userMap = useMemo(
    () => Object.fromEntries(activeUsers.map((u) => [u.id, u])),
    [activeUsers],
  );

  // Open work first (soonest due at the top), then everything closed, newest
  // first — so what is still owed for this resident is visible without a
  // filter, and history sits under it.
  const tasks = useMemo(() => {
    const visible = filterSnoozed(allTasks, { showSnoozed });
    const open = (t) => OPEN_STATUSES.has(t.status);
    return [...visible].sort((a, b) => {
      const ao = open(a);
      const bo = open(b);
      if (ao !== bo) return ao ? -1 : 1;
      if (ao) return String(a.due_date || "9999").localeCompare(String(b.due_date || "9999"));
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });
  }, [allTasks, showSnoozed]);
  const openCount = tasks.filter((t) => OPEN_STATUSES.has(t.status)).length;
  const hiddenSnoozed = showSnoozed ? 0 : snoozedCount(allTasks);

  const newTaskHref = `/tasks?new=1&resident=${residentId}`;

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-muted-foreground">
          {tasks.length === 0
            ? "No tasks are linked to this resident yet."
            : `${tasks.length} task${tasks.length === 1 ? "" : "s"} linked to this resident · ${openCount} open.`}
        </p>
        <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <input
            type="checkbox"
            className="w-3.5 h-3.5"
            checked={showSnoozed}
            onChange={(e) => setShowSnoozed(e.target.checked)}
          />
          Show snoozed
          {hiddenSnoozed > 0 && <span>({hiddenSnoozed} hidden)</span>}
        </label>
        <Button asChild size="sm" className="gap-1.5 flex-shrink-0">
          <Link to={newTaskHref}>
            <Plus className="w-4 h-4" /> New task for this resident
          </Link>
        </Button>
      </div>

      {tasks.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center">
            <ListChecks className="w-9 h-9 text-muted-foreground/50 mx-auto mb-2" />
            <p className="text-sm text-muted-foreground">
              {hiddenSnoozed > 0
                ? `${hiddenSnoozed} snoozed task${hiddenSnoozed === 1 ? " is" : "s are"} hidden — switch "Show snoozed" on to see ${hiddenSnoozed === 1 ? "it" : "them"}.`
                : "Tasks raised for this resident will appear here."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Task</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Assignee</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>
                      <Link
                        to={`/tasks?task=${t.id}`}
                        className="font-medium text-blue-600 hover:underline"
                      >
                        {t.title}
                      </Link>
                      {t.acceptance_criteria && (
                        <div className="text-xs text-muted-foreground line-clamp-1">
                          {t.acceptance_criteria}
                        </div>
                      )}
                      <SnoozedBadge task={t} />
                    </TableCell>
                    {/* The same buckets the /tasks Type filter uses, so the
                        resident's list reads the same as /tasks. A department
                        task also says which department it came through. */}
                    <TableCell className="text-sm">
                      <Badge className={`border-0 ${taskTypeBucket(t) === TASK_TYPE_TASK ? "bg-slate-100 text-slate-600" : "bg-purple-100 text-purple-700"}`}>
                        {taskTypeLabel(t)}
                      </Badge>
                      {t.department && (
                        <div className="text-xs text-cyan-800 mt-0.5">{departmentLabel(t.department)} dept.</div>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      {t.assigned_to ? userDisplayName(userMap[t.assigned_to]) : "—"}
                    </TableCell>
                    <TableCell className={`text-sm ${isOverdue(t) ? "text-red-600 font-medium" : ""}`}>
                      <span className="inline-flex items-center gap-1">
                        {isOverdue(t) && <Clock className="w-3 h-3" />}
                        {t.due_date || "—"}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge className={`border-0 ${STATUS_BADGE[t.status] || "bg-slate-100 text-slate-600"}`}>
                        {statusLabelFor(t)}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}

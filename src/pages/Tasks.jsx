import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useSearchParams, Link } from "react-router-dom";
import { format } from "date-fns";
import {
  Plus, Paperclip, Send, CheckCircle2, Undo2, Clock, AlertTriangle,
  Inbox, ListChecks, Loader2, MessageSquare, Pencil, X, Link2, Ban, Trash2,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import { useToast } from "@/components/ui/use-toast";
import { roleDisplayName, canEditTask, canCancelTask, canDeleteTask } from "@/lib/permissions";
import { makeUserVisibility } from "@/lib/userVisibility";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import {
  createTaskAlert,
  resolveTaskAlerts,
  writeTaskEvent,
  TASK_ALERT_TYPES,
} from "@/lib/taskAlerts";
import {
  postTaskComment,
  editTaskComment,
  stampActivity,
  markTaskCommentsViewed,
  canEditComment,
} from "@/lib/taskComments";

const PRIORITY_BADGE = {
  low: "bg-slate-100 text-slate-600",
  normal: "bg-blue-100 text-blue-700",
  high: "bg-red-100 text-red-700",
};

const STATUS_BADGE = {
  pending: "bg-amber-100 text-amber-700",
  submitted: "bg-indigo-100 text-indigo-700",
  approved: "bg-emerald-100 text-emerald-700",
  rework: "bg-red-100 text-red-700",
  cancelled: "bg-slate-100 text-slate-500",
};

const STATUS_LABEL = {
  pending: "Open",
  submitted: "In review",
  approved: "Done",
  rework: "Sent back",
  cancelled: "Cancelled",
};

const todayStr = () => format(new Date(), "yyyy-MM-dd");
const isOverdue = (t) =>
  t.due_date && ["pending", "rework"].includes(t.status) && t.due_date < todayStr();

const displayName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

export default function Tasks() {
  // `functionalRole` is the EFFECTIVE identity's role — same identity as `user`,
  // which is who every mutation on this page records as the actor. Edit / cancel
  // / delete standing is resolved from it via canEditTask / canDeleteTask.
  const { user, functionalRole } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  const focusTaskId = searchParams.get("task");

  const [tab, setTab] = useState(focusTaskId ? "all" : "queue");
  const [createOpen, setCreateOpen] = useState(false);
  // Which task's detail/timeline dialog is open. A ?task=<id> deep link (from a
  // task alert email) opens it straight away.
  const [detailTaskId, setDetailTaskId] = useState(focusTaskId || null);

  // ── Data ────────────────────────────────────────────────────────────────
  const { data: tasks = [], isLoading: tasksLoading } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const rows = await base44.entities.Task.list("-created_at", 2000);
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 5000,
  });

  const { data: activeUsers = [] } = useQuery({
    queryKey: ["active-users"],
    queryFn: async () => {
      const rows = await base44.entities.User.filter({ is_active: true });
      return Array.isArray(rows) ? rows : [];
    },
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: async () => {
      const rows = await base44.entities.FunctionalAssignment.list();
      return Array.isArray(rows) ? rows : [];
    },
  });

  // Per-task cycle-time metrics (read-only view) — drives the All Tasks
  // per-person rollups. Best-effort: pre-migration the view doesn't exist yet,
  // so a failure just yields an empty rollup rather than breaking the page.
  const { data: metrics = [] } = useQuery({
    queryKey: ["task-metrics"],
    queryFn: async () => {
      try {
        const rows = await base44.entities.VTaskMetrics.list();
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    staleTime: 5000,
  });

  const userMap = useMemo(
    () => Object.fromEntries(activeUsers.map((u) => [u.id, u])),
    [activeUsers],
  );
  // task_id -> days_since_activity, from the v_task_metrics view (derived in
  // Postgres in Pacific time — see the migration). Drives the "no update in N
  // days" silence marker. Empty pre-migration → no marker shown (graceful).
  const daysSinceActivityByTask = useMemo(() => {
    const m = {};
    for (const row of metrics) {
      if (row?.task_id != null && row.days_since_activity != null) {
        m[row.task_id] = Number(row.days_since_activity);
      }
    }
    return m;
  }, [metrics]);
  // Role-based visibility, keyed off functional_assignment (case-insensitive
  // email join). `isSystemUser` hides the app builder (app_manager) and IT
  // (it_department) from operator-facing lists; `isAssignable` additionally
  // drops caregivers (real staff, but not back-office task assignees/reviewers).
  const vis = useMemo(() => makeUserVisibility(assignments), [assignments]);
  // System users (app_manager / it_department) never appear in operator-facing
  // Tasks UI, including the All Tasks assignee FILTER dropdown. `userMap` /
  // `nameFor` stay built off the UNFILTERED `activeUsers` so their past actions
  // still resolve by name on existing tasks (attribution is never hidden).
  const visibleUsers = useMemo(() => vis.visibleUsers(activeUsers), [vis, activeUsers]);
  // Users offered in the "Assign to" / "Reviewer" dropdowns: active, not opted
  // out via exclude_from_task_assignment, AND role-assignable (excludes system
  // roles + caregivers). (Pre-migration the exclude column is undefined, so that
  // clause is a no-op until the migration is applied.)
  const assignableUsers = useMemo(
    () => activeUsers.filter((u) => !u.exclude_from_task_assignment && vis.isAssignable(u)),
    [activeUsers, vis],
  );
  const roleFor = (u) => {
    const r = u ? vis.roleFor(u) : null;
    return r ? roleDisplayName(r) : "No role";
  };
  const nameFor = (id) => displayName(userMap[id]);

  // NOTE: overdue alerts are no longer generated "on read". The daily
  // task-reminder-sweep edge function (pg_cron: task-reminder-sweep-daily) is
  // now the single source of overdue reminders + escalation, so they fire even
  // when the assignee never opens this page.

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["tasks"] });
    qc.invalidateQueries({ queryKey: ["system-alerts"] });
    qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
  };

  // ── Mutations ───────────────────────────────────────────────────────────
  const createMutation = useMutation({
    mutationFn: async (form) => {
      const created = await base44.entities.Task.create({
        title: form.title.trim(),
        description: form.description?.trim() || null,
        acceptance_criteria: form.acceptance_criteria.trim(),
        assigned_to: form.assigned_to,
        assigned_by: user?.id || null,
        reviewer_id: form.reviewer_id || null,
        priority: form.priority,
        due_date: form.due_date,
        status: "pending",
        source: "manual",
      });
      await createTaskAlert(base44, {
        task: created,
        alertType: TASK_ALERT_TYPES.ASSIGNED,
        severity: "info",
        assignedToUserId: form.assigned_to,
        actorName: displayName(user),
      });
      await writeTaskEvent(base44, {
        taskId: created.id,
        event: "created",
        toStatus: "pending",
        actorId: user?.id,
      });
      return created;
    },
    onSuccess: () => {
      invalidateAll();
      setCreateOpen(false);
      toast({ title: "Task created" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const submitMutation = useMutation({
    mutationFn: async (task) => {
      const nowIso = new Date().toISOString();
      // first_submitted_at is stamped on the FIRST submit only, never overwritten
      // on a resubmit-after-rework (submitted_at tracks the latest submit).
      const firstSubmit = task.first_submitted_at ? {} : { first_submitted_at: nowIso };
      if (task.reviewer_id) {
        await base44.entities.Task.update(task.id, {
          status: "submitted",
          submitted_at: nowIso,
          last_activity_at: nowIso,
          ...firstSubmit,
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "submitted",
          fromStatus: task.status, toStatus: "submitted", actorId: user?.id,
        });
        // Assignee no longer has an actionable item — clear their alerts,
        // notify the reviewer.
        await resolveTaskAlerts(base44, task.id, {
          types: [
            TASK_ALERT_TYPES.ASSIGNED,
            TASK_ALERT_TYPES.REWORK,
            TASK_ALERT_TYPES.OVERDUE,
            TASK_ALERT_TYPES.REMINDER,
          ],
          resolvedBy: user?.email,
        });
        await createTaskAlert(base44, {
          // Pass the just-set submitted_at so the review email shows it (the
          // in-memory `task` predates the update above).
          task: { ...task, submitted_at: nowIso },
          alertType: TASK_ALERT_TYPES.REVIEW_PENDING,
          severity: "info",
          assignedToUserId: task.reviewer_id,
          actorName: displayName(user),
        });
      } else {
        // No reviewer → assignee self-closes (submit + approve in one step).
        await base44.entities.Task.update(task.id, {
          status: "approved",
          reviewed_at: nowIso,
          closed_at: nowIso,
          last_activity_at: nowIso,
          ...firstSubmit,
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "submitted",
          fromStatus: task.status, toStatus: "approved", actorId: user?.id,
          detail: "self-closed (no reviewer)",
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "approved",
          fromStatus: task.status, toStatus: "approved", actorId: user?.id,
          detail: "self-closed (no reviewer)",
        });
        await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
      }
    },
    onSuccess: (_d, task) => {
      invalidateAll();
      toast({ title: task.reviewer_id ? "Submitted for review" : "Task marked done" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const approveMutation = useMutation({
    mutationFn: async (task) => {
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "approved",
        reviewed_at: nowIso,
        closed_at: nowIso,
        last_activity_at: nowIso,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "approved",
        fromStatus: task.status, toStatus: "approved", actorId: user?.id,
      });
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Task approved" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const sendBackMutation = useMutation({
    mutationFn: async ({ task, note }) => {
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "rework",
        review_note: note,
        reviewed_at: nowIso,
        last_activity_at: nowIso,
        rework_count: (task.rework_count || 0) + 1,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "sent_back",
        fromStatus: task.status, toStatus: "rework", actorId: user?.id, detail: note,
      });
      // Reviewer's pending alert is done; assignee gets a rework alert.
      await resolveTaskAlerts(base44, task.id, {
        types: [TASK_ALERT_TYPES.REVIEW_PENDING],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        task: { ...task, review_note: note },
        alertType: TASK_ALERT_TYPES.REWORK,
        severity: "warning",
        assignedToUserId: task.assigned_to,
        actorName: displayName(user),
      });
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Sent back for rework" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const attachMutation = useMutation({
    mutationFn: async ({ task, file }) => {
      const res = await uploadFileToSupabase(file, "uploadStaffDocument", {
        primary_entity_id: task.id,
      });
      if (!res.success) throw new Error(res.error || "Upload failed");
      const next = [
        ...(Array.isArray(task.attachments) ? task.attachments : []),
        {
          name: res.filename,
          url: res.file_url,
          uploaded_at: new Date().toISOString(),
          uploaded_by: user?.email,
        },
      ];
      await base44.entities.Task.update(task.id, { attachments: next });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      toast({ title: "File attached" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // "Post update" — the report-progress-without-submitting path. Writes a real
  // task_comment row (replaces the v1 hack of appending a timestamped line to
  // the description), stamps last_activity_at, and notifies the other parties.
  // Status is deliberately untouched: the task stays in the assignee's queue.
  const postUpdateMutation = useMutation({
    mutationFn: async ({ task, body, attachments }) =>
      postTaskComment(base44, {
        task,
        body,
        attachments,
        author: user,
        authorName: displayName(user),
      }),
    onSuccess: (_d, { task }) => {
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      toast({ title: "Update posted" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Author-only edit of one's own comment within 15 minutes (records edited_at).
  const editCommentMutation = useMutation({
    mutationFn: async ({ comment, body }) =>
      editTaskComment(base44, { comment, body, userId: user?.id }),
    onSuccess: (_d, { taskId }) => {
      qc.invalidateQueries({ queryKey: ["task-thread", taskId] });
      toast({ title: "Comment updated" });
    },
    onError: (e) => toast({ title: "Can't edit", description: e.message, variant: "destructive" }),
  });

  // ── Edit / cancel / delete an assigned task ───────────────────────────────
  // Standing is enforced by canEditTask / canDeleteTask (src/lib/permissions.js);
  // the controls are not rendered at all for anyone else.

  // Edit: only the fields that actually CHANGED are written, and the change set
  // drives both the audit detail line and whether anyone gets emailed. A typo fix
  // notifies nobody; a reassignment re-points the alerts and mails the new person.
  const editMutation = useMutation({
    mutationFn: async ({ task, form }) => {
      const nowIso = new Date().toISOString();
      const patch = {};
      const parts = [];

      const nextAssignee = form.assigned_to;
      const assigneeChanged = nextAssignee !== task.assigned_to;
      if (assigneeChanged) {
        patch.assigned_to = nextAssignee;
        parts.push(`assignee ${nameFor(task.assigned_to)} → ${nameFor(nextAssignee)}`);
      }

      const nextTitle = form.title.trim();
      if (nextTitle !== (task.title || "")) {
        patch.title = nextTitle;
        parts.push(`title "${task.title || ""}" → "${nextTitle}"`);
      }

      const nextDue = form.due_date || null;
      const dueChanged = nextDue !== (task.due_date || null);
      if (dueChanged) {
        patch.due_date = nextDue;
        parts.push(`due date ${task.due_date || "none"} → ${nextDue || "none"}`);
        // The daily sweep's "already fired today" guard is (reminder_stage,
        // last_reminder_at). Clearing both makes it re-evaluate cleanly against
        // the NEW date instead of treating an old stage as already served.
        patch.reminder_stage = null;
        patch.last_reminder_at = null;
      }

      const nextAc = form.acceptance_criteria.trim();
      if (nextAc !== (task.acceptance_criteria || "")) {
        patch.acceptance_criteria = nextAc;
        parts.push("acceptance criteria updated");
      }

      const nextReviewer = form.reviewer_id || null;
      if (nextReviewer !== (task.reviewer_id || null)) {
        patch.reviewer_id = nextReviewer;
        parts.push(
          `reviewer ${task.reviewer_id ? nameFor(task.reviewer_id) : "none"} → ${nextReviewer ? nameFor(nextReviewer) : "none"}`,
        );
      }

      if (form.priority !== task.priority) {
        patch.priority = form.priority;
        parts.push(`priority ${task.priority} → ${form.priority}`);
      }

      const nextDesc = form.description?.trim() || null;
      if (nextDesc !== (task.description || null)) {
        patch.description = nextDesc;
        parts.push("description updated");
      }

      if (parts.length === 0) return { changed: false, assigneeChanged: false };

      await base44.entities.Task.update(task.id, { ...patch, last_activity_at: nowIso });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "edited",
        actorId: user?.id,
        detail: parts.join("; "),
      });

      if (assigneeChanged) {
        // The old assignee's actionable alerts are void — resolve them FIRST so
        // the ASSIGNED context_key guard is clear, then raise a fresh ASSIGNED
        // alert on the new person (which is what fires their "new task" email).
        // The old assignee gets no email.
        await resolveTaskAlerts(base44, task.id, {
          types: [
            TASK_ALERT_TYPES.ASSIGNED,
            TASK_ALERT_TYPES.REWORK,
            TASK_ALERT_TYPES.OVERDUE,
            TASK_ALERT_TYPES.REMINDER,
          ],
          resolvedBy: user?.email,
        });
        await createTaskAlert(base44, {
          task: { ...task, ...patch },
          alertType: TASK_ALERT_TYPES.ASSIGNED,
          severity: "info",
          assignedToUserId: nextAssignee,
          actorName: displayName(user),
        });
      }
      return { changed: true, assigneeChanged };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      toast({
        title: res?.changed ? "Task updated" : "No changes",
        description: res?.assigneeChanged ? "The new assignee has been notified." : undefined,
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Cancel = the soft, preferred close. History is kept; no email goes out.
  const cancelMutation = useMutation({
    mutationFn: async ({ task, reason }) => {
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "cancelled",
        closed_at: nowIso,
        last_activity_at: nowIso,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "cancelled",
        fromStatus: task.status, toStatus: "cancelled", actorId: user?.id, detail: reason,
      });
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
    },
    onSuccess: (_d, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      toast({ title: "Task cancelled" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Hard delete — the escape hatch for a task filed by mistake. Alerts are
  // resolved BEFORE the row goes, so no system_alert is left pointing at a task
  // that no longer exists. task_comment / task_event carry ON DELETE CASCADE on
  // task_id, so the thread cleans itself up — never delete those by hand.
  const deleteMutation = useMutation({
    mutationFn: async (task) => {
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
      await base44.entities.Task.delete(task.id);
    },
    onSuccess: () => {
      setDetailTaskId(null);
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      toast({ title: "Task deleted" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Derived views ─────────────────────────────────────────────────────────
  const myQueue = useMemo(
    () =>
      tasks.filter(
        (t) => t.assigned_to === user?.id && ["pending", "rework"].includes(t.status),
      ),
    [tasks, user?.id],
  );
  const reviewInbox = useMemo(
    () => tasks.filter((t) => t.reviewer_id === user?.id && t.status === "submitted"),
    [tasks, user?.id],
  );

  const queueCounts = {
    open: myQueue.length,
    late: myQueue.filter(isOverdue).length,
    sentBack: myQueue.filter((t) => t.status === "rework").length,
  };

  // Passive oversight visibility (from day zero, no alert/email/escalation
  // needed): overdue tasks belonging to OTHER people that the current user
  // reviews or assigned. View only.
  const overseenOverdue = useMemo(
    () =>
      tasks.filter(
        (t) =>
          (t.reviewer_id === user?.id || t.assigned_by === user?.id) &&
          t.assigned_to !== user?.id &&
          isOverdue(t),
      ),
    [tasks, user?.id],
  );

  if (tasksLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Tasks" description="Assign work, track it to done, and review before close.">
        <Button size="sm" onClick={() => setCreateOpen(true)} className="gap-1.5">
          <Plus className="w-4 h-4" /> New Task
        </Button>
      </PageHeader>

      {overseenOverdue.length > 0 && (
        <button
          type="button"
          onClick={() => setTab("all")}
          className="w-full text-left mt-2 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 hover:bg-amber-100 transition-colors"
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0" />
          <div className="text-sm">
            <span className="font-semibold text-amber-800">
              {overseenOverdue.length} overdue {overseenOverdue.length === 1 ? "task" : "tasks"}
            </span>
            <span className="text-amber-700"> assigned by you or awaiting your review — view in All Tasks.</span>
          </div>
        </button>
      )}

      <Tabs value={tab} onValueChange={setTab} className="mt-2">
        <TabsList>
          <TabsTrigger value="queue" className="gap-1.5">
            <ListChecks className="w-4 h-4" /> My Queue
            {myQueue.length > 0 && <Badge className="ml-1 bg-primary/10 text-primary border-0">{myQueue.length}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="review" className="gap-1.5">
            <Inbox className="w-4 h-4" /> Review Inbox
            {reviewInbox.length > 0 && <Badge className="ml-1 bg-indigo-100 text-indigo-700 border-0">{reviewInbox.length}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="all" className="gap-1.5">
            <ListChecks className="w-4 h-4" /> All Tasks
          </TabsTrigger>
        </TabsList>

        {/* ── My Queue ─────────────────────────────────────────────────────── */}
        <TabsContent value="queue" className="mt-4">
          <div className="grid grid-cols-3 gap-4 mb-4">
            <CountCard label="Open" value={queueCounts.open} icon={ListChecks} color="text-blue-600" />
            <CountCard label="Late" value={queueCounts.late} icon={AlertTriangle} color="text-red-600" />
            <CountCard label="Sent back" value={queueCounts.sentBack} icon={Undo2} color="text-amber-600" />
          </div>
          {myQueue.length === 0 ? (
            <EmptyState text="Nothing in your queue. 🎉" />
          ) : (
            <div className="space-y-3">
              {myQueue.map((t) => (
                <QueueCard
                  key={t.id}
                  task={t}
                  focused={t.id === focusTaskId}
                  daysSinceActivity={daysSinceActivityByTask[t.id]}
                  onSubmit={() => submitMutation.mutate(t)}
                  onAttach={(file) => attachMutation.mutate({ task: t, file })}
                  onOpen={() => setDetailTaskId(t.id)}
                  busy={submitMutation.isPending || attachMutation.isPending}
                />
              ))}
            </div>
          )}
        </TabsContent>

        {/* ── Review Inbox ─────────────────────────────────────────────────── */}
        <TabsContent value="review" className="mt-4">
          {reviewInbox.length === 0 ? (
            <EmptyState text="No tasks awaiting your review." />
          ) : (
            <div className="space-y-3">
              {reviewInbox.map((t) => (
                <ReviewCard
                  key={t.id}
                  task={t}
                  assigneeName={nameFor(t.assigned_to)}
                  focused={t.id === focusTaskId}
                  daysSinceActivity={daysSinceActivityByTask[t.id]}
                  onApprove={() => approveMutation.mutate(t)}
                  onSendBack={(note) => sendBackMutation.mutate({ task: t, note })}
                  onOpen={() => setDetailTaskId(t.id)}
                  busy={approveMutation.isPending || sendBackMutation.isPending}
                />
              ))}
            </div>
          )}
        </TabsContent>

        {/* ── All Tasks ────────────────────────────────────────────────────── */}
        <TabsContent value="all" className="mt-4">
          <AllTasksTable
            tasks={tasks}
            activeUsers={visibleUsers}
            nameFor={nameFor}
            metrics={metrics}
            focusTaskId={focusTaskId}
            daysSinceActivityByTask={daysSinceActivityByTask}
            onOpen={(id) => setDetailTaskId(id)}
          />
        </TabsContent>
      </Tabs>

      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        activeUsers={assignableUsers}
        roleFor={roleFor}
        onSubmit={(form) => createMutation.mutate(form)}
        submitting={createMutation.isPending}
      />

      <TaskDetailDialog
        task={tasks.find((t) => t.id === detailTaskId) || null}
        open={!!detailTaskId}
        onOpenChange={(v) => setDetailTaskId(v ? detailTaskId : null)}
        currentUser={user}
        functionalRole={functionalRole}
        nameFor={nameFor}
        assignableUsers={assignableUsers}
        userMap={userMap}
        roleFor={roleFor}
        daysSinceActivity={detailTaskId ? daysSinceActivityByTask[detailTaskId] : undefined}
        onPostUpdate={(body, attachments) =>
          postUpdateMutation.mutateAsync({
            task: tasks.find((t) => t.id === detailTaskId),
            body,
            attachments,
          })
        }
        onEditComment={(comment, body) =>
          editCommentMutation.mutateAsync({ comment, body, taskId: detailTaskId })
        }
        onSubmit={() => submitMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        onApprove={() => approveMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        onSendBack={(note) =>
          sendBackMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), note })
        }
        onAttachToTask={(file) =>
          attachMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), file })
        }
        onEditTask={(form) =>
          editMutation.mutateAsync({ task: tasks.find((t) => t.id === detailTaskId), form })
        }
        onCancelTask={(reason) =>
          cancelMutation.mutateAsync({ task: tasks.find((t) => t.id === detailTaskId), reason })
        }
        onDeleteTask={() => deleteMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        busy={
          postUpdateMutation.isPending ||
          editCommentMutation.isPending ||
          submitMutation.isPending ||
          approveMutation.isPending ||
          sendBackMutation.isPending ||
          attachMutation.isPending ||
          editMutation.isPending ||
          cancelMutation.isPending ||
          deleteMutation.isPending
        }
      />
    </div>
  );
}

// ── Small building blocks ───────────────────────────────────────────────────
function CountCard({ label, value, icon: Icon, color }) {
  return (
    <Card>
      <CardContent className="pt-6 text-center">
        <Icon className={`w-5 h-5 mx-auto mb-1 ${color}`} />
        <p className="text-3xl font-bold">{value}</p>
        <p className="text-xs text-muted-foreground mt-1">{label}</p>
      </CardContent>
    </Card>
  );
}

function EmptyState({ text }) {
  return (
    <Card className="border-emerald-200 bg-emerald-50">
      <CardContent className="p-8 text-center">
        <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
        <p className="text-sm font-semibold text-emerald-700">{text}</p>
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }) {
  return (
    <Badge className={`border-0 ${STATUS_BADGE[status] || "bg-slate-100 text-slate-600"}`}>
      {STATUS_LABEL[status] || status}
    </Badge>
  );
}

function PriorityBadge({ priority }) {
  return (
    <Badge className={`border-0 ${PRIORITY_BADGE[priority] || PRIORITY_BADGE.normal}`}>
      {priority}
    </Badge>
  );
}

// Route to view a single source record, or null when the app has no
// id-addressable route for that entity type yet. Today there is no per-timecard
// record route (/timecard-approval is a review queue, not a single-timecard
// view), so this returns null and the chip renders as a plain label. Wire the
// mapping here once such a route exists — the chip picks it up automatically.
// (_type/_id are reserved for that future route mapping.)
function sourceEntityRoute(_type, _id) {
  return null;
}

// Display-only "From timecard" chip for source-linked tasks (Step 2 scope).
// Only source_entity_type === 'timecard' renders a chip; any other or null type
// shows nothing. This surfaces the linkage the migration adds — it does NOT
// create source-linked tasks (that flow lives in the origin lane).
function SourceChip({ task }) {
  if (task?.source_entity_type !== "timecard") return null;
  const to = sourceEntityRoute(task.source_entity_type, task.source_entity_id);
  const cls = "border-0 bg-violet-100 text-violet-700 gap-1 inline-flex items-center";
  const inner = (
    <>
      <Link2 className="w-3 h-3" /> From timecard
    </>
  );
  if (to) {
    return (
      <Link to={to} className="no-underline">
        <Badge className={`${cls} hover:bg-violet-200`} title="Open the source timecard">{inner}</Badge>
      </Link>
    );
  }
  return <Badge className={cls} title="Raised from a timecard">{inner}</Badge>;
}

function AttachmentsRow({ task }) {
  const files = Array.isArray(task.attachments) ? task.attachments : [];
  if (files.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 mt-2">
      {files.map((f, i) => (
        <a
          key={i}
          href={f.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline bg-blue-50 rounded px-2 py-1"
        >
          <Paperclip className="w-3 h-3" /> {f.name || "attachment"}
        </a>
      ))}
    </div>
  );
}

// Quiet "no update in N days" marker. Display only — no alert, no email, no
// escalation. Shown for open (non-terminal) tasks whose Postgres-derived
// days_since_activity is >= 3.
function SilenceMarker({ status, daysSinceActivity }) {
  const terminal = status === "approved" || status === "cancelled";
  if (terminal || daysSinceActivity == null || daysSinceActivity < 3) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title="No comment or status change recently">
      <Clock className="w-3 h-3" /> no update in {daysSinceActivity} day{daysSinceActivity === 1 ? "" : "s"}
    </span>
  );
}

// Card footer: attach a file to the task + open the discussion thread.
function CardFooterActions({ onAttach, onOpen, busy }) {
  return (
    <div className="flex flex-wrap items-center gap-3 mt-3">
      <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground">
        <Paperclip className="w-3.5 h-3.5" /> Attach
        <input
          type="file"
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onAttach(file);
            e.target.value = "";
          }}
        />
      </label>
      <button
        type="button"
        onClick={onOpen}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <MessageSquare className="w-3.5 h-3.5" /> Open thread / post update
      </button>
    </div>
  );
}

function QueueCard({ task, focused, daysSinceActivity, onSubmit, onAttach, onOpen, busy }) {
  const overdue = isOverdue(task);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={onOpen}
                className="font-semibold hover:underline text-left"
              >
                {task.title}
              </button>
              <PriorityBadge priority={task.priority} />
              <StatusBadge status={task.status} />
              <SourceChip task={task} />
              {overdue && (
                <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                  <Clock className="w-3 h-3" /> Overdue
                </Badge>
              )}
              <SilenceMarker status={task.status} daysSinceActivity={daysSinceActivity} />
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
            </p>
            {task.description && (
              <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">{task.description}</p>
            )}
            {task.status === "rework" && task.review_note && (
              <p className="text-xs text-red-600 mt-1">↩ Reviewer: {task.review_note}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              Due {task.due_date || "—"}
              {task.reviewer_id ? " · needs review to close" : " · you can self-close"}
            </p>
            <AttachmentsRow task={task} />
          </div>
          <Button size="sm" onClick={onSubmit} disabled={busy} className="gap-1.5 flex-shrink-0">
            {task.reviewer_id ? (
              <>
                <Send className="w-4 h-4" /> Submit
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" /> Mark done
              </>
            )}
          </Button>
        </div>
        <CardFooterActions onAttach={onAttach} onOpen={onOpen} busy={busy} />
      </CardContent>
    </Card>
  );
}

function ReviewCard({ task, assigneeName, focused, daysSinceActivity, onApprove, onSendBack, onOpen, busy }) {
  const [note, setNote] = useState("");
  const [sendingBack, setSendingBack] = useState(false);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={onOpen}
                className="font-semibold hover:underline text-left"
              >
                {task.title}
              </button>
              <PriorityBadge priority={task.priority} />
              <SourceChip task={task} />
              {task.rework_count > 0 && (
                <Badge className="bg-amber-100 text-amber-700 border-0">rework ×{task.rework_count}</Badge>
              )}
              <SilenceMarker status={task.status} daysSinceActivity={daysSinceActivity} />
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
            </p>
            {task.description && (
              <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">{task.description}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              Submitted by {assigneeName} · due {task.due_date || "—"}
            </p>
            <AttachmentsRow task={task} />
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground mt-2"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Open thread / post update
            </button>
          </div>
          <div className="flex flex-col gap-2 flex-shrink-0">
            <Button size="sm" onClick={onApprove} disabled={busy} className="gap-1.5 bg-emerald-600 hover:bg-emerald-700">
              <CheckCircle2 className="w-4 h-4" /> Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setSendingBack((v) => !v)}
              className="gap-1.5"
            >
              <Undo2 className="w-4 h-4" /> Send back
            </Button>
          </div>
        </div>
        {sendingBack && (
          <div className="mt-3 flex items-center gap-2">
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why is this going back? (required)"
              className="h-9 text-sm"
            />
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || !note.trim()}
              onClick={() => onSendBack(note.trim())}
            >
              Send back
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Per-person cycle-time rollups, computed from the v_task_metrics view: average
// days to close, on-time %, rework rate, and count currently overdue. Read-only.
function PerPersonRollup({ metrics, nameFor }) {
  const rows = useMemo(() => {
    const byPerson = new Map();
    for (const m of metrics) {
      const id = m.assignee;
      if (!id) continue;
      if (!byPerson.has(id)) byPerson.set(id, []);
      byPerson.get(id).push(m);
    }
    const out = [];
    for (const [id, list] of byPerson) {
      const closed = list.filter((m) => m.closed_at != null && m.days_to_close != null);
      const avgClose = closed.length
        ? closed.reduce((s, m) => s + Number(m.days_to_close || 0), 0) / closed.length
        : null;
      const onTime = closed.length
        ? Math.round((100 * closed.filter((m) => Number(m.days_late || 0) === 0).length) / closed.length)
        : null;
      const reworkRate = list.length
        ? Math.round((100 * list.filter((m) => Number(m.rework_count || 0) > 0).length) / list.length)
        : 0;
      const overdue = list.filter((m) => m.is_overdue === true).length;
      out.push({
        id,
        name: nameFor(id),
        total: list.length,
        avgClose: avgClose == null ? null : Math.round(avgClose * 10) / 10,
        onTime,
        reworkRate,
        overdue,
      });
    }
    return out.sort((a, b) => b.overdue - a.overdue || a.name.localeCompare(b.name));
  }, [metrics, nameFor]);

  if (rows.length === 0) return null;

  return (
    <Card className="mb-4">
      <CardContent className="pt-5">
        <p className="text-sm font-semibold mb-3">Per-person performance</p>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead className="text-right">Tasks</TableHead>
                <TableHead className="text-right">Avg days to close</TableHead>
                <TableHead className="text-right">On-time %</TableHead>
                <TableHead className="text-right">Rework rate</TableHead>
                <TableHead className="text-right">Overdue now</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.name}</TableCell>
                  <TableCell className="text-right text-sm">{r.total}</TableCell>
                  <TableCell className="text-right text-sm">{r.avgClose == null ? "—" : r.avgClose}</TableCell>
                  <TableCell className="text-right text-sm">{r.onTime == null ? "—" : `${r.onTime}%`}</TableCell>
                  <TableCell className="text-right text-sm">{r.reworkRate}%</TableCell>
                  <TableCell className={`text-right text-sm ${r.overdue > 0 ? "text-red-600 font-semibold" : ""}`}>
                    {r.overdue}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function AllTasksTable({ tasks, activeUsers, nameFor, metrics = [], focusTaskId, daysSinceActivityByTask = {}, onOpen }) {
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState("due_date");
  const [sortDir, setSortDir] = useState("asc");

  const rows = useMemo(() => {
    let r = [...tasks];
    if (assigneeFilter !== "all") r = r.filter((t) => t.assigned_to === assigneeFilter);
    if (statusFilter !== "all") r = r.filter((t) => t.status === statusFilter);
    r.sort((a, b) => {
      const av = a[sortBy] || "";
      const bv = b[sortBy] || "";
      const cmp = String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return r;
  }, [tasks, assigneeFilter, statusFilter, sortBy, sortDir]);

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(col);
      setSortDir("asc");
    }
  };
  const SortHead = ({ col, children }) => (
    <TableHead className="cursor-pointer select-none" onClick={() => toggleSort(col)}>
      {children} {sortBy === col ? (sortDir === "asc" ? "▲" : "▼") : ""}
    </TableHead>
  );

  return (
    <div>
      <PerPersonRollup metrics={metrics} nameFor={nameFor} />

      <div className="flex flex-wrap gap-3 items-center mb-4">
        <div className="flex items-center gap-2">
          <Label className="text-xs">Assignee</Label>
          <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
            <SelectTrigger className="w-44 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All assignees</SelectItem>
              {activeUsers.map((u) => (
                <SelectItem key={u.id} value={u.id}>{displayName(u)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs">Status</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {["pending", "submitted", "approved", "rework", "cancelled"].map((s) => (
                <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <SortHead col="title">Title</SortHead>
              <SortHead col="assigned_to">Assignee</SortHead>
              <SortHead col="priority">Priority</SortHead>
              <SortHead col="due_date">Due</SortHead>
              <SortHead col="status">Status</SortHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-8">
                  No tasks match these filters.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((t) => (
                <TableRow key={t.id} className={t.id === focusTaskId ? "bg-primary/5" : ""}>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => onOpen?.(t.id)}
                      className="font-medium hover:underline text-left"
                    >
                      {t.title}
                    </button>
                    <div className="text-xs text-muted-foreground line-clamp-1">{t.acceptance_criteria}</div>
                    <div className="mt-0.5">
                      <SilenceMarker status={t.status} daysSinceActivity={daysSinceActivityByTask[t.id]} />
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">{nameFor(t.assigned_to)}</TableCell>
                  <TableCell><PriorityBadge priority={t.priority} /></TableCell>
                  <TableCell className={`text-sm ${isOverdue(t) ? "text-red-600 font-medium" : ""}`}>
                    {t.due_date || "—"}
                  </TableCell>
                  <TableCell><StatusBadge status={t.status} /></TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

const EMPTY_TASK_FORM = {
  assigned_to: "",
  title: "",
  due_date: "",
  acceptance_criteria: "",
  reviewer_id: "",
  priority: "normal",
  description: "",
};

// Required: assignee, title, due date, acceptance criteria. The acceptance
// criteria gate is the whole point of the module — save is blocked without it.
// ONE predicate shared by create and edit so the two can never drift.
const taskFormValid = (form) =>
  !!(form.assigned_to && form.title.trim() && form.due_date && form.acceptance_criteria.trim());

// The task field layout, shared verbatim by CreateTaskDialog and EditTaskDialog:
// a task is edited through exactly the form it was created with.
function TaskFormFields({ form, set, activeUsers, roleFor }) {
  const acCritEmpty = !form.acceptance_criteria.trim();
  return (
    <div className="space-y-4">
      {/* Assign to (required) */}
      <div>
        <Label>Assign to <span className="text-red-500">*</span></Label>
        <Select value={form.assigned_to} onValueChange={(v) => set("assigned_to", v)}>
          <SelectTrigger><SelectValue placeholder="Choose a person" /></SelectTrigger>
          <SelectContent>
            {activeUsers.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                <div className="flex flex-col">
                  <span>{displayName(u)}</span>
                  <span className="text-xs text-muted-foreground">{roleFor(u)}</span>
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Title (required) */}
      <div>
        <Label>Title <span className="text-red-500">*</span></Label>
        <Input value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Short summary" />
      </div>

      {/* Due date (required) */}
      <div>
        <Label>Due date <span className="text-red-500">*</span></Label>
        <Input type="date" value={form.due_date} onChange={(e) => set("due_date", e.target.value)} />
      </div>

      {/* Acceptance criteria (required) — the core of the module */}
      <div>
        <Label>This is done when… <span className="text-red-500">*</span></Label>
        <Textarea
          value={form.acceptance_criteria}
          onChange={(e) => set("acceptance_criteria", e.target.value)}
          placeholder="Describe exactly what 'done' looks like."
          rows={3}
          className={acCritEmpty ? "border-red-300 focus-visible:ring-red-400" : ""}
        />
        {acCritEmpty && (
          <p className="text-xs text-red-500 mt-1">
            Required — a task without a clear definition of done can't be saved.
          </p>
        )}
      </div>

      {/* Reviewer (optional) */}
      <div>
        <Label>Reviewer <span className="text-muted-foreground text-xs">(optional — leave empty for self-close)</span></Label>
        <Select
          value={form.reviewer_id || "none"}
          onValueChange={(v) => set("reviewer_id", v === "none" ? "" : v)}
        >
          <SelectTrigger><SelectValue placeholder="No reviewer" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No reviewer (assignee self-closes)</SelectItem>
            {activeUsers.map((u) => (
              <SelectItem key={u.id} value={u.id}>{displayName(u)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Priority */}
      <div>
        <Label>Priority</Label>
        <Select value={form.priority} onValueChange={(v) => set("priority", v)}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="low">Low</SelectItem>
            <SelectItem value="normal">Normal</SelectItem>
            <SelectItem value="high">High</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* TODO(phase 2): add a "Category" dropdown here (e.g. compliance /
          billing / facilities). Intentionally NOT built in v1. */}

      {/* Description (optional) */}
      <div>
        <Label>Description <span className="text-muted-foreground text-xs">(optional)</span></Label>
        <Textarea
          value={form.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="Any extra context."
          rows={2}
        />
      </div>
    </div>
  );
}

function CreateTaskDialog({ open, onOpenChange, activeUsers, roleFor, onSubmit, submitting }) {
  const [form, setForm] = useState(EMPTY_TASK_FORM);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const canSubmit = taskFormValid(form) && !submitting;

  React.useEffect(() => {
    if (open) setForm(EMPTY_TASK_FORM);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Task</DialogTitle>
        </DialogHeader>

        <TaskFormFields form={form} set={set} activeUsers={activeUsers} roleFor={roleFor} />

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!canSubmit} onClick={() => onSubmit(form)}>
            {submitting ? "Creating…" : "Create Task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Edit an existing task. Same fields, same validation as create. The form is
// seeded from the task each time the dialog opens, so an abandoned edit never
// leaks into the next one.
function EditTaskDialog({ open, onOpenChange, task, activeUsers, userMap, roleFor, onSave, saving }) {
  const [form, setForm] = useState(EMPTY_TASK_FORM);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  React.useEffect(() => {
    if (!open || !task) return;
    setForm({
      assigned_to: task.assigned_to || "",
      title: task.title || "",
      due_date: task.due_date || "",
      acceptance_criteria: task.acceptance_criteria || "",
      reviewer_id: task.reviewer_id || "",
      priority: task.priority || "normal",
      description: task.description || "",
    });
  }, [open, task?.id]);

  // The picker list is the normal assignable set, PLUS whoever is already on the
  // task — otherwise reassigning a task held by someone since excluded from task
  // assignment would silently blank their name out of the dropdown.
  const pickerUsers = useMemo(() => {
    const list = [...(activeUsers || [])];
    for (const id of [task?.assigned_to, task?.reviewer_id]) {
      if (id && userMap?.[id] && !list.some((u) => u.id === id)) list.push(userMap[id]);
    }
    return list;
  }, [activeUsers, userMap, task?.assigned_to, task?.reviewer_id]);

  if (!task) return null;
  const canSave = taskFormValid(form) && !saving;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Task</DialogTitle>
        </DialogHeader>

        <TaskFormFields form={form} set={set} activeUsers={pickerUsers} roleFor={roleFor} />

        <p className="text-xs text-muted-foreground">
          Changing the assignee notifies the new person by email. Any other edit is
          recorded on the timeline only — nobody is emailed.
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button
            disabled={!canSave}
            onClick={async () => {
              try {
                await onSave(form);
                onOpenChange(false);
              } catch {
                // The mutation's onError already raised a toast — leave the
                // dialog open so the edit isn't silently lost.
              }
            }}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Soft close. A reason is REQUIRED — it becomes the task_event detail, so the
// timeline always says why the work stopped.
function CancelTaskDialog({ open, onOpenChange, task, onConfirm, working }) {
  const [reason, setReason] = useState("");

  React.useEffect(() => {
    if (!open) setReason("");
  }, [open]);

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) onOpenChange(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Ban className="h-5 w-5 text-amber-600" /> Cancel this task?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-left">
              <p className="text-sm text-muted-foreground">
                “{task?.title}” will be marked <span className="font-medium text-foreground">Cancelled</span>{" "}
                and drop out of everyone's queue. The task and its whole comment
                history are kept — nothing is deleted, and no email goes out.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="cancel-reason">Reason <span className="text-red-500">*</span></Label>
          <Textarea
            id="cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this task being cancelled?"
            rows={2}
          />
        </div>

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={working}>
            Keep task
          </Button>
          <Button
            variant="destructive"
            disabled={!reason.trim() || working}
            onClick={async () => {
              try {
                await onConfirm(reason.trim());
                onOpenChange(false);
              } catch {
                // onError toasted — keep the dialog open with the typed reason.
              }
            }}
          >
            {working ? "Cancelling…" : "Cancel task"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// Hard delete — irreversible, executive_director / app_manager only. Typing the
// confirm phrase is the brake; a mis-click can never destroy a thread.
const DELETE_PHRASE = "DELETE";

function DeleteTaskDialog({ open, onOpenChange, task, onConfirm, working }) {
  const [confirmText, setConfirmText] = useState("");

  React.useEffect(() => {
    if (!open) setConfirmText("");
  }, [open]);

  const canDelete = confirmText.trim().toUpperCase() === DELETE_PHRASE && !working;

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) onOpenChange(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-red-700">
            <Trash2 className="h-5 w-5" /> Delete this task permanently?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              <div className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2">
                <p className="text-sm font-semibold text-red-900">
                  This permanently removes “{task?.title}” and its ENTIRE comment
                  and activity history. This cannot be undone.
                </p>
              </div>
              {task?.status === "approved" && (
                <p className="text-sm font-medium text-amber-700">
                  Heads up: this task was already completed and approved. Deleting it
                  erases the record that the work was done.
                </p>
              )}
              <p className="text-sm text-muted-foreground">
                If you only want it out of the queue, use{" "}
                <span className="font-medium text-foreground">Cancel task</span> instead —
                that keeps the history. To delete anyway, type{" "}
                <span className="font-semibold text-foreground">{DELETE_PHRASE}</span> below.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="task-delete-confirm">Type {DELETE_PHRASE} to confirm</Label>
          <Input
            id="task-delete-confirm"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={DELETE_PHRASE}
            autoComplete="off"
          />
        </div>

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={working}>
            Keep task
          </Button>
          <Button
            className="bg-red-600 text-white hover:bg-red-700"
            disabled={!canDelete}
            onClick={() => { onConfirm(); onOpenChange(false); }}
          >
            {working ? "Deleting…" : "Delete permanently"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── Task detail + unified timeline ──────────────────────────────────────────

// Display an ISO timestamp in Pacific time (standing TZ rule: display formatting
// uses America/Los_Angeles explicitly). Bare timestamps are normalized to UTC
// first (CLAUDE.md §15).
function fmtWhen(iso) {
  if (!iso) return "";
  const hasZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  const norm = hasZone ? iso : `${iso}Z`;
  try {
    return new Date(norm).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

// Human line for a task_event row. actor_id null = the scheduled sweep (System).
function eventLine(ev, nameOf) {
  const who = ev.actor_id ? nameOf(ev.actor_id) : "System";
  const selfClosed = (ev.detail || "").includes("self-closed");
  switch (ev.event) {
    case "created": return `${who} created this task`;
    case "submitted": return selfClosed ? `${who} completed this task (no reviewer)` : `${who} submitted for review`;
    case "approved": return selfClosed ? null : `${who} approved this task`;
    case "sent_back": return `${who} sent it back${ev.detail ? `: ${ev.detail}` : ""}`;
    case "edited": return `${who} edited this task${ev.detail ? `: ${ev.detail}` : ""}`;
    case "reminded": return `Reminder sent${ev.detail ? ` (${ev.detail})` : ""}`;
    case "escalated": return `Escalated${ev.detail ? ` (${ev.detail})` : ""}`;
    case "cancelled": return `${who} cancelled this task`;
    default: return `${who} · ${ev.event}`;
  }
}

function TaskDetailDialog({
  task, open, onOpenChange, currentUser, functionalRole, nameFor, assignableUsers, userMap,
  roleFor, daysSinceActivity, onPostUpdate, onEditComment, onSubmit, onApprove, onSendBack,
  onAttachToTask, onEditTask, onCancelTask, onDeleteTask, busy,
}) {
  const qc = useQueryClient();
  const taskId = task?.id || null;
  const [editOpen, setEditOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Thread = task_comment rows + task_event rows for this task, fetched together.
  const { data: thread = { comments: [], events: [] }, isLoading } = useQuery({
    queryKey: ["task-thread", taskId],
    enabled: !!taskId && open,
    staleTime: 3000,
    queryFn: async () => {
      const [comments, events] = await Promise.all([
        base44.entities.TaskComment.filter({ task_id: taskId }, "created_at", 1000).catch(() => []),
        base44.entities.TaskEvent.filter({ task_id: taskId }, "created_at", 1000).catch(() => []),
      ]);
      return {
        comments: Array.isArray(comments) ? comments : [],
        events: Array.isArray(events) ? events : [],
      };
    },
  });

  // Opening the thread = the viewer has "seen" it → resolve their unresolved
  // task_comment alert so the next comment re-arms an email (Step 4 throttle).
  React.useEffect(() => {
    if (!open || !taskId || !currentUser?.id) return;
    markTaskCommentsViewed(base44, { taskId, viewerId: currentUser.id }).then(() => {
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
    });
  }, [open, taskId, currentUser?.id, qc]);

  // Merge into ONE chronological timeline, oldest→newest (newest last, chat
  // style). approved-on-self-close returns null from eventLine and is dropped so
  // a self-close reads as a single "completed" line.
  const timeline = useMemo(() => {
    const items = [];
    for (const c of thread.comments) {
      items.push({ kind: "comment", id: `c_${c.id}`, at: c.created_at, comment: c });
    }
    for (const e of thread.events) {
      const line = eventLine(e, nameFor);
      if (line) items.push({ kind: "event", id: `e_${e.id}`, at: e.created_at, line });
    }
    items.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
    return items;
  }, [thread, nameFor]);

  if (!task) return null;

  const isAssignee = currentUser?.id && currentUser.id === task.assigned_to;
  const isReviewer = currentUser?.id && currentUser.id === task.reviewer_id;
  const canSubmit = isAssignee && ["pending", "rework"].includes(task.status);
  const canReview = isReviewer && task.status === "submitted";

  // Edit / cancel / delete standing. A terminal task (approved / cancelled) is
  // no longer editable or cancellable — for a mis-filed one, delete is the only
  // remaining lever. Users with no standing at all see none of these controls.
  const terminal = task.status === "approved" || task.status === "cancelled";
  const mayEdit = !terminal && canEditTask(task, currentUser, functionalRole);
  const mayCancel = !terminal && canCancelTask(task, currentUser, functionalRole);
  const mayDelete = canDeleteTask(functionalRole);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap pr-6">
            {task.title}
            <PriorityBadge priority={task.priority} />
            <StatusBadge status={task.status} />
            <SourceChip task={task} />
            {isOverdue(task) && (
              <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                <Clock className="w-3 h-3" /> Overdue
              </Badge>
            )}
            <SilenceMarker status={task.status} daysSinceActivity={daysSinceActivity} />
          </DialogTitle>
          {(mayEdit || mayCancel || mayDelete) && (
            <div className="flex flex-wrap items-center gap-1 pt-1">
              {mayEdit && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => setEditOpen(true)} className="h-7 gap-1.5 px-2 text-xs"
                >
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </Button>
              )}
              {mayCancel && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => setCancelOpen(true)} className="h-7 gap-1.5 px-2 text-xs"
                >
                  <Ban className="w-3.5 h-3.5" /> Cancel task
                </Button>
              )}
              {mayDelete && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => setDeleteOpen(true)}
                  className="h-7 gap-1.5 px-2 text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </Button>
              )}
            </div>
          )}
        </DialogHeader>

        {/* Task facts */}
        <div className="text-sm space-y-1">
          <p><span className="font-medium">Done when:</span> {task.acceptance_criteria}</p>
          {task.description && (
            <p className="text-xs text-muted-foreground whitespace-pre-wrap">{task.description}</p>
          )}
          <p className="text-xs text-muted-foreground">
            Assignee: {nameFor(task.assigned_to)}
            {" · "}Reviewer: {task.reviewer_id ? nameFor(task.reviewer_id) : "— (self-close)"}
            {" · "}Due {task.due_date || "—"}
          </p>
          <AttachmentsRow task={task} />
        </div>

        {/* Unified timeline */}
        <div className="border-t pt-3 mt-1">
          <p className="text-xs font-semibold text-muted-foreground mb-2">Activity</p>
          {isLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : timeline.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 text-center">No activity yet. Post the first update below.</p>
          ) : (
            <div className="space-y-3">
              {timeline.map((item) =>
                item.kind === "event" ? (
                  <TimelineEvent key={item.id} when={fmtWhen(item.at)} line={item.line} />
                ) : (
                  <TimelineComment
                    key={item.id}
                    comment={item.comment}
                    authorName={nameFor(item.comment.author_id)}
                    canEdit={canEditComment(item.comment, currentUser?.id)}
                    onEdit={(body) => onEditComment(item.comment, body)}
                    busy={busy}
                  />
                ),
              )}
            </div>
          )}
        </div>

        {/* Composer + role actions */}
        <TaskComposer
          key={taskId}
          taskId={taskId}
          canSubmit={canSubmit}
          canReview={canReview}
          hasReviewer={!!task.reviewer_id}
          onPostUpdate={onPostUpdate}
          onSubmit={onSubmit}
          onApprove={onApprove}
          onSendBack={onSendBack}
          onAttachToTask={onAttachToTask}
          uploadedBy={currentUser?.email}
          busy={busy}
        />

        {mayEdit && (
          <EditTaskDialog
            open={editOpen}
            onOpenChange={setEditOpen}
            task={task}
            activeUsers={assignableUsers}
            userMap={userMap}
            roleFor={roleFor}
            onSave={onEditTask}
            saving={busy}
          />
        )}
        {mayCancel && (
          <CancelTaskDialog
            open={cancelOpen}
            onOpenChange={setCancelOpen}
            task={task}
            onConfirm={onCancelTask}
            working={busy}
          />
        )}
        {mayDelete && (
          <DeleteTaskDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            task={task}
            onConfirm={onDeleteTask}
            working={busy}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TimelineEvent({ when, line }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="w-1.5 h-1.5 rounded-full bg-slate-300 flex-shrink-0" />
      <span>{line}</span>
      <span className="text-slate-400">· {when}</span>
    </div>
  );
}

function TimelineComment({ comment, authorName, canEdit, onEdit, busy }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body || "");
  const files = Array.isArray(comment.attachments) ? comment.attachments : [];

  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{authorName}</span>
        <span className="text-xs text-slate-400">
          {fmtWhen(comment.created_at)}
          {comment.edited_at ? " · edited" : ""}
        </span>
      </div>
      {editing ? (
        <div className="mt-1 space-y-2">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} className="text-sm" />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || !draft.trim()}
              onClick={async () => {
                await onEdit(draft.trim());
                setEditing(false);
              }}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setDraft(comment.body || ""); setEditing(false); }}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm mt-0.5 whitespace-pre-wrap">{comment.body}</p>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-1.5">
              {files.map((f, i) => (
                <a
                  key={i}
                  href={f.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline bg-blue-50 rounded px-2 py-1"
                >
                  <Paperclip className="w-3 h-3" /> {f.name || "attachment"}
                </a>
              ))}
            </div>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => { setDraft(comment.body || ""); setEditing(true); }}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mt-1"
            >
              <Pencil className="w-3 h-3" /> Edit
            </button>
          )}
        </>
      )}
    </div>
  );
}

// Composer for the detail dialog: post a progress update (comment, no status
// change) with optional attachments, plus the viewer's role action (submit /
// approve / send back). On submit, any staged comment text is posted first, so
// "submit with a comment attached" works in one click.
function TaskComposer({
  taskId, canSubmit, canReview, hasReviewer,
  onPostUpdate, onSubmit, onApprove, onSendBack, onAttachToTask, uploadedBy, busy,
}) {
  const { toast } = useToast();
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [sendingBack, setSendingBack] = useState(false);
  const [sendBackNote, setSendBackNote] = useState("");

  const reset = () => { setBody(""); setAttachments([]); };

  const handleUpload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadFileToSupabase(file, "uploadStaffDocument", { primary_entity_id: taskId });
      if (!res.success) throw new Error(res.error || "Upload failed");
      setAttachments((prev) => [
        ...prev,
        { name: res.filename, url: res.file_url, uploaded_at: new Date().toISOString(), uploaded_by: uploadedBy },
      ]);
    } catch (e) {
      toast({ title: "Upload failed", description: e.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const post = async () => {
    if (!body.trim() && attachments.length === 0) return;
    await onPostUpdate(body.trim(), attachments);
    reset();
  };

  // Submit for review / mark done. Posts the composer text as a comment first if
  // present (Step 2: "optionally with a comment attached").
  const submit = async () => {
    if (body.trim() || attachments.length > 0) {
      await onPostUpdate(body.trim(), attachments);
      reset();
    }
    onSubmit();
  };

  return (
    <div className="border-t pt-3 mt-1 space-y-2">
      <Label className="text-xs">Post an update</Label>
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Report progress here — this notifies the others but does not submit for review."
        rows={2}
        className="text-sm"
      />
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 rounded px-2 py-1">
              <Paperclip className="w-3 h-3" /> {f.name}
              <button type="button" onClick={() => setAttachments((p) => p.filter((_, j) => j !== i))}>
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground">
          <Paperclip className="w-3.5 h-3.5" /> {uploading ? "Uploading…" : "Attach"}
          <input
            type="file"
            className="hidden"
            disabled={busy || uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleUpload(file);
              e.target.value = "";
            }}
          />
        </label>
        <Button size="sm" variant="outline" disabled={busy || uploading || (!body.trim() && attachments.length === 0)} onClick={post} className="gap-1.5">
          <MessageSquare className="w-4 h-4" /> Post update
        </Button>

        <div className="flex-1" />

        {canSubmit && (
          <Button size="sm" disabled={busy || uploading} onClick={submit} className="gap-1.5">
            {hasReviewer ? <><Send className="w-4 h-4" /> Submit for review</> : <><CheckCircle2 className="w-4 h-4" /> Mark done</>}
          </Button>
        )}
        {canReview && (
          <>
            <Button size="sm" disabled={busy} onClick={onApprove} className="gap-1.5 bg-emerald-600 hover:bg-emerald-700">
              <CheckCircle2 className="w-4 h-4" /> Approve
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setSendingBack((v) => !v)} className="gap-1.5">
              <Undo2 className="w-4 h-4" /> Send back
            </Button>
          </>
        )}
      </div>

      {canReview && sendingBack && (
        <div className="flex items-center gap-2">
          <Input
            value={sendBackNote}
            onChange={(e) => setSendBackNote(e.target.value)}
            placeholder="Why is this going back? (required)"
            className="h-9 text-sm"
          />
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || !sendBackNote.trim()}
            onClick={() => {
              onSendBack(sendBackNote.trim());
              setSendBackNote("");
              setSendingBack(false);
            }}
          >
            Send back
          </Button>
        </div>
      )}
    </div>
  );
}

import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useSearchParams } from "react-router-dom";
import { format } from "date-fns";
import {
  Plus, Paperclip, Send, CheckCircle2, Undo2, Clock, AlertTriangle,
  Inbox, ListChecks, StickyNote, Loader2,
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import { useToast } from "@/components/ui/use-toast";
import { roleDisplayName } from "@/lib/permissions";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import {
  createTaskAlert,
  resolveTaskAlerts,
  writeTaskEvent,
  TASK_ALERT_TYPES,
} from "@/lib/taskAlerts";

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
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  const focusTaskId = searchParams.get("task");

  const [tab, setTab] = useState(focusTaskId ? "all" : "queue");
  const [createOpen, setCreateOpen] = useState(false);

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
  // Users offered in the "Assign to" / "Reviewer" dropdowns: active AND not
  // opted out via exclude_from_task_assignment. This is deliberately LOCAL to
  // the Tasks page and applied ONLY to those two pickers — `activeUsers` (and
  // `userMap` / `nameFor`) stay unfiltered so flagged users still resolve by
  // name on existing tasks and remain in the All Tasks assignee filter. The
  // flag has no effect anywhere else in the CRM. (Pre-migration the column is
  // undefined, so this is a no-op until the migration is applied.)
  const assignableUsers = useMemo(
    () => activeUsers.filter((u) => !u.exclude_from_task_assignment),
    [activeUsers],
  );
  const roleByEmail = useMemo(
    () => Object.fromEntries(assignments.map((a) => [a.user_email, a.assigned_role])),
    [assignments],
  );
  const roleFor = (u) => {
    const r = u ? roleByEmail[u.email] : null;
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
      await base44.entities.Task.update(task.id, {
        status: "rework",
        review_note: note,
        reviewed_at: new Date().toISOString(),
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

  // v1 "add note": appended to the task description as a timestamped line. There
  // is no dedicated task_note table in v1.
  // TODO(phase 2): move notes to a proper task_note / activity table instead of
  // appending to the description field.
  const noteMutation = useMutation({
    mutationFn: async ({ task, note }) => {
      const stamp = `[${format(new Date(), "MMM d, h:mma")} · ${user?.email || "me"}] ${note}`;
      const next = task.description ? `${task.description}\n${stamp}` : stamp;
      await base44.entities.Task.update(task.id, { description: next });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      toast({ title: "Note added" });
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
                  onSubmit={() => submitMutation.mutate(t)}
                  onAttach={(file) => attachMutation.mutate({ task: t, file })}
                  onNote={(note) => noteMutation.mutate({ task: t, note })}
                  busy={submitMutation.isPending || attachMutation.isPending || noteMutation.isPending}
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
                  onApprove={() => approveMutation.mutate(t)}
                  onSendBack={(note) => sendBackMutation.mutate({ task: t, note })}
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
            activeUsers={activeUsers}
            nameFor={nameFor}
            metrics={metrics}
            focusTaskId={focusTaskId}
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

// Inline note / attach controls shared by My Queue rows.
function InlineActions({ onAttach, onNote, busy }) {
  const [note, setNote] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2 mt-3">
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
      <div className="flex items-center gap-1.5 flex-1 min-w-[200px]">
        <Input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Add a note…"
          className="h-8 text-xs"
        />
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={busy || !note.trim()}
          onClick={() => {
            onNote(note.trim());
            setNote("");
          }}
        >
          <StickyNote className="w-3.5 h-3.5" />
        </Button>
      </div>
    </div>
  );
}

function QueueCard({ task, focused, onSubmit, onAttach, onNote, busy }) {
  const overdue = isOverdue(task);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold">{task.title}</span>
              <PriorityBadge priority={task.priority} />
              <StatusBadge status={task.status} />
              {overdue && (
                <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                  <Clock className="w-3 h-3" /> Overdue
                </Badge>
              )}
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
        <InlineActions onAttach={onAttach} onNote={onNote} busy={busy} />
      </CardContent>
    </Card>
  );
}

function ReviewCard({ task, assigneeName, focused, onApprove, onSendBack, busy }) {
  const [note, setNote] = useState("");
  const [sendingBack, setSendingBack] = useState(false);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold">{task.title}</span>
              <PriorityBadge priority={task.priority} />
              {task.rework_count > 0 && (
                <Badge className="bg-amber-100 text-amber-700 border-0">rework ×{task.rework_count}</Badge>
              )}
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

function AllTasksTable({ tasks, activeUsers, nameFor, metrics = [], focusTaskId }) {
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
                    <div className="font-medium">{t.title}</div>
                    <div className="text-xs text-muted-foreground line-clamp-1">{t.acceptance_criteria}</div>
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

function CreateTaskDialog({ open, onOpenChange, activeUsers, roleFor, onSubmit, submitting }) {
  const empty = {
    assigned_to: "",
    title: "",
    due_date: "",
    acceptance_criteria: "",
    reviewer_id: "",
    priority: "normal",
    description: "",
  };
  const [form, setForm] = useState(empty);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // Required: assignee, title, due date, acceptance criteria. The acceptance
  // criteria gate is the whole point of the module — submit is blocked without it.
  const acCritEmpty = !form.acceptance_criteria.trim();
  const canSubmit =
    form.assigned_to && form.title.trim() && form.due_date && !acCritEmpty && !submitting;

  React.useEffect(() => {
    if (open) setForm(empty);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Task</DialogTitle>
        </DialogHeader>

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
                Required — a task without a clear definition of done can't be created.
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

import React, { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Camera, CheckCircle, Clock, AlertTriangle, Filter, FileText, ExternalLink, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  attachmentList, countTasks, filterTasks, groupByKind, isDone, isLate, isOpen,
  sortByDue, statusLabel, taskLabel, kindLabel, taskLink,
} from "@/lib/careHomeTasks";
import { addTaskPhoto, loadHomeTasks } from "@/lib/careHomeTasksApi";

function StatusBadge({ task, today }) {
  if (isDone(task)) {
    return <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Done</Badge>;
  }
  if (isLate(task, today)) {
    return <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Late</Badge>;
  }
  return <Badge className="bg-amber-100 text-amber-700 text-xs gap-1"><Clock className="w-3 h-3" />{statusLabel(task)}</Badge>;
}

function TaskRow({ task, today, showKind, onPhoto, uploading }) {
  const fileRef = useRef();
  const files = attachmentList(task);
  return (
    <div className="border border-border rounded-lg p-3 mb-2" data-testid="care-home-task-row">
      <div className="flex items-start justify-between gap-3 mb-1">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium">{taskLabel(task)}</p>
          <p className="text-xs text-muted-foreground">
            {showKind ? `${kindLabel(task)} · ` : ""}
            {task.due_date ? `Due ${String(task.due_date).slice(0, 10)}` : "No due date"}
          </p>
        </div>
        <StatusBadge task={task} today={today} />
      </div>

      {files.length > 0 && (
        <div className="my-2 space-y-1 bg-muted/30 rounded p-2">
          {files.map((url, i) => (
            <StorageLink
              key={i}
              value={url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 text-xs text-blue-600 hover:underline"
            >
              <FileText className="w-3 h-3" />
              Photo {i + 1}
            </StorageLink>
          ))}
        </div>
      )}

      <div className="flex items-center gap-3 justify-end">
        {isOpen(task) && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onPhoto(task, f);
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="text-xs text-muted-foreground hover:text-primary transition-colors flex items-center gap-1 disabled:opacity-50"
            >
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
              {uploading ? "Adding photo..." : "Add photo"}
            </button>
          </>
        )}
        <Link to={taskLink(task)} className="text-xs text-primary hover:underline flex items-center gap-1">
          Open task <ExternalLink className="w-3 h-3" />
        </Link>
      </div>
    </div>
  );
}

/**
 * The home's tasks from the live `task` table (by facility_id; row security
 * decides what this login sees). `grouped` = the Checklist layout (one card per
 * kind); otherwise a flat list (To-Do). A photo is added to the task's
 * attachments and never closes the task.
 */
export default function CareHomeTaskList({ careHome, grouped = false, defaultFilter = "all", emptyText, taskTypes = null, dueOn = null, repairsOnly = false }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filter, setFilter] = useState(defaultFilter);
  const [uploadingId, setUploadingId] = useState(null);
  const facilityId = careHome?.facility_id || null;
  const today = todayLA();

  const { data: allTasks = [], isLoading, isError } = useQuery({
    queryKey: ["care-home-tasks", facilityId],
    queryFn: () => loadHomeTasks(facilityId),
    enabled: !!facilityId,
  });

  const photo = useMutation({
    mutationFn: ({ task, file }) => addTaskPhoto(task, file),
    onMutate: ({ task }) => setUploadingId(task.id),
    onSettled: () => setUploadingId(null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["care-home-tasks", facilityId] });
      toast({ title: "Photo added", description: "The task stays open until it is finished on its own page." });
    },
    onError: (err) => {
      toast({ title: "Photo not added", description: err?.message || "Please try again.", variant: "destructive" });
    },
  });

  if (!facilityId) {
    return <EmptyState icon={CheckCircle} title="No tasks" description="This home is not linked to a facility, so it has no tasks." />;
  }
  if (isLoading) {
    return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (isError) {
    return <EmptyState icon={AlertTriangle} title="Could not load tasks" description="Please reload the page." />;
  }

  // taskTypes narrows to some kinds (Maintenance = walkthrough repairs); dueOn to one day (Daily Operations).
  const tasks = allTasks.filter((t) =>
    (!taskTypes || taskTypes.includes(t.task_type)) &&
    // repairsOnly (Maintenance): a walkthrough task counts only when it went to Maintenance (_is_repair, see careHomeTasksApi).
    (!repairsOnly || t.task_type !== "walkthrough_item" || t._is_repair) &&
    (!dueOn || String(t.due_date || "").slice(0, 10) === dueOn));
  const counts = countTasks(tasks, today);
  const shown = sortByDue(filterTasks(tasks, filter, today));
  const pct = counts.total > 0 ? Math.round((counts.done / counts.total) * 100) : 0;
  const onPhoto = (task, file) => photo.mutate({ task, file });

  const rows = (list, showKind) => list.map((t) => (
    <TaskRow key={t.id} task={t} today={today} showKind={showKind} onPhoto={onPhoto} uploading={uploadingId === t.id} />
  ));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
        {[
          { label: "Total", value: counts.total, color: "text-foreground" },
          { label: "Open", value: counts.open, color: "text-amber-600" },
          { label: "Late", value: counts.late, color: "text-red-600" },
          { label: "Done", value: counts.done, color: "text-green-600" },
        ].map((s) => (
          <Card key={s.label}>
            <CardContent className="p-3 text-center">
              <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="h-2 bg-muted rounded-full overflow-hidden">
        <div className="h-full bg-green-500 transition-all rounded-full" style={{ width: `${pct}%` }} />
      </div>

      <div className="flex items-center gap-2">
        <Filter className="w-3.5 h-3.5 text-muted-foreground" />
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="h-7 text-xs w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All ({counts.total})</SelectItem>
            <SelectItem value="open">Open ({counts.open})</SelectItem>
            <SelectItem value="late">Late ({counts.late})</SelectItem>
            <SelectItem value="done">Done ({counts.done})</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">{shown.length} shown</span>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon={CheckCircle} title="No tasks" description={emptyText || "No tasks match this filter."} />
      ) : grouped ? (
        groupByKind(shown).map(([group, list]) => (
          <Card key={group}>
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-sm">
                {group} <span className="text-xs font-normal text-muted-foreground ml-1">({list.length})</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-2">{rows(list, false)}</CardContent>
          </Card>
        ))
      ) : (
        <div>{rows(shown, true)}</div>
      )}
    </div>
  );
}

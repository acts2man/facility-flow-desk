import React, { useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { format } from "date-fns";
import { Camera, CheckCircle, Clock, AlertTriangle, Filter, FileText, Download } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";

const today = format(new Date(), "yyyy-MM-dd");

function TaskRow({ task, uploadMutation, currentUser }) {
  const fileRef = useRef();
  const isLate = !task.completed_flag && task.due_date < today;

  return (
    <div className="border border-border rounded-lg p-3 mb-2">
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium">{task.task_type}</p>
          <p className="text-xs text-muted-foreground">Due: {task.due_date}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {task.completed_flag ? (
            <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Done</Badge>
          ) : isLate ? (
            <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Late</Badge>
          ) : (
            <Badge className="bg-amber-100 text-amber-700 text-xs gap-1"><Clock className="w-3 h-3" />Pending</Badge>
          )}
        </div>
      </div>

      {/* Attachments */}
      {(task.attachments || []).length > 0 && (
        <div className="mb-2 space-y-1 bg-muted/30 rounded p-2">
          {task.attachments.map((url, i) => {
            const fileName = url.split('/').pop().split('?')[0] || "Document";
            return (
              <StorageLink
                key={i}
                value={url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-xs text-blue-600 hover:underline"
              >
                <FileText className="w-3 h-3" />
                {fileName}
              </StorageLink>
            );
          })}
        </div>
      )}

      {/* Action buttons */}
      {!task.completed_flag && (
        <div className="flex items-center gap-2 justify-end">
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={e => {
            if (e.target.files?.[0]) uploadMutation.mutate({ taskId: task.id, file: e.target.files[0] });
          }} />
          <button onClick={() => fileRef.current?.click()} className="text-xs text-muted-foreground hover:text-primary transition-colors flex items-center gap-1">
            <Camera className="w-3.5 h-3.5" /> Add photo
          </button>
        </div>
      )}
    </div>
  );
}

export default function ToDoTab({ careHome }) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = React.useState("all");
  const { data: currentUser } = useQuery({ queryKey: ["me"], queryFn: () => base44.auth.me() });

  const { data: tasks = [], isLoading } = useQuery({
    queryKey: ["todo-tasks", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter({ care_home_id: careHome.id }, "-due_date", 500)
        .then(all => all.filter(t => 
          !t.task_type?.includes(":") && !t.task_type?.startsWith("facility") ||
          (t.task_type?.startsWith("facility_task") || t.task_type === "facility_task")
        )),
    enabled: !!careHome?.id,
  });

  const uploadMutation = useMutation({
    mutationFn: async ({ taskId, file }) => {
      const ext = (file.name || "file").split(".").pop();
      const path = `care-home/${taskId}/${Date.now()}-0.${ext}`;
      const { error: uploadError } = await supabase.storage.from(BUCKETS.CARE_HOME_FILES).upload(path, file, { upsert: false });
      if (uploadError) throw new Error(uploadError.message);
      const res = { file_url: supabase.storage.from(BUCKETS.CARE_HOME_FILES).getPublicUrl(path).data.publicUrl };
      const task = tasks.find(t => t.id === taskId);
      await base44.entities.ComplianceTask.update(taskId, {
        completed_flag: true,
        status: "completed",
        completed_datetime: new Date().toISOString(),
        completed_by: currentUser?.email,
        attachments: [...(task?.attachments || []), res.file_url],
      });
    },
    onSuccess: () => qc.invalidateQueries(["todo-tasks"]),
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  const filtered = tasks.filter(t => {
    if (statusFilter === "pending") return !t.completed_flag;
    if (statusFilter === "completed") return t.completed_flag;
    if (statusFilter === "late") return !t.completed_flag && t.due_date < today;
    return true;
  });

  const completedCount = tasks.filter(t => t.completed_flag).length;
  const lateCount = tasks.filter(t => !t.completed_flag && t.due_date < today).length;
  const pendingCount = tasks.filter(t => !t.completed_flag).length;
  const pct = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* Summary */}
      <div className="grid grid-cols-4 gap-3">
        {[
          { label: "Total", value: tasks.length, color: "text-foreground" },
          { label: "Pending", value: pendingCount, color: "text-amber-600" },
          { label: "Late", value: lateCount, color: "text-red-600" },
          { label: "Done", value: completedCount, color: "text-green-600" },
        ].map(s => (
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

      {/* Filter */}
      <div className="flex items-center gap-2">
        <Filter className="w-3.5 h-3.5 text-muted-foreground" />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-7 text-xs w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All ({tasks.length})</SelectItem>
            <SelectItem value="pending">Pending ({pendingCount})</SelectItem>
            <SelectItem value="late">Late ({lateCount})</SelectItem>
            <SelectItem value="completed">Completed ({completedCount})</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Tasks */}
      {filtered.length === 0 ? (
        <EmptyState icon={CheckCircle} title="No tasks" description="No to-do items match this filter." />
      ) : (
        <div>
          {filtered.map(t => (
            <TaskRow key={t.id} task={t} uploadMutation={uploadMutation} currentUser={currentUser} />
          ))}
        </div>
      )}
    </div>
  );
}
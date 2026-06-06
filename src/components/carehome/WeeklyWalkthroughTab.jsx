import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { ClipboardCheck, AlertTriangle, CheckCircle, Clock, Filter } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";
const today = format(new Date(), "yyyy-MM-dd");

function WalkthroughRow({ task }) {
  const isLate = !task.completed_flag && task.due_date < today;

  return (
    <div className="flex items-center justify-between py-3 border-b border-border last:border-0 gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{task.task_type.replace("Weekly Walkthrough: ", "")}</p>
        <p className="text-xs text-muted-foreground">Due: {format(new Date(task.due_date + "T00:00:00"), "MMM d, yyyy")}</p>
        {task.attachments?.length > 0 && <p className="text-xs text-muted-foreground mt-1">{task.attachments.length} attachment(s)</p>}
      </div>
      <div className="shrink-0">
        {task.completed_flag ? (
          <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Completed</Badge>
        ) : isLate ? (
          <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Late</Badge>
        ) : (
          <Badge className="bg-amber-100 text-amber-700 text-xs gap-1"><Clock className="w-3 h-3" />Pending</Badge>
        )}
      </div>
    </div>
  );
}

export default function WeeklyWalkthroughTab({ careHome }) {
  const [statusFilter, setStatusFilter] = useState("all");

  const { data: tasks = [], isLoading } = useQuery({
    queryKey: ["weekly-walkthrough", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter(
        { care_home_id: careHome.id },
        "-due_date",
        500
      ).then(t => t.filter(x => x.task_type?.startsWith("Weekly Walkthrough:"))),
    enabled: !!careHome?.id,
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  const filtered = tasks.filter(t => {
    if (statusFilter === "pending") return !t.completed_flag;
    if (statusFilter === "completed") return t.completed_flag;
    if (statusFilter === "late") return !t.completed_flag && t.due_date < today;
    return true;
  });

  const pendingCount = tasks.filter(t => !t.completed_flag).length;
  const completedCount = tasks.filter(t => t.completed_flag).length;
  const lateCount = tasks.filter(t => !t.completed_flag && t.due_date < today).length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Pending", value: pendingCount, color: "text-amber-600" },
          { label: "Completed", value: completedCount, color: "text-green-600" },
          { label: "Late", value: lateCount, color: "text-red-600" },
        ].map(s => (
          <Card key={s.label}>
            <CardContent className="p-3 text-center">
              <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-muted-foreground">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <Filter className="w-3.5 h-3.5 text-muted-foreground" />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-7 text-xs w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All ({tasks.length})</SelectItem>
            <SelectItem value="pending">Pending ({pendingCount})</SelectItem>
            <SelectItem value="completed">Completed ({completedCount})</SelectItem>
            <SelectItem value="late">Late ({lateCount})</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={ClipboardCheck} title="No walkthroughs" description="No weekly walkthroughs match this filter." />
      ) : (
        <Card>
          <CardContent className="p-4">
            {filtered.map(t => (
              <WalkthroughRow key={t.id} task={t} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
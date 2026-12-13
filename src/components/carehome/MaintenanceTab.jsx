import React, { useState, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Wrench, CheckCircle, Clock, AlertTriangle, Filter, FileText, Image } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";
import StorageLink from "@/components/ui/StorageLink";
import SignedImage from "@/components/ui/SignedImage";

const today = format(new Date(), "yyyy-MM-dd");

function MaintenanceRow({ task }) {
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
            <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Fixed</Badge>
          ) : isLate ? (
            <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Overdue</Badge>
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
    </div>
  );
}

export default function MaintenanceTab({ careHome }) {
  const [statusFilter, setStatusFilter] = useState("all");

  const slug = careHome?.name
    ? careHome.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    : null;

  const { data: tasks = [], isLoading } = useQuery({
    queryKey: ["maintenance-tasks", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter({ care_home_id: careHome.id }, "-due_date", 500)
        .then(all => all.filter(t => t.task_type?.startsWith("Maintenance:") || t.task_type?.startsWith("maintenance"))),
    enabled: !!careHome?.id,
  });

  const { data: photos = [], isLoading: photosLoading } = useQuery({
    queryKey: ["maintenance-photos", slug],
    queryFn: () =>
      base44.entities.CareHomeFile.filter({
        care_home_slug: slug,
        section_slug: "maintenance",
      }),
    enabled: !!slug,
  });

  if (isLoading || photosLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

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
          { label: "Overdue", value: lateCount, color: "text-red-600" },
          { label: "Fixed", value: completedCount, color: "text-green-600" },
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
            <SelectItem value="late">Overdue ({lateCount})</SelectItem>
            <SelectItem value="completed">Fixed ({completedCount})</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Tasks */}
      {filtered.length === 0 ? (
        <EmptyState icon={Wrench} title="No maintenance items" description="No maintenance tasks match this filter." />
      ) : (
        <div>
          {filtered.map(t => (
            <MaintenanceRow key={t.id} task={t} />
          ))}
        </div>
      )}

      {/* Facility Condition Photos */}
      {photos.length > 0 && (
        <Card className="border-primary/20 bg-primary/5 mt-6">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <Image className="w-4 h-4 text-primary" />
              Facility Condition Photos ({photos.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {photos.map(photo => (
                <StorageLink
                  key={photo.id}
                  value={photo.file_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group relative overflow-hidden rounded-lg bg-muted aspect-square"
                >
                  <SignedImage
                    src={photo.file_url}
                    alt={photo.file_name}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                  />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                    <span className="text-white text-xs font-medium">View</span>
                  </div>
                </StorageLink>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format } from "date-fns";
import { Calendar, Clock, AlertTriangle, CheckCircle, Filter } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";

const today = format(new Date(), "yyyy-MM-dd");

function AppointmentRow({ appointment }) {
  const isLate = !appointment.completed_flag && appointment.due_date < today;
  const isPending = !appointment.completed_flag;

  return (
    <div className="flex items-center justify-between py-3 border-b border-border last:border-0 gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{appointment.task_type.replace("Appointment: ", "")}</p>
        <p className="text-xs text-muted-foreground">Due: {format(new Date(appointment.due_date + "T00:00:00"), "MMM d, yyyy")}</p>
      </div>
      <div className="shrink-0">
        {appointment.completed_flag ? (
          <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Done</Badge>
        ) : isLate ? (
          <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Late</Badge>
        ) : (
          <Badge className="bg-blue-100 text-blue-700 text-xs gap-1"><Clock className="w-3 h-3" />Scheduled</Badge>
        )}
      </div>
    </div>
  );
}

export default function AppointmentsTab({ careHome }) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");

  const { data: appointments = [], isLoading } = useQuery({
    queryKey: ["appointments", careHome?.id],
    queryFn: () =>
      base44.entities.ComplianceTask.filter(
        { care_home_id: careHome.id },
        "-due_date",
        500
      ).then(tasks => tasks.filter(t => t.task_type?.startsWith("Appointment:"))),
    enabled: !!careHome?.id,
  });

  if (isLoading) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;

  const filtered = appointments.filter(a => {
    if (statusFilter === "pending") return !a.completed_flag;
    if (statusFilter === "completed") return a.completed_flag;
    if (statusFilter === "late") return !a.completed_flag && a.due_date < today;
    return true;
  });

  const pendingCount = appointments.filter(a => !a.completed_flag).length;
  const completedCount = appointments.filter(a => a.completed_flag).length;
  const lateCount = appointments.filter(a => !a.completed_flag && a.due_date < today).length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Scheduled", value: pendingCount, color: "text-blue-600" },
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
            <SelectItem value="all">All ({appointments.length})</SelectItem>
            <SelectItem value="pending">Scheduled ({pendingCount})</SelectItem>
            <SelectItem value="completed">Completed ({completedCount})</SelectItem>
            <SelectItem value="late">Late ({lateCount})</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={Calendar} title="No appointments" description="No appointments match this filter." />
      ) : (
        <Card>
          <CardContent className="p-4">
            {filtered.map(a => (
              <AppointmentRow key={a.id} appointment={a} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
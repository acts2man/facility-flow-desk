import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { format, startOfDay, endOfDay } from "date-fns";
import { CheckCircle, Camera, Clock, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import CareHomeFilesSection from "@/components/carehome/CareHomeFilesSection";

export default function DailyOpsTab({ careHome }) {
  const today = format(new Date(), "yyyy-MM-dd");
  const startOfToday = startOfDay(new Date()).toISOString();
  const endOfToday = endOfDay(new Date()).toISOString();

  const { data: tasks = [] } = useQuery({
    queryKey: ["daily-tasks", careHome?.id, today],
    queryFn: () => base44.entities.ComplianceTask.filter({ care_home_id: careHome.id, due_date: today }),
    enabled: !!careHome?.id,
  });
  const { data: activities = [] } = useQuery({
    queryKey: ["daily-activities", careHome?.id, today],
    queryFn: () => base44.entities.Activity.filter({ care_home_id: careHome.id }, "-scheduled_datetime", 50),
    enabled: !!careHome?.id,
  });
  const { data: incidents = [] } = useQuery({
    queryKey: ["daily-incidents", careHome?.id, today],
    queryFn: () => base44.entities.IncidentReport.filter({ care_home_id: careHome.id }, "-reported_at", 5),
    enabled: !!careHome?.id,
  });

  const completedTasks = tasks.filter(t => t.completed_flag);
  const taskPct = tasks.length > 0 ? Math.round((completedTasks.length / tasks.length) * 100) : 0;
  const todayActivities = activities.filter(a => a.scheduled_datetime >= startOfToday && a.scheduled_datetime <= endOfToday);
  const activitiesWithPhotos = todayActivities.filter(a => a.photos?.length > 0);
  const photoPct = todayActivities.length > 0 ? Math.round((activitiesWithPhotos.length / todayActivities.length) * 100) : 0;
  const todayIncidents = incidents.filter(i => i.reported_at >= startOfToday);

  const stats = [
    { label: "Task Completion", value: `${taskPct}%`, sub: `${completedTasks.length}/${tasks.length} done`, icon: CheckCircle, color: "text-green-600", bg: "bg-green-100" },
    { label: "Photo Coverage", value: `${photoPct}%`, sub: `${activitiesWithPhotos.length}/${todayActivities.length} with photos`, icon: Camera, color: "text-blue-600", bg: "bg-blue-100" },
    { label: "Activities Today", value: todayActivities.length, sub: "scheduled today", icon: Clock, color: "text-amber-600", bg: "bg-amber-100" },
    { label: "New Incidents", value: todayIncidents.length, sub: "reported today", icon: AlertTriangle, color: "text-red-600", bg: "bg-red-100" },
  ];

  return (
    <div className="space-y-6">
      <CareHomeFilesSection careHome={careHome} sectionSlug="daily-operations" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map(s => {
          const Icon = s.icon;
          return (
            <Card key={s.label}>
              <CardContent className="p-4 flex items-center gap-3">
                <div className={`p-2 rounded-lg ${s.bg} shrink-0`}><Icon className={`w-4 h-4 ${s.color}`} /></div>
                <div>
                  <p className="text-xs text-muted-foreground">{s.label}</p>
                  <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
                  <p className="text-xs text-muted-foreground">{s.sub}</p>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        {/* Tasks */}
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">Today's Compliance Tasks</CardTitle>
            </div>
            <div className="h-1.5 bg-muted rounded-full mt-2">
              <div className="h-full bg-green-500 rounded-full transition-all" style={{ width: `${taskPct}%` }} />
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No tasks today.</p>
            ) : (
              <div className="divide-y divide-border">
                {tasks.map(t => (
                  <div key={t.id} className="flex items-center justify-between px-4 py-2.5 gap-2">
                    <div>
                      <p className="text-sm font-medium">{t.task_type}</p>
                      <p className="text-xs text-muted-foreground">{t.client_name || "Facility-wide"}</p>
                    </div>
                    <Badge className={`text-xs ${t.completed_flag ? "bg-green-100 text-green-700" : t.status === "late" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>
                      {t.completed_flag ? "Complete" : t.status}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Activities */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Today's Activities</CardTitle></CardHeader>
          <CardContent className="p-0">
            {todayActivities.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No activities today.</p>
            ) : (
              <div className="divide-y divide-border">
                {todayActivities.map(a => (
                  <div key={a.id} className="flex items-center justify-between px-4 py-2.5 gap-2">
                    <div>
                      <p className="text-sm font-medium">{a.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {a.scheduled_datetime ? format(new Date(a.scheduled_datetime), "h:mm a") : "—"} · {a.residents_involved?.length || 0} residents
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {a.photos?.length > 0 && <Badge variant="secondary" className="text-xs">{a.photos.length} photos</Badge>}
                      <Badge className={`text-xs ${a.status === "published" ? "bg-green-100 text-green-700" : "bg-muted text-muted-foreground"}`}>{a.status}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Automation stub */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Daily Automations</CardTitle></CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground italic">Automation panel temporarily disabled for maintenance. Compliance checks are still running automatically in the background.</p>
        </CardContent>
      </Card>
    </div>
  );
}
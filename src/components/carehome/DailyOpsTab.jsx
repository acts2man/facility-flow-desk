import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertTriangle, Calendar } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import CareHomeTaskList from "@/components/carehome/CareHomeTaskList";
import { laDateOf, todayLA } from "@/lib/dateLA";
import { apptDate, appointmentTitle, loadHomeAppointments } from "@/lib/careHomeAppointments";

// Daily Operations: today's tasks for this home (live `task` rows due today), today's appointments
// (resident_transportation for the residents placed here) and incidents reported today (incident_report).
// It used to read the retired ComplianceTask and Activity tables and always showed nothing.
export default function DailyOpsTab({ careHome, residents = [] }) {
  const today = todayLA();
  const ids = residents.map((r) => r.id).sort();
  const byId = Object.fromEntries(residents.map((r) => [r.id, r]));

  const { data: appts = [] } = useQuery({
    queryKey: ["care-home-appointments", careHome?.facility_id, ids.join(",")],
    queryFn: () => loadHomeAppointments(ids),
    enabled: ids.length > 0,
  });
  const { data: incidents = [] } = useQuery({
    queryKey: ["daily-incidents", careHome?.id, today],
    queryFn: () => base44.entities.IncidentReport.filter({ care_home_id: careHome.id }, "-reported_at", 20),
    enabled: !!careHome?.id,
  });

  const todayAppts = appts.filter((a) => apptDate(a) === today && a.status !== "cancelled");
  const todayIncidents = incidents.filter((i) => i.reported_at && laDateOf(i.reported_at) === today);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Tasks due today</CardTitle></CardHeader>
        <CardContent>
          <CareHomeTaskList careHome={careHome} dueOn={today} emptyText="No tasks due today for this home." />
        </CardContent>
      </Card>

      <div className="grid md:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Calendar className="w-4 h-4" />Today's appointments ({todayAppts.length})</CardTitle></CardHeader>
          <CardContent className="p-0">
            {todayAppts.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No appointments today.</p>
            ) : (
              <div className="divide-y divide-border">
                {todayAppts.map((a) => {
                  const r = byId[a.resident_id];
                  return (
                    <div key={a.id} className="flex items-center justify-between px-4 py-2.5 gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{appointmentTitle(a)}</p>
                        <p className="text-xs text-muted-foreground">
                          {a.appointment_time || "No time"} · <Link className="text-primary hover:underline" to={`/residents/${a.resident_id}?tab=transportation`}>{r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() : "Resident"}</Link>
                        </p>
                      </div>
                      <Badge variant="outline" className="text-xs capitalize">{a.status || "scheduled"}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><AlertTriangle className="w-4 h-4" />Incidents reported today ({todayIncidents.length})</CardTitle></CardHeader>
          <CardContent className="p-0">
            {todayIncidents.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No incidents reported today.</p>
            ) : (
              <div className="divide-y divide-border">
                {todayIncidents.map((i) => (
                  <div key={i.id} className="px-4 py-2.5">
                    <p className="text-sm font-medium">{i.incident_type || "Incident"}</p>
                    <p className="text-xs text-muted-foreground line-clamp-2">{i.description}</p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}


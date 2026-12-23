import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Calendar, Clock, AlertTriangle, CheckCircle, Filter, XCircle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/EmptyState";
import { todayLA } from "@/lib/dateLA";
import {
  apptDate, appointmentTitle, filterAppointments, isUpcoming, loadHomeAppointments, needsOutcome, sortAppointments,
} from "@/lib/careHomeAppointments";

function StatusBadge({ a, today }) {
  if (a.status === "completed") return <Badge className="bg-green-100 text-green-700 text-xs gap-1"><CheckCircle className="w-3 h-3" />Completed</Badge>;
  if (a.status === "cancelled") return <Badge className="bg-muted text-muted-foreground text-xs gap-1"><XCircle className="w-3 h-3" />Cancelled</Badge>;
  if (needsOutcome(a, today)) return <Badge className="bg-red-100 text-red-700 text-xs gap-1"><AlertTriangle className="w-3 h-3" />Needs outcome</Badge>;
  return <Badge className="bg-blue-100 text-blue-700 text-xs gap-1"><Clock className="w-3 h-3" />Scheduled</Badge>;
}

function AppointmentRow({ a, resident, today }) {
  const name = resident ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() : "Resident";
  return (
    <div className="flex items-start justify-between py-3 border-b border-border last:border-0 gap-3" data-testid="care-home-appt-row">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium">{appointmentTitle(a)}</p>
        <p className="text-xs text-muted-foreground">
          {apptDate(a) || "No date"}{a.appointment_time ? ` · ${a.appointment_time}` : ""}
          {a.destination && a.destination !== appointmentTitle(a) ? ` · ${a.destination}` : ""}
        </p>
        <Link to={`/residents/${a.resident_id}?tab=transportation`} className="text-xs text-primary hover:underline">{name}</Link>
      </div>
      <div className="shrink-0"><StatusBadge a={a} today={today} /></div>
    </div>
  );
}

/** `residents` = the residents placed in this home (worked out by the care-home page). */
export default function AppointmentsTab({ careHome, residents = [] }) {
  const [filter, setFilter] = useState("upcoming");
  const today = todayLA();
  const ids = residents.map((r) => r.id).sort();
  const byId = Object.fromEntries(residents.map((r) => [r.id, r]));

  const { data: appts = [], isLoading, isError } = useQuery({
    queryKey: ["care-home-appointments", careHome?.facility_id, ids.join(",")],
    queryFn: () => loadHomeAppointments(ids),
    enabled: ids.length > 0,
  });

  if (isLoading && ids.length > 0) return <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  if (isError) return <EmptyState icon={AlertTriangle} title="Could not load appointments" description="Please reload the page." />;

  const counts = {
    upcoming: appts.filter((a) => isUpcoming(a, today)).length,
    needs_outcome: appts.filter((a) => needsOutcome(a, today)).length,
    completed: appts.filter((a) => a.status === "completed").length,
    cancelled: appts.filter((a) => a.status === "cancelled").length,
  };
  const shown = sortAppointments(filterAppointments(appts, filter, today), filter);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Upcoming", value: counts.upcoming, color: "text-blue-600" },
          { label: "Needs outcome", value: counts.needs_outcome, color: "text-red-600" },
          { label: "Completed", value: counts.completed, color: "text-green-600" },
        ].map((s) => (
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
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="h-7 text-xs w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="upcoming">Upcoming ({counts.upcoming})</SelectItem>
            <SelectItem value="needs_outcome">Needs outcome ({counts.needs_outcome})</SelectItem>
            <SelectItem value="completed">Completed ({counts.completed})</SelectItem>
            <SelectItem value="cancelled">Cancelled ({counts.cancelled})</SelectItem>
            <SelectItem value="all">All ({appts.length})</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon={Calendar} title="No appointments" description={residents.length === 0 ? "No residents are placed in this home." : "No appointments match this filter. Appointments are added on each resident's Transportation tab."} />
      ) : (
        <Card><CardContent className="p-4">
          {shown.map((a) => <AppointmentRow key={a.id} a={a} resident={byId[a.resident_id]} today={today} />)}
        </CardContent></Card>
      )}
    </div>
  );
}

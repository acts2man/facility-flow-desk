import React, { useMemo } from "react";
import { summarizeMainHomes } from "@/lib/occupancyCounts";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Kanban, Users, Home, CalendarCheck2, ChevronRight, FileText, MapPin, ClipboardList
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";
import { useAuth } from "@/lib/AuthContext";

function StatCard({ icon: Icon, label, value, sub, accent }) {
  return (
    <Card>
      <CardContent className="p-5 flex items-start gap-4">
        <div className={`p-2.5 rounded-lg ${accent || "bg-primary/10"}`}>
          <Icon className={`w-4 h-4 ${accent ? "text-white" : "text-primary"}`} />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-1">{label}</p>
          <p className="text-2xl font-bold text-foreground">{value ?? "—"}</p>
          {sub && <p className="text-xs text-muted-foreground mt-1">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function QuickLink({ label, to, icon: Icon }) {
  return (
    <Link to={to} className="flex items-center justify-between p-4 border rounded-lg bg-card hover:bg-accent transition-colors">
      <div className="flex items-center gap-3">
        <Icon className="w-4 h-4 text-primary" />
        <span className="text-sm font-medium">{label}</span>
      </div>
      <ChevronRight className="w-4 h-4 text-muted-foreground" />
    </Link>
  );
}

const PIPELINE_STATUSES = ["new", "pre_assess_scheduled", "pre_assess_complete", "in_person_scheduled", "in_person_complete", "facility_tour", "decision_pending"];

export default function PlacementAgentDashboard({ user }) {
  const { user: authUser } = useAuth();

  const { data: residents = [] }  = useQuery({ queryKey: ["residents", "all"],   queryFn: () => base44.entities.Resident.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"],  queryFn: () => base44.entities.Facility.list() });
  const { data: beds = [] }       = useQuery({ queryKey: ["all-beds"],    queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] }      = useQuery({ queryKey: ["all-rooms"],   queryFn: () => base44.entities.Room.list() });
  const { data: assignments = [] } = useQuery({ queryKey: ["assignments"], queryFn: () => base44.entities.Assignment.list() });

  // Pipeline = residents currently in a placement workflow
  const pipelineResidents = useMemo(() =>
    residents.filter(r => PIPELINE_STATUSES.includes(r.status)),
    [residents]
  );

  // My leads (assigned to me)
  const myLeads = useMemo(() =>
    residents.filter(r => r.assigned_agent === authUser?.email && PIPELINE_STATUSES.includes(r.status)),
    [residents, authUser]
  );

  // Shared rule (src/lib/occupancyCounts.js): bookable openings in main homes,
  // the same number as the Vacancy Tracker and the main dashboard.
  const vacantBeds = useMemo(() => summarizeMainHomes(facilities, rooms, beds, assignments).vacant, [facilities, rooms, beds, assignments]);

  return (
    <div>
      <PageHeader title="Placement Dashboard" description="Leads, pipeline, assessments, and facility matching" />

      <TaskDashboardCards />

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Pipeline Overview</h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard icon={Kanban}  label="Total in Pipeline"  value={pipelineResidents.length} accent="bg-primary" />
        <StatCard icon={Users}   label="My Leads"           value={myLeads.length} />
        <StatCard icon={Home}    label="Facilities"         value={facilities.length} />
        <StatCard icon={MapPin}  label="Available Beds"     value={vacantBeds} />
      </div>

      {/* My active leads */}
      {myLeads.length > 0 && (
        <>
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Active Leads ({myLeads.length})</h2>
          <Card className="mb-8">
            <CardContent className="pt-4">
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {myLeads.map(r => (
                  <Link key={r.id} to={`/residents/${r.id}`} className="flex items-center justify-between p-2 rounded hover:bg-accent">
                    <div className="flex items-center gap-3">
                      <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                        {r.first_name?.charAt(0)}
                      </div>
                      <span className="text-sm">{r.first_name} {r.last_name}</span>
                    </div>
                    <Badge variant="outline" className="text-xs">{r.status?.replace(/_/g, " ")}</Badge>
                  </Link>
                ))}
              </div>
            </CardContent>
          </Card>
        </>
      )}

      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Placement Tools</h2>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { label: "Placement Pipeline",  to: "/pipeline",          icon: Kanban },
          { label: "Resident Directory",  to: "/residents",         icon: Users },
          { label: "Facility Matching",   to: "/facility-matching", icon: MapPin },
          { label: "Backfill Planning",   to: "/backfill",          icon: CalendarCheck2 },
          { label: "Occupancy View",      to: "/occupancy",         icon: Home },
          { label: "Assignments",         to: "/assignments",       icon: ClipboardList },
        ].map(item => <QuickLink key={item.to} {...item} />)}
      </div>
    </div>
  );
}
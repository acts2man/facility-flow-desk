import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ClipboardCheck } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { format } from "date-fns";

const STATUS_COLORS = {
  planned: "bg-blue-100 text-blue-700",
  pending: "bg-amber-100 text-amber-700",
  completed: "bg-emerald-100 text-emerald-700",
  cancelled: "bg-gray-100 text-gray-600",
};

export default function BackfillPlans() {
  const navigate = useNavigate();

  const { data: plans = [], isLoading } = useQuery({
    queryKey: ["backfill-plans"],
    queryFn: () => base44.entities.BackfillPlan.list(),
  });
  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list() });
  const { data: leads = [] } = useQuery({ queryKey: ["leads"], queryFn: () => base44.entities.Lead.list() });

  const bedMap = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const leadMap = useMemo(() => Object.fromEntries(leads.map(l => [l.id, l])), [leads]);

  const sorted = useMemo(() =>
    [...plans].sort((a, b) => new Date(a.expected_vacancy_date) - new Date(b.expected_vacancy_date)),
    [plans]
  );

  return (
    <div>
      <PageHeader title="Backfill Plans" description="Track upcoming vacancies and incoming residents" />

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : sorted.length === 0 ? (
            <EmptyState icon={ClipboardCheck} title="No backfill plans yet" description="Mark a resident as vacating to create a plan." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Facility</TableHead>
                  <TableHead>Room / Bed</TableHead>
                  <TableHead>Outgoing Resident</TableHead>
                  <TableHead>Expected Vacancy</TableHead>
                  <TableHead>Incoming Lead</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Notes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map(plan => {
                  const bed = bedMap[plan.bed_id];
                  const room = bed ? roomMap[bed.room_id] : null;
                  const facility = room ? facilityMap[room.facility_id] : null;
                  const outgoing = residentMap[plan.outgoing_resident_id];
                  const incoming = plan.incoming_lead_id ? leadMap[plan.incoming_lead_id] : null;

                  return (
                    <TableRow
                      key={plan.id}
                      className="cursor-pointer hover:bg-muted/50"
                      onClick={() => navigate(`/backfill/${plan.id}`)}
                    >
                      <TableCell className="text-sm font-medium">{facility?.name || "—"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {room ? `Room ${room.room_number}` : "—"}
                        {bed ? ` / Bed ${bed.bed_label}` : ""}
                      </TableCell>
                      <TableCell className="text-sm">
                        {outgoing ? `${outgoing.first_name} ${outgoing.last_name}` : "—"}
                      </TableCell>
                      <TableCell className="text-sm">
                        {plan.expected_vacancy_date
                          ? format(new Date(plan.expected_vacancy_date), "MMM d, yyyy")
                          : "—"}
                      </TableCell>
                      <TableCell className="text-sm">
                        {incoming ? (
                          <span className="font-medium">{incoming.first_name} {incoming.last_name}</span>
                        ) : (
                          <span className="text-muted-foreground italic">Unassigned</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs capitalize ${STATUS_COLORS[plan.status] || ""}`}>
                          {plan.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-sm text-muted-foreground max-w-[200px] truncate">
                        {plan.notes || "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
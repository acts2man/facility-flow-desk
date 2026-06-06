import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, Link, useNavigate } from "react-router-dom";
import { ArrowLeft, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";

const STATUS_COLORS = {
  planned: "bg-blue-100 text-blue-700",
  pending: "bg-amber-100 text-amber-700",
  completed: "bg-emerald-100 text-emerald-700",
  cancelled: "bg-gray-100 text-gray-600",
};

const LEAD_STAGE_COLORS = {
  new: "bg-slate-100 text-slate-700",
  in_progress: "bg-blue-100 text-blue-700",
  qualified: "bg-amber-100 text-amber-700",
  placed: "bg-emerald-100 text-emerald-700",
  closed_lost: "bg-red-100 text-red-600",
};

export default function BackfillPlanDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [assignLeadOpen, setAssignLeadOpen] = useState(false);
  const [selectedLeadId, setSelectedLeadId] = useState("");
  const [newStatus, setNewStatus] = useState("");

  const { data: plan, isLoading } = useQuery({
    queryKey: ["backfill-plan", id],
    queryFn: () => base44.entities.BackfillPlan.filter({ id }).then(r => r[0]),
    enabled: !!id,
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

  const bed = plan ? bedMap[plan.bed_id] : null;
  const room = bed ? roomMap[bed.room_id] : null;
  const facility = room ? facilityMap[room.facility_id] : null;
  const outgoing = plan ? residentMap[plan.outgoing_resident_id] : null;
  const incomingLead = plan?.incoming_lead_id ? leadMap[plan.incoming_lead_id] : null;

  // Leads not already placed
  const availableLeads = useMemo(
    () => leads.filter(l => l.status !== "placed" && l.status !== "closed_lost"),
    [leads]
  );

  const assignLeadMutation = useMutation({
    mutationFn: (leadId) => base44.entities.BackfillPlan.update(id, { incoming_lead_id: leadId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backfill-plan", id] });
      qc.invalidateQueries({ queryKey: ["backfill-plans"] });
      setAssignLeadOpen(false);
      setSelectedLeadId("");
      toast({ title: "Lead assigned" });
    },
  });

  const removeLeadMutation = useMutation({
    mutationFn: () => base44.entities.BackfillPlan.update(id, { incoming_lead_id: null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backfill-plan", id] });
      qc.invalidateQueries({ queryKey: ["backfill-plans"] });
      toast({ title: "Lead removed" });
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: (status) => base44.entities.BackfillPlan.update(id, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backfill-plan", id] });
      qc.invalidateQueries({ queryKey: ["backfill-plans"] });
      toast({ title: "Status updated" });
    },
  });

  if (isLoading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  if (!plan) {
    return <div className="text-center py-16 text-muted-foreground">Plan not found.</div>;
  }

  return (
    <div>
      <Link to="/backfill" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Back to Backfill Plans
      </Link>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold">
              {facility?.name || "—"} — Bed {bed?.bed_label || "—"}
            </h1>
            <Badge variant="outline" className={`text-xs capitalize ${STATUS_COLORS[plan.status] || ""}`}>
              {plan.status}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            Room {room?.room_number || "—"} · Expected vacancy{" "}
            {plan.expected_vacancy_date ? format(new Date(plan.expected_vacancy_date), "MMM d, yyyy") : "—"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={plan.status} onValueChange={(v) => updateStatusMutation.mutate(v)}>
            <SelectTrigger className="w-36 h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="planned">Planned</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Bed info */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Bed Information</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <Row label="Facility" value={facility?.name} />
            <Row label="Room" value={room ? `Room ${room.room_number}` : null} />
            <Row label="Bed" value={bed ? `Bed ${bed.bed_label}` : null} />
            <Row label="Expected Vacancy" value={plan.expected_vacancy_date ? format(new Date(plan.expected_vacancy_date), "MMM d, yyyy") : null} />
          </CardContent>
        </Card>

        {/* Outgoing resident */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Outgoing Resident</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {outgoing ? (
              <>
                <Row label="Name" value={`${outgoing.first_name} ${outgoing.last_name}`} />
                <Row label="View">
                  <Link to={`/residents/${outgoing.id}`} className="text-xs text-primary hover:underline">
                    Open resident record →
                  </Link>
                </Row>
              </>
            ) : (
              <p className="text-sm text-muted-foreground italic">No outgoing resident linked.</p>
            )}
          </CardContent>
        </Card>

        {/* Incoming lead */}
        <Card className="md:col-span-2">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium text-muted-foreground">Incoming Lead</CardTitle>
            {!incomingLead ? (
              <Button size="sm" variant="outline" onClick={() => setAssignLeadOpen(true)}>
                <UserPlus className="w-3.5 h-3.5 mr-1.5" />Assign Lead
              </Button>
            ) : (
              <Button size="sm" variant="ghost" className="text-destructive h-7" onClick={() => removeLeadMutation.mutate()}>
                <X className="w-3.5 h-3.5 mr-1" />Remove
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {incomingLead ? (
              <div className="flex items-center justify-between">
                <div>
                  <Link to={`/leads/${incomingLead.id}`} className="font-medium text-primary hover:underline">
                    {incomingLead.first_name} {incomingLead.last_name}
                  </Link>
                  {incomingLead.care_level && (
                    <p className="text-xs text-muted-foreground capitalize mt-0.5">{incomingLead.care_level} care</p>
                  )}
                </div>
                <Badge variant="outline" className={`text-xs capitalize ${LEAD_STAGE_COLORS[incomingLead.status] || ""}`}>
                  {incomingLead.status?.replace("_", " ")}
                </Badge>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground italic">No lead assigned yet. Click "Assign Lead" to link one.</p>
            )}
          </CardContent>
        </Card>

        {/* Notes */}
        {plan.notes && (
          <Card className="md:col-span-2">
            <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Notes</CardTitle></CardHeader>
            <CardContent>
              <p className="text-sm whitespace-pre-wrap">{plan.notes}</p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Assign Lead Dialog */}
      <Dialog open={assignLeadOpen} onOpenChange={setAssignLeadOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Assign Incoming Lead</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Select the lead you plan to place in this bed.</p>
            <div>
              <Label>Lead</Label>
              <Select value={selectedLeadId} onValueChange={setSelectedLeadId}>
                <SelectTrigger><SelectValue placeholder="Choose a lead" /></SelectTrigger>
                <SelectContent>
                  {availableLeads.map(l => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.first_name} {l.last_name}
                      {l.care_level ? ` (${l.care_level})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAssignLeadOpen(false)}>Cancel</Button>
            <Button
              onClick={() => assignLeadMutation.mutate(selectedLeadId)}
              disabled={!selectedLeadId || assignLeadMutation.isPending}
            >
              {assignLeadMutation.isPending ? "Saving..." : "Assign"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Row({ label, value, children }) {
  if (!children && !value) return null;
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-muted-foreground">{label}</span>
      {children || <span className="text-sm font-medium">{value}</span>}
    </div>
  );
}
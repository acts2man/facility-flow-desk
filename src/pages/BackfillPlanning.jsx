import React, { useMemo, useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { differenceInCalendarDays, format, parseISO } from "date-fns";
import {
  RefreshCw, Search, CheckCircle2, AlertCircle, Link2Off, UserPlus,
  Building2, CalendarClock, Users
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { toast } from "@/components/ui/use-toast";
import { pickableFacilities } from "@/lib/facilityPicker";
import { residentSearchText } from "@/lib/residentName";

// ─── Constants ────────────────────────────────────────────────────────────────

const PRIORITY_STYLES = {
  urgent: "bg-red-100 text-red-700 border-red-200",
  high:   "bg-orange-100 text-orange-700 border-orange-200",
  medium: "bg-yellow-100 text-yellow-700 border-yellow-200",
  low:    "bg-gray-100 text-gray-500 border-gray-200",
};

const VACANCY_REASON_LABELS = {
  moving_out:          "Moving Out",
  end_of_life:         "End of Life",
  offsite_long_term:   "Offsite Long-Term",
  pending_eviction:    "Pending Eviction",
  other:               "Other",
};

const POTENTIAL_STATUS_STYLES = {
  new:       "bg-blue-100 text-blue-700",
  contacted: "bg-purple-100 text-purple-700",
  screening: "bg-amber-100 text-amber-700",
  ready:     "bg-emerald-100 text-emerald-700",
  on_hold:   "bg-gray-100 text-gray-500",
  converted: "bg-primary/10 text-primary",
  closed:    "bg-red-100 text-red-700",
};

// ─── Countdown badge ──────────────────────────────────────────────────────────
function CountdownBadge({ date }) {
  if (!date) return null;
  const days = differenceInCalendarDays(parseISO(date), new Date());
  const label = days < 0 ? `${Math.abs(days)}d overdue` : days === 0 ? "Today" : `${days}d`;
  const color = days < 0 ? "bg-red-100 text-red-700 border-red-200" :
                days <= 7 ? "bg-orange-100 text-orange-700 border-orange-200" :
                            "bg-yellow-100 text-yellow-700 border-yellow-200";
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full border font-medium ${color}`}>{label}</span>
  );
}

// ─── Stat card ────────────────────────────────────────────────────────────────
function StatCard({ label, value, color = "text-foreground" }) {
  return (
    <Card>
      <CardContent className="p-4 text-center">
        <p className={`text-2xl font-bold ${color}`}>{value}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
      </CardContent>
    </Card>
  );
}

// ─── Vacancy Card (drop target) ───────────────────────────────────────────────
function VacancyCard({ vacancy, facilityMap, roomMap, bedMap, assignedPotential, onUnlink, onDrop, candidates = [] }) {
  const [dragOver, setDragOver] = useState(false);
  const facility = facilityMap[vacancy.llc_id] || {};
  const room     = roomMap[vacancy.assigned_room_id] || {};
  const bed      = vacancy.assigned_bed_id ? bedMap[vacancy.assigned_bed_id] : null;
  const isLinked = !!vacancy.backfill_potential_resident_id;

  return (
    <div
      onDragOver={e => { if (!isLinked) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={e => {
        e.preventDefault();
        setDragOver(false);
        if (!isLinked) {
          const potentialId = e.dataTransfer.getData("potentialId");
          if (potentialId) onDrop(vacancy, potentialId);
        }
      }}
      className={`rounded-lg border transition-all ${
        dragOver
          ? "border-primary bg-primary/5 shadow-md ring-2 ring-primary/30"
          : isLinked
          ? "border-emerald-200 bg-emerald-50/40"
          : "border-border bg-card"
      }`}
    >
      <div className="p-4 space-y-2">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="font-semibold text-sm text-foreground">
              {vacancy.first_name} {vacancy.last_name}
            </p>
            <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
              <Building2 className="w-3 h-3" />
              {facility.name || "Unknown facility"}
              {room.room_number ? ` · Room ${room.room_number}` : ""}
              {bed ? ` / Bed ${bed.bed_label}` : ""}
            </p>
          </div>
          <CountdownBadge date={vacancy.planned_move_out_date} />
        </div>

        {/* Vacancy reason + move-out date */}
        <div className="flex flex-wrap gap-1.5 items-center">
          {vacancy.vacancy_reason && (
            <Badge variant="outline" className="text-xs">
              {VACANCY_REASON_LABELS[vacancy.vacancy_reason] || vacancy.vacancy_reason}
            </Badge>
          )}
          {vacancy.planned_move_out_date && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <CalendarClock className="w-3 h-3" />
              {format(parseISO(vacancy.planned_move_out_date), "MMM d, yyyy")}
            </span>
          )}
        </div>

        {/* Backfill status */}
        {isLinked && assignedPotential ? (
          <div className="rounded-md bg-emerald-50 border border-emerald-200 px-3 py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <div>
                <p className="text-xs font-semibold text-emerald-800">
                  {assignedPotential.first_name} {assignedPotential.last_name}
                </p>
                {assignedPotential.phone && (
                  <p className="text-xs text-emerald-700">{assignedPotential.phone}</p>
                )}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 text-xs text-red-600 hover:text-red-700 hover:bg-red-50 px-2"
              onClick={() => onUnlink(vacancy, assignedPotential)}
            >
              <Link2Off className="w-3 h-3 mr-1" />
              Unlink
            </Button>
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-border px-3 py-2 flex items-center gap-2 text-xs text-muted-foreground">
            <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
            {dragOver ? "Drop to assign backfill" : (
              <>
                <span className="max-md:hidden">No backfill assigned — drop a candidate here</span>
                <span className="md:hidden">No backfill assigned yet</span>
              </>
            )}
          </div>
        )}
        {/* Phones cannot drag: pick a candidate instead. Opens the same confirm step as a drop. */}
        {!isLinked && (
          <label className="md:hidden block">
            <span className="sr-only">Assign a backfill candidate</span>
            <select
              value=""
              onChange={e => { if (e.target.value) onDrop(vacancy, e.target.value); }}
              disabled={candidates.length === 0}
              className="w-full h-11 rounded-md border border-border bg-background px-3 text-base disabled:opacity-60"
            >
              <option value="">{candidates.length === 0 ? "No candidates to assign" : "Assign a candidate…"}</option>
              {candidates.map(p => (
                <option key={p.id} value={p.id}>{`${p.first_name || ""} ${p.last_name || ""}`.trim() || "Unnamed"}</option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}

// ─── Potential Resident Card (draggable) ──────────────────────────────────────
function PotentialCard({ potential, facilityMap, isLinked }) {
  return (
    <div
      draggable={!isLinked}
      onDragStart={e => {
        if (!isLinked) e.dataTransfer.setData("potentialId", potential.id);
      }}
      className={`rounded-lg border bg-card p-3.5 space-y-2 transition-all ${
        isLinked
          ? "opacity-50 cursor-not-allowed border-border"
          : "cursor-grab hover:shadow-md hover:border-primary/40 active:cursor-grabbing"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-sm text-foreground">
            {potential.first_name} {potential.last_name}
          </p>
          {potential.phone && (
            <p className="text-xs text-muted-foreground">{potential.phone}</p>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className={`text-xs px-2 py-0.5 rounded-full border font-semibold capitalize ${PRIORITY_STYLES[potential.priority] || PRIORITY_STYLES.medium}`}>
            {potential.priority}
          </span>
          {isLinked && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">Assigned</span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 items-center">
        {potential.status && (
          <span className={`text-xs px-2 py-0.5 rounded font-medium capitalize ${POTENTIAL_STATUS_STYLES[potential.status] || ""}`}>
            {potential.status.replace(/_/g, " ")}
          </span>
        )}
        {potential.facility_target_id && facilityMap[potential.facility_target_id] && (
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            <Building2 className="w-3 h-3" />
            {facilityMap[potential.facility_target_id].name}
          </span>
        )}
      </div>
      {potential.expected_discharge_date && (
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <CalendarClock className="w-3 h-3" />
          Ready {format(parseISO(potential.expected_discharge_date), "MMM d, yyyy")}
        </p>
      )}
    </div>
  );
}

// ─── Add Potential Dialog ─────────────────────────────────────────────────────
const EMPTY_POTENTIAL = {
  first_name: "", last_name: "", phone: "", email: "", gender: "",
  priority: "medium", status: "new", facility_target_id: "", expected_discharge_date: "", notes: ""
};

function AddPotentialDialog({ open, onOpenChange, facilities, onSaved }) {
  const [form, setForm] = useState(EMPTY_POTENTIAL);
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: data => base44.entities.PotentialResident.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["potential-residents"] });
      toast({ title: "Potential resident added" });
      onSaved?.();
      onOpenChange(false);
      setForm(EMPTY_POTENTIAL);
    }
  });

  const f = field => e => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = field => v => setForm(p => ({ ...p, [field]: v }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Add Potential Resident</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">First Name *</Label><Input value={form.first_name} onChange={f("first_name")} /></div>
            <div><Label className="text-xs">Last Name *</Label><Input value={form.last_name} onChange={f("last_name")} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Phone</Label><Input value={form.phone} onChange={f("phone")} /></div>
            <div>
              <Label className="text-xs">Priority</Label>
              <Select value={form.priority} onValueChange={fs("priority")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="urgent">Urgent</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="low">Low</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label className="text-xs">Target Facility</Label>
            <Select value={form.facility_target_id} onValueChange={fs("facility_target_id")}>
              <SelectTrigger><SelectValue placeholder="Select facility" /></SelectTrigger>
              <SelectContent>
                {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Status</Label>
              <Select value={form.status} onValueChange={fs("status")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["new","contacted","screening","ready","on_hold"].map(s => (
                    <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Expected Ready Date</Label><Input type="date" value={form.expected_discharge_date} onChange={f("expected_discharge_date")} /></div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => mutation.mutate(form)} disabled={!form.first_name || !form.last_name || mutation.isPending}>
            {mutation.isPending ? "Saving..." : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function BackfillPlanning() {
  const qc = useQueryClient();

  const [search, setSearch] = useState("");
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [confirmMatch, setConfirmMatch] = useState(null); // { vacancy, potentialId }
  const [addOpen, setAddOpen] = useState(false);

  const { data: residents = [] }   = useQuery({ queryKey: ["residents", "all"],          queryFn: () => base44.entities.Resident.list() });
  const { data: potentials = [] }  = useQuery({ queryKey: ["potential-residents"],queryFn: () => base44.entities.PotentialResident.list() });
  const { data: facilities = [] }  = useQuery({ queryKey: ["facilities"],          queryFn: () => base44.entities.Facility.list() });
  const { data: rooms = [] }       = useQuery({ queryKey: ["all-rooms"],           queryFn: () => base44.entities.Room.list() });
  const { data: beds = [] }        = useQuery({ queryKey: ["all-beds"],            queryFn: () => base44.entities.Bed.list() });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const roomMap     = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const bedMap      = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const potentialMap = useMemo(() => Object.fromEntries(potentials.map(p => [p.id, p])), [potentials]);

  // Vacancies = residents with status pending_vacancy
  const vacancies = useMemo(() =>
    residents
      .filter(r => r.status === "pending_vacancy")
      .sort((a, b) => {
        if (!a.planned_move_out_date) return 1;
        if (!b.planned_move_out_date) return -1;
        return new Date(a.planned_move_out_date) - new Date(b.planned_move_out_date);
      }),
    [residents]
  );

  // Stats
  const totalVacancies = vacancies.length;
  const withBackfill   = vacancies.filter(v => !!v.backfill_potential_resident_id).length;
  const withoutBackfill = totalVacancies - withBackfill;

  // Filtered lists
  const q = search.toLowerCase().trim();

  const filteredVacancies = useMemo(() => vacancies.filter(v => {
    const nameMatch = !q || residentSearchText(v).includes(q);
    const facilityMatch = facilityFilter === "all" || v.llc_id === facilityFilter;
    const unassignedMatch = !unassignedOnly || !v.backfill_potential_resident_id;
    return nameMatch && facilityMatch && unassignedMatch;
  }), [vacancies, q, facilityFilter, unassignedOnly]);

  const filteredPotentials = useMemo(() => potentials.filter(p => {
    if (p.status === "converted" || p.status === "closed") return false;
    const nameMatch = !q || residentSearchText(p).includes(q);
    const facilityMatch = facilityFilter === "all" || p.facility_target_id === facilityFilter;
    return nameMatch && facilityMatch;
  }), [potentials, q, facilityFilter]);

  // Same candidates a desktop user could drag: shown in the pool and not already linked.
  const assignableCandidates = useMemo(
    () => filteredPotentials.filter(p => !p.linked_vacancy_resident_id),
    [filteredPotentials]
  );

  // Link mutation
  const linkMutation = useMutation({
    mutationFn: async ({ vacancy, potential, user }) => {
      const now = new Date().toISOString();
      await Promise.all([
        base44.entities.Resident.update(vacancy.id, {
          backfill_potential_resident_id: potential.id,
          backfill_assigned_at: now,
          backfill_assigned_by: user,
        }),
        base44.entities.PotentialResident.update(potential.id, {
          linked_vacancy_resident_id: vacancy.id,
          backfill_assigned_at: now,
          backfill_assigned_by: user,
        }),
      ]);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["residents", "all"] });
      qc.invalidateQueries({ queryKey: ["potential-residents"] });
      toast({ title: "Backfill match created" });
      setConfirmMatch(null);
    }
  });

  const unlinkMutation = useMutation({
    mutationFn: async ({ vacancy, potential }) => {
      await Promise.all([
        base44.entities.Resident.update(vacancy.id, {
          backfill_potential_resident_id: null,
          backfill_assigned_at: null,
          backfill_assigned_by: null,
        }),
        base44.entities.PotentialResident.update(potential.id, {
          linked_vacancy_resident_id: null,
          backfill_assigned_at: null,
          backfill_assigned_by: null,
        }),
      ]);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["residents", "all"] });
      qc.invalidateQueries({ queryKey: ["potential-residents"] });
      toast({ title: "Backfill link removed" });
    }
  });

  const handleDrop = (vacancy, potentialId) => {
    const potential = potentialMap[potentialId];
    if (!potential || potential.linked_vacancy_resident_id) return;
    setConfirmMatch({ vacancy, potential });
  };

  const handleConfirmLink = async () => {
    if (!confirmMatch) return;
    const user = await base44.auth.me();
    linkMutation.mutate({
      vacancy: confirmMatch.vacancy,
      potential: confirmMatch.potential,
      user: user?.email || "unknown",
    });
  };

  return (
    <div>
      <PageHeader title="Backfill Planning" description="Link upcoming vacancies to candidates before the bed goes empty.">
        <Button variant="outline" size="sm" onClick={() => qc.invalidateQueries()}>
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />Refresh
        </Button>
        <Button size="sm" onClick={() => setAddOpen(true)}>
          <UserPlus className="w-3.5 h-3.5 mr-1.5" />Add Candidate
        </Button>
      </PageHeader>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
        <StatCard label="Upcoming Vacancies"  value={totalVacancies}   />
        <StatCard label="Without Backfill"    value={withoutBackfill}  color={withoutBackfill > 0 ? "text-red-600" : "text-foreground"} />
        <StatCard label="Backfill Assigned"   value={withBackfill}     color="text-emerald-600" />
        <StatCard label="Candidate Pool"      value={potentials.filter(p => p.status !== "converted" && p.status !== "closed").length} color="text-primary" />
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-5">
        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
          <Input className="pl-8 text-sm" placeholder="Search by name…" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Select value={facilityFilter} onValueChange={setFacilityFilter}>
          <SelectTrigger className="w-44 text-sm"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {pickableFacilities(facilities).map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Checkbox id="unassigned" checked={unassignedOnly} onCheckedChange={v => setUnassignedOnly(!!v)} />
          <label htmlFor="unassigned" className="text-sm cursor-pointer">Unassigned only</label>
        </div>
      </div>

      {/* Two-column board */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* LEFT — Vacancies */}
        <div>
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-semibold text-foreground">Upcoming Vacancies</h2>
            <span className="text-xs text-muted-foreground">({filteredVacancies.length})</span>
          </div>
          {filteredVacancies.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center">
              <AlertCircle className="w-8 h-8 mx-auto text-muted-foreground/40 mb-2" />
              <p className="text-sm text-muted-foreground">No pending vacancies</p>
              <p className="text-xs text-muted-foreground/70 mt-1">Set a resident's status to "Pending Vacancy" to see them here</p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredVacancies.map(vacancy => (
                <VacancyCard
                  key={vacancy.id}
                  vacancy={vacancy}
                  facilityMap={facilityMap}
                  roomMap={roomMap}
                  bedMap={bedMap}
                  assignedPotential={vacancy.backfill_potential_resident_id ? potentialMap[vacancy.backfill_potential_resident_id] : null}
                  onUnlink={(v, p) => unlinkMutation.mutate({ vacancy: v, potential: p })}
                  onDrop={handleDrop}
                  candidates={assignableCandidates}
                />
              ))}
            </div>
          )}
        </div>

        {/* RIGHT — Candidate Pool */}
        <div>
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-semibold text-foreground">Candidate Pool</h2>
            <span className="text-xs text-muted-foreground">({filteredPotentials.length})</span>
            <span className="text-xs text-muted-foreground/60 ml-auto italic max-md:hidden">Drag to assign →</span>
          </div>
          {filteredPotentials.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center">
              <Users className="w-8 h-8 mx-auto text-muted-foreground/40 mb-2" />
              <p className="text-sm text-muted-foreground">No candidates in pool</p>
              <Button size="sm" variant="outline" className="mt-3" onClick={() => setAddOpen(true)}>
                <UserPlus className="w-3.5 h-3.5 mr-1.5" />Add Candidate
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPotentials.map(potential => (
                <PotentialCard
                  key={potential.id}
                  potential={potential}
                  facilityMap={facilityMap}
                  isLinked={!!potential.linked_vacancy_resident_id}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Confirm match dialog */}
      <AlertDialog open={!!confirmMatch} onOpenChange={v => { if (!v) setConfirmMatch(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Backfill Match</AlertDialogTitle>
            <AlertDialogDescription>
              Assign <strong>{confirmMatch?.potential?.first_name} {confirmMatch?.potential?.last_name}</strong> as
              the backfill candidate for <strong>{confirmMatch?.vacancy?.first_name} {confirmMatch?.vacancy?.last_name}</strong>'s
              upcoming vacancy?
              <br /><br />
              Both records will be linked immediately. You can unlink at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmLink} disabled={linkMutation.isPending}>
              {linkMutation.isPending ? "Saving…" : "Confirm Match"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Add Potential Dialog */}
      <AddPotentialDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        facilities={facilities}
        onSaved={() => {}}
      />
    </div>
  );
}
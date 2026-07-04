import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { LinkIcon, Plus, Pencil, Trash2, X, ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { logActivity } from "@/lib/activityLog";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import StatusBadge from "@/components/StatusBadge";
import SwapBedsModal from "@/components/assignments/SwapBedsModal";
import DoNotReadmitGuardDialog from "@/components/residents/DoNotReadmitGuardDialog";
import { useAuth } from "@/lib/AuthContext";
import { canSwapBeds } from "@/lib/permissions";
import { isDoNotReadmit } from "@/lib/doNotReadmit";
import { format, parseISO } from "date-fns";

const emptyAssignment = { resident_id: "", bed_id: "", start_date: "", end_date: "", status: "active" };

export default function Assignments() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyAssignment);
  const [deleteId, setDeleteId] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [dnrGuard, setDnrGuard] = useState(null); // resident being admitted despite DNR flag
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const canSwap = canSwapBeds(functionalRole, user?.role);

  const { data: assignments = [], isLoading } = useQuery({
    queryKey: ["assignments"],
    queryFn: () => base44.entities.Assignment.list("-created_date"),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: beds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Build lookup maps
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const bedMap = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])), [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const getBedLabel = (bedId) => {
    const bed = bedMap[bedId];
    if (!bed) return bedId;
    const room = roomMap[bed.room_id];
    const facility = room ? facilityMap[room.facility_id] : null;
    return `${facility?.name || "?"} → Room ${room?.room_number || "?"} → Bed ${bed.bed_label}`;
  };

  const getResidentName = (residentId) => {
    const r = residentMap[residentId];
    return r ? `${r.first_name} ${r.last_name}` : residentId;
  };

  const saveMutation = useMutation({
    mutationFn: async (rawData) => {
      // Coerce blank date fields to null — Postgres rejects "" for date columns.
      const toDateOrNull = (v) => (v ? v : null);
      const data = {
        ...rawData,
        start_date: toDateOrNull(rawData.start_date),
        end_date: toDateOrNull(rawData.end_date),
      };
      const isActive = data.status === "active" || data.status === "reserved";

      if (isActive) {
        // Check: only ONE active/reserved assignment per bed
        const bedAssignments = await base44.entities.Assignment.filter({ bed_id: data.bed_id });
        const conflictBed = bedAssignments.find(a =>
          (a.status === "active" || a.status === "reserved") && (!editing || a.id !== editing.id)
        );
        if (conflictBed) {
          throw new Error("This bed already has an active or reserved assignment. Please complete it first.");
        }

        // Check: only ONE active/reserved assignment per resident
        const residentAssignments = await base44.entities.Assignment.filter({ resident_id: data.resident_id });
        const conflictResident = residentAssignments.find(a =>
          (a.status === "active" || a.status === "reserved") && (!editing || a.id !== editing.id)
        );
        if (conflictResident) {
          throw new Error("This resident already has an active or reserved assignment. Please complete it first.");
        }
      }

      // Update bed status based on assignment status
      if (data.status === "active") {
        await base44.entities.Bed.update(data.bed_id, { status: "occupied" });
      } else if (data.status === "reserved") {
        await base44.entities.Bed.update(data.bed_id, { status: "reserved" });
      } else if (data.status === "completed" || data.status === "hold") {
        await base44.entities.Bed.update(data.bed_id, { status: "vacant" });
      }

      const saved = editing
        ? await base44.entities.Assignment.update(editing.id, data)
        : await base44.entities.Assignment.create(data);

      // Sync resident facility and LLC ID from the bed assignment chain
      if (data.status === "active" || data.status === "reserved") {
        try {
          const syncRes = await base44.functions.invoke('syncResidentFromAssignment', {
            resident_id: data.resident_id,
            bed_id: data.bed_id,
          });
          console.log('[SYNC] Response:', syncRes?.data);
        } catch (syncErr) {
          console.error("Sync failed:", syncErr);
          // Don't throw — log but let assignment persist
          toast({ title: "Assignment saved but sync had an issue", description: syncErr.message, variant: "destructive" });
        }
      }

      return saved;
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["assignments"] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      const r = residentMap[form.resident_id];
      const residentName = r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() : "resident";
      const b = bedMap[form.bed_id];
      const bedLabel = b ? (b.bed_name || b.name || `bed ${b.bed_number || ""}`.trim()) : "bed";
      logActivity({
        action_type: editing ? "resident_transferred" : "resident_placed",
        entity_type: "Assignment",
        entity_id: saved?.id || "",
        description: `${residentName} ${editing ? "transferred to" : "placed in"} ${bedLabel}`,
      });
      closeDialog();
    },
    onError: (err) => { toast({ title: "Validation Error", description: err.message, variant: "destructive" }); },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id) => {
      const assignment = assignments.find(a => a.id === id);
      if (assignment && (assignment.status === "active" || assignment.status === "reserved")) {
        await base44.entities.Bed.update(assignment.bed_id, { status: "vacant" });
      }
      return base44.entities.Assignment.delete(id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assignments"] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      setDeleteId(null);
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids) => {
      const toDelete = assignments.filter(a => ids.has(a.id));
      for (const a of toDelete) {
        if (a.status === "active" || a.status === "reserved") {
          await base44.entities.Bed.update(a.bed_id, { status: "vacant" });
        }
        await base44.entities.Assignment.delete(a.id);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assignments"] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      setSelectedIds(new Set());
      setBulkDeleteConfirm(false);
      toast({ title: "Success", description: `${selectedIds.size} assignments deleted.` });
    },
    onError: (err) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const toggleSelect = (id) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) newSet.delete(id);
    else newSet.add(id);
    setSelectedIds(newSet);
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === assignments.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(assignments.map(a => a.id)));
    }
  };

  const openNew = () => { setEditing(null); setForm(emptyAssignment); setDialogOpen(true); };
  const openEdit = (a) => {
    setEditing(a);
    setForm({
      resident_id: a.resident_id,
      bed_id: a.bed_id,
      start_date: a.start_date || "",
      end_date: a.end_date || "",
      status: a.status || "active",
    });
    setDialogOpen(true);
  };
  const closeDialog = () => { setDialogOpen(false); setEditing(null); setForm(emptyAssignment); };

  // Intercept save when assigning a do-not-readmit resident into an active or
  // reserved bed (a re-admission). Hold/completed statuses don't re-admit, so
  // they bypass the guard. Read is defensive → no-op pre-migration.
  const attemptSave = () => {
    const r = residentMap[form.resident_id];
    const isAdmission = form.status === "active" || form.status === "reserved";
    if (isAdmission && isDoNotReadmit(r)) {
      setDnrGuard(r);
      return;
    }
    saveMutation.mutate(form);
  };

  return (
    <div>
      <PageHeader title="Assignments" description="Resident-to-bed assignments">
        {canSwap && (
          <Button variant="outline" size="sm" onClick={() => setSwapOpen(true)}>
            <ArrowLeftRight className="w-4 h-4 mr-2" />Swap Beds
          </Button>
        )}
        <Button onClick={openNew} size="sm"><Plus className="w-4 h-4 mr-2" />New Assignment</Button>
      </PageHeader>

      {canSwap && (
        <SwapBedsModal
          open={swapOpen}
          onOpenChange={setSwapOpen}
          residents={residents}
          assignments={assignments}
          beds={beds}
          rooms={rooms}
          facilities={facilities}
          onSwapped={() => {
            qc.invalidateQueries({ queryKey: ["assignments"] });
            qc.invalidateQueries({ queryKey: ["all-beds"] });
            qc.invalidateQueries({ queryKey: ["residents", "all"] });
          }}
        />
      )}

      {selectedIds.size > 0 && (
        <div className="mb-4 p-4 bg-destructive/10 border border-destructive/20 rounded-lg flex items-center justify-between">
          <span className="text-sm font-medium text-destructive">{selectedIds.size} selected</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setSelectedIds(new Set())}>Cancel</Button>
            <Button variant="destructive" size="sm" onClick={() => setBulkDeleteConfirm(true)}>Delete Selected</Button>
          </div>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : assignments.length === 0 ? (
            <EmptyState icon={LinkIcon} title="No assignments yet" description="Assign residents to beds." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={selectedIds.size === assignments.length && assignments.length > 0}
                      indeterminate={selectedIds.size > 0 && selectedIds.size < assignments.length}
                      onCheckedChange={toggleSelectAll}
                    />
                  </TableHead>
                  <TableHead>Resident</TableHead>
                  <TableHead className="hidden md:table-cell">Bed</TableHead>
                  <TableHead className="hidden sm:table-cell">Start</TableHead>
                  <TableHead className="hidden sm:table-cell">End</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...assignments].sort((a, b) => getResidentName(a.resident_id).localeCompare(getResidentName(b.resident_id))).map((a) => (
                  <TableRow key={a.id} className={selectedIds.has(a.id) ? "bg-muted/50" : ""}>
                    <TableCell className="w-10">
                      <Checkbox
                        checked={selectedIds.has(a.id)}
                        onCheckedChange={() => toggleSelect(a.id)}
                      />
                    </TableCell>
                    <TableCell className="font-medium">{getResidentName(a.resident_id)}</TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">{getBedLabel(a.bed_id)}</TableCell>
                    <TableCell className="hidden sm:table-cell text-sm">{a.start_date ? format(parseISO(a.start_date), "MMM d, yyyy") : "—"}</TableCell>
                    <TableCell className="hidden sm:table-cell text-sm">{a.end_date ? format(parseISO(a.end_date), "MMM d, yyyy") : "—"}</TableCell>
                    <TableCell><StatusBadge status={a.status} /></TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(a)}><Pencil className="w-3.5 h-3.5" /></Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => setDeleteId(a.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit Assignment" : "New Assignment"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Resident *</Label>
              <Select value={form.resident_id} onValueChange={(v) => setForm({ ...form, resident_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select resident" /></SelectTrigger>
                <SelectContent>
                  {[...residents].sort((a, b) => `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)).map(r => (
                    <SelectItem key={r.id} value={r.id}>{r.first_name} {r.last_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="flex items-center gap-1.5">
                Bed * <span className="text-xs text-muted-foreground font-normal">(unoccupied only)</span>
              </Label>
              <Select value={form.bed_id} onValueChange={(v) => setForm({ ...form, bed_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select bed" /></SelectTrigger>
                <SelectContent>
                  {beds
                    .filter(b => {
                      // Always show the currently-assigned bed when editing
                      if (editing && b.id === form.bed_id) return true;
                      // Exclude beds that already have an active/reserved assignment
                      const hasActive = assignments.some(
                        a => a.bed_id === b.id && (a.status === "active" || a.status === "reserved") && (!editing || a.id !== editing.id)
                      );
                      return !hasActive;
                    })
                    .sort((a, b) => getBedLabel(a.id).localeCompare(getBedLabel(b.id)))
                    .map(b => (
                      <SelectItem key={b.id} value={b.id}>{getBedLabel(b.id)}</SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div><Label>Start Date *</Label><Input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} /></div>
              <div><Label>End Date</Label><Input type="date" value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} /></div>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="reserved">Reserved</SelectItem>
                  <SelectItem value="hold">Hold</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button
              onClick={attemptSave}
              disabled={!form.resident_id || !form.bed_id || !form.start_date || saveMutation.isPending}
            >
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Assignment?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently remove this assignment. The bed will be set back to vacant if it was active.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteMutation.mutate(deleteId)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DoNotReadmitGuardDialog
        open={!!dnrGuard}
        onOpenChange={(v) => { if (!v) setDnrGuard(null); }}
        resident={dnrGuard}
        proceeding={saveMutation.isPending}
        actionLabel="Assign anyway"
        onCancel={() => setDnrGuard(null)}
        onProceed={() => { setDnrGuard(null); saveMutation.mutate(form); }}
      />

      <AlertDialog open={bulkDeleteConfirm} onOpenChange={setBulkDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} assignments?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently remove these assignments. Beds will be set back to vacant if they were active.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => bulkDeleteMutation.mutate(selectedIds)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90" disabled={bulkDeleteMutation.isPending}>
              {bulkDeleteMutation.isPending ? "Deleting..." : "Delete All"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
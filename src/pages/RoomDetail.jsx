import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { BedDouble, Plus, Pencil, Trash2, ArrowLeft, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";

const ROOM_TYPE_LABELS = {
  private: "Private",
  shared_male: "Shared Male",
  shared_female: "Shared Female",
  caregiver: "Caregiver",
};
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import StatusBadge from "@/components/StatusBadge";

const emptyBed = { bed_label: "", status: "vacant" };

export default function RoomDetail() {
  const { id: roomId } = useParams();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyBed);
  const [deleteId, setDeleteId] = useState(null);
  const qc = useQueryClient();

  const { data: room } = useQuery({
    queryKey: ["room", roomId],
    queryFn: () => base44.entities.Room.filter({ id: roomId }).then(r => r[0]),
    enabled: !!roomId,
  });

  const { data: facility } = useQuery({
    queryKey: ["facility-for-room", room?.facility_id],
    queryFn: () => base44.entities.Facility.filter({ id: room.facility_id }).then(r => r[0]),
    enabled: !!room?.facility_id,
  });

  const { data: beds = [], isLoading } = useQuery({
    queryKey: ["beds", roomId],
    queryFn: () => base44.entities.Bed.filter({ room_id: roomId }),
    enabled: !!roomId,
  });

  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["assignments-for-room", roomId],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
  });

  // Which beds have an active assignment (controlled by assignment system)
  const activeBedIds = useMemo(
    () => new Set(activeAssignments.map(a => a.bed_id)),
    [activeAssignments]
  );

  const saveMutation = useMutation({
    mutationFn: (data) => editing
      ? base44.entities.Bed.update(editing.id, data)
      : base44.entities.Bed.create({ ...data, room_id: roomId }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["beds", roomId] }); closeDialog(); },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.Bed.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["beds", roomId] }); setDeleteId(null); },
  });

  const sortedBeds = useMemo(
    () => [...beds].sort((a, b) => a.bed_label.localeCompare(b.bed_label, undefined, { numeric: true })),
    [beds]
  );

  const openNew = () => { setEditing(null); setForm(emptyBed); setDialogOpen(true); };
  const openEdit = (b) => {
    setEditing(b);
    setForm({ bed_label: b.bed_label, status: b.status || "vacant" });
    setDialogOpen(true);
  };
  const closeDialog = () => { setDialogOpen(false); setEditing(null); setForm(emptyBed); };

  // When editing a bed that has an active assignment, lock the status field
  const isManagedByAssignment = editing && activeBedIds.has(editing.id);

  return (
    <div>
      <div className="flex items-center gap-2 mb-4">
        {facility && (
          <Link to={`/facilities/${facility.id}`} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="w-4 h-4" /> {facility.name}
          </Link>
        )}
        {facility && <span className="text-muted-foreground text-sm">/</span>}
        <span className="text-sm text-muted-foreground">Room {room?.room_number}</span>
      </div>

      <PageHeader
        title={`Room ${room?.room_number || ""}`}
        description={room?.floor ? `Floor ${room.floor} · Capacity: ${room?.capacity}` : `Capacity: ${room?.capacity || 0}`}
      >
        <div className="flex items-center gap-2">
          {room?.room_type && <Badge variant="outline">{ROOM_TYPE_LABELS[room.room_type] || room.room_type}</Badge>}
          <Button onClick={openNew} size="sm"><Plus className="w-4 h-4 mr-2" />Add Bed</Button>
        </div>
      </PageHeader>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2"><BedDouble className="w-4 h-4" /> Beds</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : sortedBeds.length === 0 ? (
            <EmptyState icon={BedDouble} title="No beds yet" description="Add beds to this room." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Label</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-32">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedBeds.map((b) => {
                  const managed = activeBedIds.has(b.id);
                  return (
                    <TableRow key={b.id}>
                      <TableCell className="font-medium">{b.bed_label}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <StatusBadge status={b.status} />
                          {managed && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Lock className="w-3 h-3 text-muted-foreground" />
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Managed by assignment</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(b)}><Pencil className="w-3.5 h-3.5" /></Button>
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => setDeleteId(b.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit Bed" : "New Bed"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div><Label>Bed Label *</Label><Input value={form.bed_label} onChange={(e) => setForm({ ...form, bed_label: e.target.value })} placeholder="e.g. A, B, 1, 2" /></div>
            <div>
              <Label className="flex items-center gap-1.5">
                Status
                {isManagedByAssignment && <Lock className="w-3 h-3 text-muted-foreground" />}
              </Label>
              {isManagedByAssignment ? (
                <div className="flex items-center gap-2 mt-1.5 p-2.5 rounded-md bg-muted border border-border">
                  <StatusBadge status={form.status} />
                  <span className="text-xs text-muted-foreground">Controlled by active assignment</span>
                </div>
              ) : (
                <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="vacant">Vacant</SelectItem>
                    <SelectItem value="occupied">Occupied</SelectItem>
                    <SelectItem value="reserved">Reserved</SelectItem>
                    <SelectItem value="maintenance">Maintenance</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button
              onClick={() => saveMutation.mutate(isManagedByAssignment ? { bed_label: form.bed_label } : form)}
              disabled={!form.bed_label || saveMutation.isPending}
            >
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Bed?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete this bed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteMutation.mutate(deleteId)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
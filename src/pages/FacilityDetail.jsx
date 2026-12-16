import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Plus, Pencil, Trash2, ArrowLeft, Building2, Phone, User, BedDouble } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import OccupancyBar from "@/components/facility/OccupancyBar";
import RoomCard from "@/components/facility/RoomCard";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import SignedImage from "@/components/ui/SignedImage";
import { AdministratorOnRecordLine } from "@/components/admincerts/AdministratorOnRecord";

const ROOM_TYPE_LABELS = {
  private: "Private",
  shared_male: "Shared Male",
  shared_female: "Shared Female",
  caregiver: "Caregiver",
};

const emptyRoom = { room_number: "", floor: "", capacity: 1, room_type: "shared_male" };
const MIN_CAPACITY = 0;

export default function FacilityDetail() {
  const { id: facilityId } = useParams();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyRoom);
  const [deleteId, setDeleteId] = useState(null);
  const [showImageUpload, setShowImageUpload] = useState(false);
  const [imageFile, setImageFile] = useState(null);
  const qc = useQueryClient();

  const { data: facility } = useQuery({
    queryKey: ["facility", facilityId],
    queryFn: () => base44.entities.Facility.filter({ id: facilityId }).then(r => r[0]),
    enabled: !!facilityId,
  });

  const { data: rooms = [], isLoading: loadingRooms } = useQuery({
    queryKey: ["rooms", facilityId],
    queryFn: () => base44.entities.Room.filter({ facility_id: facilityId }),
    enabled: !!facilityId,
  });

  const roomIds = useMemo(() => rooms.map(r => r.id), [rooms]);

  const { data: allBeds = [] } = useQuery({
    queryKey: ["beds-for-facility", facilityId],
    queryFn: () => base44.entities.Bed.list(),
    enabled: !!facilityId,
  });

  const facilityBeds = useMemo(
    () => allBeds.filter(b => roomIds.includes(b.room_id)),
    [allBeds, roomIds]
  );

  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["active-assignments-facility", facilityId],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
    enabled: !!facilityId,
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  // Maps for O(1) lookups
  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);

  const activeAssignmentByBed = useMemo(() =>
    Object.fromEntries(activeAssignments.map(a => [a.bed_id, a])),
    [activeAssignments]
  );

  // Occupancy derived from assignments (not bed.status)
  const occupiedCount = useMemo(() =>
    facilityBeds.filter(b => !!activeAssignmentByBed[b.id]).length,
    [facilityBeds, activeAssignmentByBed]
  );

  // Sort rooms logically
  const sortedRooms = useMemo(() =>
    [...rooms].sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true })),
    [rooms]
  );

  // Group beds by room, sorted by bed_label
  const bedsByRoom = useMemo(() => {
    const map = {};
    for (const room of sortedRooms) map[room.id] = [];
    for (const bed of facilityBeds) {
      if (map[bed.room_id]) map[bed.room_id].push(bed);
    }
    for (const roomId in map) {
      map[roomId].sort((a, b) => a.bed_label.localeCompare(b.bed_label, undefined, { numeric: true }));
    }
    return map;
  }, [facilityBeds, sortedRooms]);

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      if (editing) {
        await base44.entities.Room.update(editing.id, data);
        // Sync beds to match new capacity
        const currentBeds = bedsByRoom[editing.id] || [];
        const newCapacity = data.capacity || 1;
        const diff = newCapacity - currentBeds.length;
        if (diff > 0) {
          // Add beds using letter labels (Bed A, Bed B, ...)
          const existingLabels = new Set(currentBeds.map(b => b.bed_label));
          let added = 0;
          let letterIdx = 0;
          while (added < diff) {
            const label = `Bed ${String.fromCharCode(65 + letterIdx)}`;
            if (!existingLabels.has(label)) {
              await base44.entities.Bed.create({ room_id: editing.id, bed_label: label, status: "available" });
              existingLabels.add(label);
              added++;
            }
            letterIdx++;
          }
        } else if (diff < 0) {
          // Remove unoccupied beds from the end
          const toRemove = [...currentBeds]
            .reverse()
            .filter(b => !activeAssignmentByBed[b.id])
            .slice(0, Math.abs(diff));
          for (const bed of toRemove) {
            await base44.entities.Bed.delete(bed.id);
          }
        }
      } else {
        const room = await base44.entities.Room.create({ ...data, facility_id: facilityId });
        // Create beds for new room
        for (let i = 0; i < (data.capacity || 0); i++) {
          await base44.entities.Bed.create({ room_id: room.id, bed_label: `Bed ${String.fromCharCode(65 + i)}`, status: "available" });
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["rooms", facilityId] });
      qc.invalidateQueries({ queryKey: ["beds-for-facility", facilityId] });
      closeDialog();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.Room.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["rooms", facilityId] }); setDeleteId(null); },
  });

  const uploadImageMutation = useMutation({
    mutationFn: async (file) => {
      const result = await uploadFileToSupabase(file, 'uploadFacilityImage', {
        primary_entity_id: facilityId,
      });
      if (!result.success) throw new Error(result.error || "Upload failed");
      return base44.entities.Facility.update(facilityId, { image_url: result.publicUrl });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["facility", facilityId] });
      setImageFile(null);
      setShowImageUpload(false);
    },
  });

  const openNew = () => { setEditing(null); setForm(emptyRoom); setDialogOpen(true); };
  const openEdit = (r) => { setEditing(r); setForm({ room_number: r.room_number, floor: r.floor || "", capacity: r.capacity, room_type: r.room_type || "shared_male" }); setDialogOpen(true); };
  const closeDialog = () => { setDialogOpen(false); setEditing(null); setForm(emptyRoom); };

  return (
    <div>
      <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Back to Facilities
      </Link>

      <PageHeader title={facility?.name || "Facility"}>
        <div className="flex gap-2">
          <Button onClick={() => setShowImageUpload(true)} variant="outline" size="sm">Upload Image</Button>
          <Button onClick={openNew} size="sm"><Plus className="w-4 h-4 mr-2" />Add Room</Button>
        </div>
      </PageHeader>

      {/* Facility info + occupancy */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <Card className="md:col-span-2">
          <CardContent className="p-5 space-y-3">
            {facility?.image_url ? (
              <SignedImage
                src={facility.image_url}
                alt={facility?.name || "Facility"}
                className="h-40 w-full object-cover rounded-md border"
              />
            ) : (
              <div className="h-40 w-full rounded-md border border-dashed bg-muted/40 flex flex-col items-center justify-center gap-1.5 text-muted-foreground">
                <Building2 className="w-6 h-6" />
                <span className="text-xs">No photo</span>
              </div>
            )}
            {facility?.address && (
              <div className="flex items-start gap-2.5 text-sm">
                <Building2 className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
                <span className="text-foreground">{facility.address}</span>
              </div>
            )}
            {facility?.administrator_name && (
              <div className="flex items-center gap-2.5 text-sm">
                <User className="w-4 h-4 text-muted-foreground shrink-0" />
                <span>{facility.administrator_name}</span>
              </div>
            )}
            {facility?.administrator_contact && (
              <div className="flex items-center gap-2.5 text-sm">
                <Phone className="w-4 h-4 text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">{facility.administrator_contact}</span>
              </div>
            )}
            {facility?.id && <AdministratorOnRecordLine facilityId={facility.id} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2 pt-5 px-5">
            <CardTitle className="text-sm font-medium text-muted-foreground">Occupancy</CardTitle>
          </CardHeader>
          <CardContent className="px-5 pb-5 space-y-3">
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-bold text-foreground">{occupiedCount}</span>
              <span className="text-sm text-muted-foreground">/ {facilityBeds.length} beds</span>
            </div>
            <OccupancyBar total={facilityBeds.length} occupied={occupiedCount} />
            <p className="text-xs text-muted-foreground">{facilityBeds.length - occupiedCount} vacant</p>
          </CardContent>
        </Card>
      </div>

      {/* Rooms + Beds nested view */}
      <div className="space-y-3">
        {loadingRooms ? (
          <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
        ) : sortedRooms.length === 0 ? (
          <Card><CardContent className="p-0">
            <EmptyState icon={BedDouble} title="No rooms yet" description="Add rooms to this facility." />
          </CardContent></Card>
        ) : (
          sortedRooms.map(room => (
            <RoomCard
              key={room.id}
              room={room}
              beds={bedsByRoom[room.id] || []}
              residentMap={residentMap}
              activeAssignmentByBed={activeAssignmentByBed}
              onEdit={openEdit}
              onDelete={setDeleteId}
            />
          ))
        )}
      </div>

      {/* Room dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit Room" : "New Room"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div><Label>Room Number *</Label><Input value={form.room_number} onChange={(e) => setForm({ ...form, room_number: e.target.value })} /></div>
            <div><Label>Floor</Label><Input value={form.floor} onChange={(e) => setForm({ ...form, floor: e.target.value })} /></div>
            <div>
              <Label>Number of Beds *</Label>
              <Input type="number" min={0} value={form.capacity} onChange={(e) => setForm({ ...form, capacity: parseInt(e.target.value) || 0 })} />
              {editing && (bedsByRoom[editing.id] || []).some(b => activeAssignmentByBed[b.id]) && (
                <p className="text-xs text-amber-600 mt-1">Note: occupied beds will not be removed when reducing capacity.</p>
              )}
            </div>
            <div>
              <Label>Room Type *</Label>
              <Select value={form.room_type} onValueChange={(v) => setForm({ ...form, room_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">Private</SelectItem>
                  <SelectItem value="shared_male">Shared Male</SelectItem>
                  <SelectItem value="shared_female">Shared Female</SelectItem>
                  <SelectItem value="caregiver">Caregiver</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate(form)} disabled={!form.room_number || !form.room_type || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
         <AlertDialogContent>
           <AlertDialogHeader>
             <AlertDialogTitle>Delete Room?</AlertDialogTitle>
             <AlertDialogDescription>This will permanently delete this room. Beds under it will NOT be automatically removed.</AlertDialogDescription>
           </AlertDialogHeader>
           <AlertDialogFooter>
             <AlertDialogCancel>Cancel</AlertDialogCancel>
             <AlertDialogAction onClick={() => deleteMutation.mutate(deleteId)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
           </AlertDialogFooter>
         </AlertDialogContent>
       </AlertDialog>

      <Dialog open={showImageUpload} onOpenChange={setShowImageUpload}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Upload Facility Image</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <Input
              type="file"
              accept="image/*"
              onChange={(e) => setImageFile(e.target.files?.[0] || null)}
            />
            {imageFile && <p className="text-sm text-muted-foreground">Selected: {imageFile.name}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowImageUpload(false)}>Cancel</Button>
            <Button
              onClick={() => imageFile && uploadImageMutation.mutate(imageFile)}
              disabled={!imageFile || uploadImageMutation.isPending}
            >
              {uploadImageMutation.isPending ? "Uploading..." : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
      );
      }
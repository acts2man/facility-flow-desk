import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { isOfficeFacility } from "@/lib/officeFacility";
import { Building2, Plus, Pencil, Trash2, BedDouble } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import OccupancyBar from "@/components/facility/OccupancyBar";
import { useAuth } from "@/lib/AuthContext";
import { isCareHomeFacility } from "@/lib/myHomesNav";
import { AdministratorOnRecordCell } from "@/components/admincerts/AdministratorOnRecord";
import { useAdministratorOnRecord } from "@/hooks/useAdministratorOnRecord";

const emptyFacility = { name: "", address: "", administrator_name: "", administrator_contact: "", facility_type: "main" };

// facility_type is a free-text column (no DB constraint). These are the three
// known arrangements: "main" care homes, "bed_lease" outside homes, and
// "room_and_board". Legacy/unknown values are preserved on save (the Select just
// won't pre-highlight them) — only an explicit staff change overwrites the type.
const FACILITY_TYPE_OPTIONS = [
  { value: "main", label: "Main" },
  { value: "bed_lease", label: "Bed Lease" },
  { value: "room_and_board", label: "Room and Board" },
  { value: "office", label: "Company Office" },
];

// Changing a facility's type reshapes billing, occupancy, and roster behavior
// (see the facility_type branch points), so editing it is exec-only. Gate on the
// ACTUAL identity — never the impersonated effective role (AuthContext rule) —
// mirroring the FULL_ACCESS_ROLES pattern in admin/BackfillCardReceiptsButton.jsx.
const FACILITY_TYPE_EDIT_ROLES = new Set(["executive_director", "app_manager"]);

export default function Facilities() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyFacility);
  const [deleteId, setDeleteId] = useState(null);
  // "main" = our care homes; "bed_lease" = outside homes we rent beds in.
  const [activeTab, setActiveTab] = useState(() => (new URLSearchParams(window.location.search).get("tab") === "offices" ? "offices" : "main"));
  const qc = useQueryClient();

  // Exec-only gate for viewing/editing facility_type. Uses ACTUAL identity so an
  // impersonating exec can't grant edit rights to the impersonated role.
  const { actualUser, actualFunctionalRole } = useAuth();
  // Read-only "Administrator on record" column: only for the five Administrator Certificates seats (it renders nothing otherwise).
  const { allowed: showOnRecord } = useAdministratorOnRecord();
  const canEditFacilityType = actualUser?.role === "admin" || FACILITY_TYPE_EDIT_ROLES.has(actualFunctionalRole);

  const { data: facilities = [], isLoading } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list("-created_date"),
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: allBeds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["active-assignments"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
  });

  // Build occupancy maps derived from assignments
  const roomsByFacility = useMemo(() =>
    rooms.reduce((acc, r) => { (acc[r.facility_id] ||= []).push(r); return acc; }, {}),
    [rooms]
  );

  const bedsByRoom = useMemo(() =>
    allBeds.reduce((acc, b) => { (acc[b.room_id] ||= []).push(b); return acc; }, {}),
    [allBeds]
  );

  const activeBedIds = useMemo(() => new Set(activeAssignments.map(a => a.bed_id)), [activeAssignments]);

  const sortedFacilities = useMemo(() => {
    const stripNum = (name) => name.replace(/^#\d+\s*/, "");
    return [...facilities].sort((a, b) => stripNum(a.name).localeCompare(stripNum(b.name)));
  }, [facilities]);

  // Split by facility_type. Bed-lease facilities are outside homes we rent beds
  // in; they get their own tab and never mix with the main care-home list.
  // The Care Homes list uses the SHARED isCareHomeFacility helper (facility_type
  // === 'main') so this page and the My Homes sidebar switcher can never drift
  // apart. Behavior is unchanged — this page already tested facility_type === 'main'.
  const mainFacilities     = useMemo(() => sortedFacilities.filter(isCareHomeFacility), [sortedFacilities]);
  // Second tab = outside homes still in use: room and board (and any bed lease
  // home still marked active). The bed lease program ended 11/30/2026; its
  // homes are marked inactive and listed under "Closed bed lease" as history.
  const isOutsideHome = (f) => f.facility_type === "bed_lease" || f.facility_type === "room_and_board";
  const bedLeaseFacilities = useMemo(
    () => sortedFacilities.filter(f => isOutsideHome(f) && (f.status ?? "active") === "active"),
    [sortedFacilities],
  );
  const closedBedLeaseFacilities = useMemo(
    () => sortedFacilities.filter(f => f.facility_type === "bed_lease" && (f.status ?? "active") !== "active"),
    [sortedFacilities],
  );
  // Company offices (SSC main office, SSP office): operations records only, no beds. Not a care home, not in My Homes.
  const officeFacilities = useMemo(
    () => sortedFacilities.filter(f => isOfficeFacility(f) && (f.status ?? "active") === "active"),
    [sortedFacilities],
  );
  const displayedFacilities =
    activeTab === "offices" ? officeFacilities :
    activeTab === "bed_lease" ? bedLeaseFacilities :
    activeTab === "closed_bed_lease" ? closedBedLeaseFacilities :
    mainFacilities;

  const occupancyByFacility = useMemo(() => {
    const map = {};
    for (const f of facilities) {
      const facilityRooms = roomsByFacility[f.id] || [];
      const facilityBeds = facilityRooms.flatMap(r => bedsByRoom[r.id] || []);
      const occupied = facilityBeds.filter(b => activeBedIds.has(b.id)).length;
      map[f.id] = { total: facilityBeds.length, occupied };
    }
    return map;
  }, [facilities, roomsByFacility, bedsByRoom, activeBedIds]);

  // Occupancy summary is scoped to the facilities shown in the active tab, so
  // the main "Care Homes" total never includes bed-lease beds (and vice versa).
  const globalOccupancy = useMemo(() => {
    const tabBeds = displayedFacilities
      .flatMap(f => roomsByFacility[f.id] || [])
      .flatMap(r => bedsByRoom[r.id] || []);
    const total = tabBeds.length;
    const occupied = tabBeds.filter(b => activeBedIds.has(b.id)).length;
    return { total, occupied };
  }, [displayedFacilities, roomsByFacility, bedsByRoom, activeBedIds]);

  const saveMutation = useMutation({
    mutationFn: (data) => editing
      ? base44.entities.Facility.update(editing.id, data)
      : base44.entities.Facility.create(data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["facilities"] }); closeDialog(); },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.Facility.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["facilities"] }); setDeleteId(null); },
  });

  const openNew = () => { setEditing(null); setForm(emptyFacility); setDialogOpen(true); };
  const openEdit = (f) => { setEditing(f); setForm({ name: f.name, address: f.address || "", administrator_name: f.administrator_name || "", administrator_contact: f.administrator_contact || "", facility_type: f.facility_type || "main" }); setDialogOpen(true); };
  const closeDialog = () => { setDialogOpen(false); setEditing(null); setForm(emptyFacility); };

  // Non-exec users never see the facility_type control, so drop it from the save
  // payload entirely — the partial update leaves the stored facility_type
  // untouched (never blanked, never coerced), only exec edits can change it.
  const handleSave = () => {
    const payload = { ...form };
    if (!canEditFacilityType) delete payload.facility_type;
    saveMutation.mutate(payload);
  };

  return (
    <div>
      <PageHeader title="Facilities" description="Manage care homes and facilities">
        <Button onClick={openNew} size="sm"><Plus className="w-4 h-4 mr-2" />Add Facility</Button>
      </PageHeader>

      {/* Global occupancy summary */}
      {globalOccupancy.total > 0 && (
        <Card className="mb-6">
          <CardContent className="p-5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center">
                  <BedDouble className="w-4 h-4 text-primary" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Global Occupancy</p>
                  <p className="text-sm text-foreground">
                    <span className="font-semibold">{globalOccupancy.occupied}</span> occupied ·{" "}
                    <span className="font-semibold">{globalOccupancy.total - globalOccupancy.occupied}</span> vacant ·{" "}
                    <span className="font-semibold">{globalOccupancy.total}</span> total beds
                  </p>
                </div>
              </div>
              <div className="sm:flex-1 sm:max-w-xs">
                <OccupancyBar total={globalOccupancy.total} occupied={globalOccupancy.occupied} showCounts={false} />
                <p className="text-xs text-muted-foreground mt-1 text-right">
                  {globalOccupancy.total > 0 ? Math.round((globalOccupancy.occupied / globalOccupancy.total) * 100) : 0}% occupied
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tabs: our care homes vs. outside bed-lease facilities */}
      <div className="flex gap-1 mb-4">
        <button
          onClick={() => setActiveTab("main")}
          className={`px-3 py-1.5 rounded-md text-xs font-medium ${activeTab === "main" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"}`}
        >
          Care Homes ({mainFacilities.length})
        </button>
        <button
          onClick={() => setActiveTab("bed_lease")}
          className={`px-3 py-1.5 rounded-md text-xs font-medium ${activeTab === "bed_lease" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"}`}
        >
          Room &amp; Board ({bedLeaseFacilities.length})
        </button>
        {officeFacilities.length > 0 && (
          <button
            onClick={() => setActiveTab("offices")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium ${activeTab === "offices" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"}`}
          >
            Company Offices ({officeFacilities.length})
          </button>
        )}
        {closedBedLeaseFacilities.length > 0 && (
          <button
            onClick={() => setActiveTab("closed_bed_lease")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium ${activeTab === "closed_bed_lease" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"}`}
          >
            Closed bed lease ({closedBedLeaseFacilities.length})
          </button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : displayedFacilities.length === 0 ? (
            <EmptyState
              icon={Building2}
              title={activeTab === "main" ? "No care homes yet" : activeTab === "offices" ? "No offices yet" : "No homes here"}
              description={activeTab === "main" ? "Add your first care home to get started." : "Outside room and board homes will appear here."}
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead className="hidden md:table-cell">Address</TableHead>
                  <TableHead className="hidden sm:table-cell">Administrator</TableHead>
                  {showOnRecord && <TableHead className="hidden lg:table-cell">Administrator on record</TableHead>}
                  <TableHead>Occupancy</TableHead>
                  <TableHead className="w-24">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedFacilities.map((f) => {
                  const occ = occupancyByFacility[f.id] || { total: 0, occupied: 0 };
                  return (
                    <TableRow key={f.id}>
                      <TableCell>
                        <div>
                          <Link to={`/care-home?facility_id=${f.id}`} className="font-medium text-primary hover:underline block">{f.name}</Link>
                          {!isOfficeFacility(f) && (
                            <Link to={`/facilities/${f.id}`} className="text-xs text-muted-foreground hover:text-foreground">Beds & Rooms →</Link>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-muted-foreground text-sm">{f.address || "—"}</TableCell>
                      <TableCell className="hidden sm:table-cell text-sm">{f.administrator_name || "—"}</TableCell>
                      {showOnRecord && <TableCell className="hidden lg:table-cell text-sm"><AdministratorOnRecordCell facilityId={f.id} /></TableCell>}
                      <TableCell className="min-w-[140px]">
                        {occ.total > 0 ? (
                          <div className="space-y-1 w-32">
                            <OccupancyBar total={occ.total} occupied={occ.occupied} showCounts={false} />
                            <p className="text-xs text-muted-foreground">{occ.occupied}/{occ.total} beds</p>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">No beds</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(f)}><Pencil className="w-3.5 h-3.5" /></Button>
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => setDeleteId(f.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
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
          <DialogHeader><DialogTitle>{editing ? "Edit Facility" : "New Facility"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div><Label>Name *</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Facility name" /></div>
            {canEditFacilityType && (
              <div>
                <Label>Facility Type</Label>
                <Select value={form.facility_type} onValueChange={(v) => setForm({ ...form, facility_type: v })}>
                  <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
                  <SelectContent>
                    {FACILITY_TYPE_OPTIONS.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div><Label>Address</Label><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Full address" /></div>
            <div><Label>Administrator Name</Label><Input value={form.administrator_name} onChange={(e) => setForm({ ...form, administrator_name: e.target.value })} /></div>
            <div><Label>Administrator Contact</Label><Input value={form.administrator_contact} onChange={(e) => setForm({ ...form, administrator_contact: e.target.value })} placeholder="Phone or email" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button onClick={handleSave} disabled={!form.name || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Facility?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete this facility. Rooms and beds under it will NOT be automatically removed.</AlertDialogDescription>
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
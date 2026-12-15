import React, { useState, useEffect, useMemo, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Users, Plus, Pencil, Trash2, User, ChevronUp, ChevronDown, ChevronsUpDown, Home, BedDouble, RefreshCw } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import ResidentStatusBadge from "@/components/residents/ResidentStatusBadge";
import DoNotReadmitBadge from "@/components/residents/DoNotReadmitBadge";
import ReactivateResidentDialog from "@/components/residents/ReactivateResidentDialog";
import { getPlacementStatus } from "@/lib/placementStatus";
import { useAuth } from "@/lib/AuthContext";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { isOverseerResidentViewer, filterResidentsForOverseer } from "@/lib/overseerResident";
import { canReactivateResident } from "@/lib/permissions";
import { format } from "date-fns";
import { isLiveResidentStatus, getResidentStatus } from "@/lib/residentStatus";
import { isDischargeStatus } from "@/lib/dischargeTypes";
import DuplicatePersonStop, { DuplicateReactivateHost } from "@/components/duplicates/DuplicatePersonStop";
import { useDuplicatePersonCheck } from "@/hooks/useDuplicatePersonCheck";
import { isDuplicateError } from "@/lib/duplicateCheck";
import SignedImage from "@/components/ui/SignedImage";

const emptyResident = { first_name: "", last_name: "", date_of_birth: "", gender: "male", status: "pending" };

export default function Residents() {
  const navigate = useNavigate();
  const { buildReturnTo } = useReturnTo();
  const { actualFunctionalRole, actualUser, functionalRole } = useAuth();
  // Administrator Overseer: list only the residents active in her own homes, view only (no add / edit / delete / reactivate).
  const isOverseer = isOverseerResidentViewer(functionalRole);
  const { allowedFacilityIds, isReady: facilityAccessReady } = useFacilityAccess();
  const canReactivate = canReactivateResident(actualFunctionalRole, actualUser?.role, actualUser);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyResident);
  const [deleteId, setDeleteId] = useState(null);
  // Resident whose reactivation wizard is open (null = closed).
  const [reactivateResident, setReactivateResident] = useState(null);
  // Duplicate person check for the quick-add (create only).
  const dup = useDuplicatePersonCheck({
    firstName: form.first_name, lastName: form.last_name, dob: form.date_of_birth,
    enabled: dialogOpen && !editing,
    onCloseForm: () => { setDialogOpen(false); setEditing(null); setForm(emptyResident); },
  });
  const [sortColumn, setSortColumn] = useState(null);
  const [sortDirection, setSortDirection] = useState("asc");
  // Category filter: "all" | "main" (care homes) | "bed_lease". Default "all".
  const [categoryFilter, setCategoryFilter] = useState("all");
  // "Show inactive" toggle. OFF by default → discharged/deceased residents hidden.
  const [showInactive, setShowInactive] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: rawResidents = [], isLoading: residentsLoading } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list("-created_date"),
  });

  const { data: allAssignments = [], isLoading: assignmentsLoading } = useQuery({
    queryKey: ["all-assignments"],
    queryFn: () => base44.entities.Assignment.list(""),
  });

  const { data: allBeds = [], isLoading: bedsLoading } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: allRooms = [], isLoading: roomsLoading } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: facilities = [], isLoading: facilitiesLoading } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const isLoading = residentsLoading || assignmentsLoading || bedsLoading || roomsLoading || facilitiesLoading || (isOverseer && !facilityAccessReady);

  const facilityMap = React.useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const roomMap = React.useMemo(() => Object.fromEntries(allRooms.map(r => [r.id, r])), [allRooms]);
  const bedMap = React.useMemo(() => Object.fromEntries(allBeds.map(b => [b.id, b])), [allBeds]);

  const getResidentFacility = React.useCallback((residentId) => {
    const activeAssignment = allAssignments.find(a => a.resident_id === residentId && a.status === "active");
    if (!activeAssignment) return null;
    const bed = bedMap[activeAssignment.bed_id];
    if (!bed) return null;
    const room = roomMap[bed.room_id];
    if (!room) return null;
    return facilityMap[room.facility_id] || null;
  }, [allAssignments, bedMap, roomMap, facilityMap]);

  const allResidentsSorted = [...rawResidents].sort((a, b) => {
    const nameA = `${a.first_name} ${a.last_name}`.toLowerCase();
    const nameB = `${b.first_name} ${b.last_name}`.toLowerCase();
    return nameA.localeCompare(nameB);
  });
  const residents = isOverseer
    ? filterResidentsForOverseer(allResidentsSorted, (rid) => getResidentFacility(rid)?.id ?? null, allowedFacilityIds)
    : allResidentsSorted;

  const sortedResidents = useMemo(() => {
    if (!sortColumn) return residents;
    const dir = sortDirection === "asc" ? 1 : -1;
    return [...residents].sort((a, b) => {
      let valA, valB;
      switch (sortColumn) {
        case "name": {
          // Sort by the displayed name (first + last) shown in the row.
          valA = `${a.first_name} ${a.last_name}`;
          valB = `${b.first_name} ${b.last_name}`;
          return valA.localeCompare(valB) * dir;
        }
        case "facility": {
          const fa = getResidentFacility(a.id);
          const fb = getResidentFacility(b.id);
          valA = fa ? fa.name : "—";
          valB = fb ? fb.name : "—";
          return valA.localeCompare(valB, undefined, { numeric: true }) * dir;
        }
        case "address": {
          const fa = getResidentFacility(a.id);
          const fb = getResidentFacility(b.id);
          valA = fa?.address || "—";
          valB = fb?.address || "—";
          return valA.localeCompare(valB) * dir;
        }
        case "status": {
          // Sort by the placement status shown in the row (Placed/Unplaced),
          // derived the same way as ResidentStatusBadge — not resident.status.
          valA = getPlacementStatus(allAssignments.filter(x => x.resident_id === a.id));
          valB = getPlacementStatus(allAssignments.filter(x => x.resident_id === b.id));
          return valA.localeCompare(valB) * dir;
        }
        default:
          return 0;
      }
    });
  }, [residents, sortColumn, sortDirection, getResidentFacility, allAssignments]);

  // Each resident's category is the facility_type of their assigned facility
  // (derived via Assignment → Bed → Room → Facility). No facility → null.
  const getResidentCategory = React.useCallback((residentId) => {
    const f = getResidentFacility(residentId);
    return f?.facility_type || null;
  }, [getResidentFacility]);

  // A resident is CURRENT when status is 'active' or 'placed';
  // INACTIVE when status is 'discharged' or 'deceased'.
  const isInactiveResident = React.useCallback(
    (r) => r.status === "discharged" || r.status === "deceased",
    []
  );
  const isCurrentResident = React.useCallback(
    (r) => isLiveResidentStatus(r.status),
    []
  );

  // Summary counts.
  // Care Home / Bed Lease always reflect the FULL directory (unchanged).
  // Total Residents reflects CURRENT residents only by default, and the full
  // count (current + inactive) when "Show inactive" is ON.
  const summaryCounts = useMemo(() => {
    let careHome = 0;
    let bedLease = 0;
    let inactive = 0;
    let current = 0;
    for (const r of residents) {
      const cat = getResidentCategory(r.id);
      if (cat === "main") careHome += 1;
      else if (cat === "bed_lease") bedLease += 1;
      if (isInactiveResident(r)) inactive += 1;
      if (isCurrentResident(r)) current += 1;
    }
    return {
      total: showInactive ? residents.length : current,
      inactiveHidden: inactive,
      careHome,
      bedLease,
    };
  }, [residents, getResidentCategory, isInactiveResident, isCurrentResident, showInactive]);

  // Apply the "Show inactive" toggle, then the category filter, to the rows
  // shown in the table. The two filters combine.
  const visibleResidents = useMemo(() => {
    let rows = sortedResidents;
    if (!showInactive) rows = rows.filter((r) => !isInactiveResident(r));
    if (categoryFilter !== "all") rows = rows.filter((r) => getResidentCategory(r.id) === categoryFilter);
    return rows;
  }, [sortedResidents, showInactive, isInactiveResident, categoryFilter, getResidentCategory]);

  const ResidentPhoto = ({ resident }) => {
    return (
      <div className="w-10 h-10 rounded-full overflow-hidden flex-shrink-0 bg-muted flex items-center justify-center">
        {resident.profile_image_url ? (
          <SignedImage src={resident.profile_image_url} alt={resident.first_name} className="w-full h-full object-cover" />
        ) : (
          <User className="w-5 h-5 text-muted-foreground" />
        )}
      </div>
    );
  };

  const saveMutation = useMutation({
    mutationFn: async (data) => {
      // A discharge can never be a plain field write: it has to close the stay,
      // release the bed and disarm recurring billing in one transaction
      // (discharge_resident). This quick-edit cannot do that, so it refuses the
      // transition outright rather than leaving a half-discharged resident.
      if (editing && data.status !== editing.status && isDischargeStatus(data.status)) {
        throw new Error("Discharge can't be done from this quick edit. Open the resident and use Discharge — it records the discharge date and type and releases the bed.");
      }
      // Duplicate check: the shared duplicate person check (residents + open
      // leads, fuzzy) runs on the Save click; the database guards the insert.
      if (!editing) {
        Object.assign(data, dup.overrideFields());
        // Generate resident_match_key for new residents
        data.resident_match_key = `${data.first_name.toLowerCase().trim()}|${data.last_name.toLowerCase().trim()}|${data.date_of_birth}`;
      }
      return editing
        ? base44.entities.Resident.update(editing.id, data)
        : base44.entities.Resident.create(data);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["residents", "all"] }); closeDialog(); },
    onError: (err) => {
      if (isDuplicateError(err)) dup.checkNow();
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.Resident.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["residents", "all"] }); setDeleteId(null); },
  });

  const formatDateForInput = (dateStr) => {
    if (!dateStr) return "";
    if (dateStr.includes("/")) {
      const [m, d, y] = dateStr.split("/");
      return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
    return dateStr;
  };

  function handleSort(column) {
    if (sortColumn === column) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortColumn(column);
      setSortDirection("asc");
    }
  }

  function SortableHeader({ column, label, className }) {
    const isActive = sortColumn === column;
    return (
      <TableHead
        className={`cursor-pointer select-none ${className || ""}`}
        onClick={() => handleSort(column)}
      >
        <span className="inline-flex items-center gap-1">
          {label}
          {isActive ? (
            sortDirection === "asc" ? (
              <ChevronUp className="w-3 h-3" />
            ) : (
              <ChevronDown className="w-3 h-3" />
            )
          ) : (
            <ChevronsUpDown className="w-3 h-3 text-muted-foreground/50" />
          )}
        </span>
      </TableHead>
    );
  }

  const openNew = () => { setEditing(null); setForm(emptyResident); setDialogOpen(true); };
  const openEdit = (r) => { setEditing(r); setForm({ first_name: r.first_name, last_name: r.last_name, date_of_birth: formatDateForInput(r.date_of_birth), gender: r.gender || "", status: r.status || "pending" }); setDialogOpen(true); };
  const closeDialog = () => { setDialogOpen(false); setEditing(null); setForm(emptyResident); };
  const saveQuickAdd = async () => {
    if (!editing) {
      const { blocked } = await dup.checkNow();
      if (blocked) return;
    }
    saveMutation.mutate({ ...form });
  };

  return (
    <div>
      <PageHeader title="Residents" description="Manage resident records">
        {!isOverseer && <Button onClick={openNew} size="sm"><Plus className="w-4 h-4 mr-2" />Add Resident</Button>}
      </PageHeader>

      <p className="text-sm text-muted-foreground -mt-4 mb-6">Tip: click a column header to sort — click again to reverse.</p>

      {/* Summary bar — Total reflects current residents (or full count when "Show inactive" is on);
          Care Home / Bed Lease always reflect the full directory. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        {[
          { key: "total", icon: Users, label: "Total Residents", value: summaryCounts.total,
            hint: !showInactive && summaryCounts.inactiveHidden > 0 ? `${summaryCounts.inactiveHidden} inactive hidden` : null },
          { key: "main", icon: Home, label: "Care Home Residents", value: summaryCounts.careHome },
          { key: "bed_lease", icon: BedDouble, label: "Bed Lease Residents", value: summaryCounts.bedLease },
        ].map(({ key, icon: Icon, label, value, hint }) => (
          <Card key={key}>
            <CardContent className="flex items-center gap-3 p-3">
              <div className="w-9 h-9 rounded-md bg-muted flex items-center justify-center flex-shrink-0">
                <Icon className="w-4 h-4 text-muted-foreground" />
              </div>
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground truncate">{label}</div>
                <div className="text-xl font-semibold leading-tight">{value}</div>
                {hint ? <div className="text-[11px] text-muted-foreground/80 leading-tight mt-0.5">{hint}</div> : null}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Category filter + "Show inactive" toggle — both narrow the table and combine */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4">
        <div className="inline-flex rounded-md border bg-muted/40 p-0.5">
          {[
            { value: "all", label: "All" },
            { value: "main", label: "Care Homes" },
            { value: "bed_lease", label: "Bed Lease" },
          ].map(({ value, label }) => (
            <button
              key={value}
              type="button"
              onClick={() => setCategoryFilter(value)}
              className={`px-3 py-1.5 text-sm rounded-[5px] transition-colors ${
                categoryFilter === value
                  ? "bg-background shadow-sm font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {!isOverseer && <label className="inline-flex items-center gap-2 text-sm cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
            className="h-4 w-4 rounded border-input accent-primary cursor-pointer"
          />
          <span className="text-foreground">Show inactive</span>
          <span className="text-xs text-muted-foreground">(discharged / deceased)</span>
        </label>}
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-12"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
          ) : residents.length === 0 ? (
            <EmptyState icon={Users} title="No residents yet" description="Add your first resident." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHeader column="name" label="Name" />
                  <SortableHeader column="facility" label="Facility" className="hidden sm:table-cell" />
                  <SortableHeader column="address" label="Address" className="hidden md:table-cell" />
                  <SortableHeader column="status" label="Status" />
                  {!isOverseer && <TableHead className="w-24">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleResidents.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-3">
                        <ResidentPhoto resident={r} />
                        <button onClick={() => navigate(buildReturnTo(`/residents/${r.id}`))} className="text-primary hover:underline text-left">{r.first_name} {r.last_name}</button>
                        <DoNotReadmitBadge resident={r} />
                      </div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-sm text-muted-foreground">
                      {(() => { const f = getResidentFacility(r.id); return f ? f.name : "—"; })()}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      {(() => { const f = getResidentFacility(r.id); return f?.address || "—"; })()}
                    </TableCell>
                    <TableCell>
                      <ResidentStatusBadge assignments={allAssignments.filter(a => a.resident_id === r.id)} />
                    </TableCell>
                    {!isOverseer && <TableCell>
                      <div className="flex gap-1">
                        {isInactiveResident(r) && canReactivate && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-emerald-700"
                            title="Reactivate resident"
                            onClick={() => setReactivateResident(r)}
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(r)}><Pencil className="w-3.5 h-3.5" /></Button>
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => setDeleteId(r.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
                      </div>
                    </TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit Resident" : "New Resident"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div><Label>First Name *</Label><Input value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></div>
              <div><Label>Last Name *</Label><Input value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} /></div>
            </div>
            <div><Label>Date of Birth *</Label><Input type="date" value={form.date_of_birth || ""} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Gender</Label>
                <Select value={form.gender || ""} onValueChange={(v) => setForm({ ...form, gender: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Status</Label>
                {/* 'Discharged' is deliberately NOT an option here. Setting it
                    from this quick-edit wrote status straight to the resident row
                    and nothing else — no discharge_date, no stay closed, no bed
                    released, no recurring billing disarmed. Discharge is an
                    atomic operation (discharge_resident); it belongs to the
                    Discharge action on the resident's detail page, which
                    collects the required date and type. */}
                <Select value={form.status || ""} onValueChange={(v) => setForm({ ...form, status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    {/* Keep whatever the resident already is visible (e.g. an
                        already-discharged record) so the field is not blank —
                        re-selecting it is a no-op, it just cannot be set here. */}
                    {form.status && !["pending", "active"].includes(form.status) && (
                      <SelectItem value={form.status}>{getResidentStatus(form.status).label}</SelectItem>
                    )}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">
                  To discharge, open the resident and use Discharge — it needs a discharge date and type.
                </p>
              </div>
            </div>
          </div>
          {!editing && <DuplicatePersonStop check={dup} />}
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button onClick={saveQuickAdd} disabled={!form.first_name || !form.last_name || !form.date_of_birth || saveMutation.isPending || (!editing && dup.saveBlocked)}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DuplicateReactivateHost check={dup} />

      {reactivateResident && (
        <ReactivateResidentDialog
          open={!!reactivateResident}
          onOpenChange={(v) => { if (!v) setReactivateResident(null); }}
          resident={reactivateResident}
          onReactivated={() => {
            const id = reactivateResident.id;
            setReactivateResident(null);
            navigate(buildReturnTo(`/residents/${id}`));
          }}
        />
      )}

      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Resident?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete this resident record.</AlertDialogDescription>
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
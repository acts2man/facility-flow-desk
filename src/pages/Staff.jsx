import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Plus, Upload, Users, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import StaffFormDialog from "@/components/workforce/StaffFormDialog";
import { useToast } from "@/components/ui/use-toast";
import { STAFF_ROLE_COLORS, normalizeStaffRole, staffRoleLabel } from "@/lib/staffRoles";
import { getFutureAssignmentCounts } from "@/lib/doNotRehireData";
import { buildAkaDisambiguator, staffMatchesQuery } from "@/lib/staffAka";
import { Input } from "@/components/ui/input";
import { Search } from "lucide-react";
import { pickableFacilities } from "@/lib/facilityPicker";

export default function Staff() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [facilityFilter, setFacilityFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [showUnassigned, setShowUnassigned] = useState(() => searchParams.get("unassigned") === "true");
  const [showDoNotRehire, setShowDoNotRehire] = useState(() => searchParams.get("do_not_rehire") === "true");
  const [selectedContractors, setSelectedContractors] = useState([]);
  const [bulkFacilityIds, setBulkFacilityIds] = useState([]);
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: staffList = [], isLoading } = useQuery({ queryKey: ["staff"], queryFn: () => base44.entities.Staff.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: roleAssignments = [] } = useQuery({
    queryKey: ["staff-role-assignments"],
    queryFn: () => base44.entities.StaffRoleAssignment.list(),
  });

  // staff_id -> distinct roles (each flagged primary), so every card can show
  // all of a person's role chips with the primary highlighted.
  const rolesByStaff = useMemo(() => {
    const map = {};
    for (const ra of roleAssignments) {
      const bucket = (map[ra.staff_id] ||= new Map());
      const cur = bucket.get(ra.staff_role);
      if (!cur || ra.is_primary) bucket.set(ra.staff_role, { staff_role: ra.staff_role, is_primary: cur?.is_primary || !!ra.is_primary });
    }
    return Object.fromEntries(
      Object.entries(map).map(([sid, m]) => {
        const roles = [...m.values()];
        roles.sort((a, b) => (b.is_primary ? 1 : 0) - (a.is_primary ? 1 : 0));
        return [sid, roles];
      })
    );
  }, [roleAssignments]);
  const { data: unassignedContractors = [] } = useQuery({
    queryKey: ["contractors", "unassigned"],
    queryFn: () => base44.entities.Staff.filter({ needs_facility_assignment: true }, undefined, 500),
  });

  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f.name])), [facilities]);

  const doNotRehireCount = useMemo(() => staffList.filter(s => s.do_not_rehire).length, [staffList]);
  const flaggedIds = useMemo(() => staffList.filter(s => s.do_not_rehire).map(s => s.id), [staffList]);
  // Remaining FUTURE shifts per flagged staff member. Flagging never deletes
  // existing rows — these counts surface how many still need manual cleanup.
  const { data: futureShiftCounts = {} } = useQuery({
    queryKey: ["dnr-future-counts", flaggedIds],
    queryFn: () => getFutureAssignmentCounts(flaggedIds),
    enabled: flaggedIds.length > 0,
  });

  // Distinguishing alias per row — only surfaces when 2+ ACTIVE staff share a
  // last name, so same-surname people are never ambiguous in the list. Built
  // over the whole directory (not the filtered view) so a collision is caught
  // even when the list is narrowed to one facility.
  const akaFor = useMemo(() => buildAkaDisambiguator(staffList), [staffList]);

  const filtered = useMemo(() => {
    let list = facilityFilter === "all" ? staffList : staffList.filter(s => s.assigned_facility_id === facilityFilter);
    if (showDoNotRehire) list = list.filter(s => s.do_not_rehire);
    // Search matches first/last/full name AND aka_names ("Snr", "Jr", "Dillion").
    if (search.trim()) list = list.filter(s => staffMatchesQuery(s, search));
    return [...list].sort((a, b) => (a.first_name || "").localeCompare(b.first_name || ""));
  }, [staffList, facilityFilter, showDoNotRehire, search]);

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.Staff.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["staff"] });
      toast({ title: "Staff member deleted" });
      setDeleteTarget(null);
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const bulkAssignMutation = useMutation({
    mutationFn: async ({ contractorIds, facilityIds }) => {
      // `assigned_facility_ids` is NOT a real staff column — writing it makes
      // Postgres reject the whole update. Set the real denormalized
      // `assigned_facility_id` (the primary facility) and clear the flag.
      // Multi-facility membership is modeled by staff_role_assignment rows, not
      // an array column on staff.
      const primaryFacilityId = facilityIds?.[0] || null;
      await Promise.all(
        contractorIds.map(id =>
          base44.entities.Staff.update(id, {
            assigned_facility_id: primaryFacilityId,
            needs_facility_assignment: false,
          })
        )
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["contractors", "unassigned"] });
      setBulkAssignOpen(false);
      setSelectedContractors([]);
      setBulkFacilityIds([]);
      toast({ title: "Facilities assigned successfully." });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleEdit = (s) => { setEditing(s); setFormOpen(true); };
  const handleAdd  = () => { setEditing(null); setFormOpen(true); };

  const toggleContractor = (id) => setSelectedContractors(p =>
    p.includes(id) ? p.filter(x => x !== id) : [...p, id]
  );
  const toggleAllContractors = () => setSelectedContractors(p =>
    p.length === unassignedContractors.length ? [] : unassignedContractors.map(c => c.id)
  );

  return (
    <div>
      <PageHeader title="Staff Directory" description="Manage staff members across all facilities">
        <Button variant="outline" onClick={() => navigate("/staff-import")}><Upload className="w-4 h-4 mr-1.5" />Import Staff</Button>
        <Button onClick={handleAdd}><Plus className="w-4 h-4 mr-1.5" />Add Staff</Button>
      </PageHeader>

      {/* Filters */}
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search name or aka (Snr, Jr…)"
            className="w-64 pl-8"
          />
        </div>
        <Select value={facilityFilter} onValueChange={setFacilityFilter}>
          <SelectTrigger className="w-52"><SelectValue placeholder="All Facilities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Facilities</SelectItem>
            {facilities.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">{filtered.length} staff member{filtered.length !== 1 ? "s" : ""}</span>
        {unassignedContractors.length > 0 && (
          <Button
            variant={showUnassigned ? "default" : "outline"}
            size="sm"
            className={!showUnassigned ? "border-amber-300 text-amber-700 hover:bg-amber-50" : ""}
            onClick={() => { setShowUnassigned(p => !p); setSelectedContractors([]); }}
          >
            Needs Facility Assignment ({unassignedContractors.length})
          </Button>
        )}
        {doNotRehireCount > 0 && (
          <Button
            variant={showDoNotRehire ? "default" : "outline"}
            size="sm"
            className={showDoNotRehire ? "bg-red-600 hover:bg-red-700 text-white" : "border-red-300 text-red-700 hover:bg-red-50"}
            onClick={() => { setShowDoNotRehire(p => !p); setShowUnassigned(false); }}
          >
            DO NOT REHIRE ({doNotRehireCount})
          </Button>
        )}
      </div>

      {showUnassigned ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {unassignedContractors.length} contractor{unassignedContractors.length !== 1 ? "s" : ""} imported without a facility assignment.
            </p>
            {selectedContractors.length > 0 && (
              <Button size="sm" onClick={() => setBulkAssignOpen(true)}>
                Assign Selected ({selectedContractors.length})
              </Button>
            )}
          </div>
          <div className="rounded-lg border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={selectedContractors.length === unassignedContractors.length && unassignedContractors.length > 0}
                      onCheckedChange={toggleAllContractors}
                    />
                  </TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Contact</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {unassignedContractors.map(c => (
                  <TableRow key={c.id} className={selectedContractors.includes(c.id) ? "bg-muted/40" : ""}>
                    <TableCell>
                      <Checkbox
                        checked={selectedContractors.includes(c.id)}
                        onCheckedChange={() => toggleContractor(c.id)}
                      />
                    </TableCell>
                    <TableCell className="font-medium">{c.first_name} {c.last_name}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">
                        {staffRoleLabel(c.role)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{c.email || c.phone || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : isLoading ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={Users} title="No staff members" description="Add your first staff member to get started." />
      ) : (
        <div className="rounded-lg border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Facility</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map(s => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">
                    <Link to={`/staff/${s.id}`} className="hover:underline text-foreground flex items-center gap-2.5">
                      {s.profile_image_url ? (
                        <img src={s.profile_image_url} alt={`${s.first_name} ${s.last_name}`} className="w-8 h-8 rounded-full object-cover shrink-0 border border-border" />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center text-xs font-bold text-muted-foreground shrink-0">
                          {(s.first_name?.[0] || "").toUpperCase()}
                        </div>
                      )}
                      {s.first_name} {s.last_name}
                    </Link>
                    {akaFor(s) && (
                      <span className="ml-10 block text-xs text-muted-foreground">aka {akaFor(s)}</span>
                    )}
                    {s.do_not_rehire && (
                      <span className="ml-2 inline-flex items-center gap-1.5 align-middle">
                        <span className="inline-flex items-center rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                          Do Not Rehire
                        </span>
                        {(futureShiftCounts[s.id] || 0) > 0 && (
                          <span
                            title="Existing future shifts that must be removed manually"
                            className="inline-flex items-center rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700"
                          >
                            {futureShiftCounts[s.id]} future shift{futureShiftCounts[s.id] === 1 ? "" : "s"}
                          </span>
                        )}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {rolesByStaff[s.id]?.length ? (
                      <div className="flex flex-wrap gap-1">
                        {rolesByStaff[s.id].map(r => (
                          <Badge
                            key={r.staff_role}
                            variant="outline"
                            className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(r.staff_role)] || ""} ${r.is_primary ? "ring-1 ring-primary ring-offset-1 font-semibold" : "opacity-80"}`}
                          >
                            {staffRoleLabel(r.staff_role)}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <Badge variant="outline" className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(s.role)] || ""}`}>{staffRoleLabel(s.role)}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {s.assigned_facility_ids?.length > 1 ? (
                      <div className="space-y-0.5">
                        <span className="font-medium text-foreground">{facilityMap[s.assigned_facility_id] || "—"}</span>
                        <p className="text-xs text-muted-foreground">+{s.assigned_facility_ids.length - 1} more</p>
                      </div>
                    ) : (
                      facilityMap[s.assigned_facility_id] || "—"
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{s.contact_email || s.contact_phone || "—"}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={s.status === "active" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}>
                      {s.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => handleEdit(s)}>Edit</Button>
                      <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setDeleteTarget(s)}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <StaffFormDialog open={formOpen} onOpenChange={setFormOpen} staff={editing} />

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Staff Member</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete <strong>{deleteTarget?.first_name} {deleteTarget?.last_name}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => deleteMutation.mutate(deleteTarget.id)} disabled={deleteMutation.isPending}>
              {deleteMutation.isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk Assign Facilities Dialog */}
      <Dialog open={bulkAssignOpen} onOpenChange={setBulkAssignOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Assign Facilities — {selectedContractors.length} Contractor{selectedContractors.length !== 1 ? "s" : ""}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">Select one or more facilities to assign to the selected contractors:</p>
            <div className="border rounded-lg p-3 space-y-2 max-h-52 overflow-y-auto">
              {pickableFacilities(facilities).map(fac => (
                <div key={fac.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`bulk-fac-${fac.id}`}
                    checked={bulkFacilityIds.includes(fac.id)}
                    onCheckedChange={(checked) =>
                      setBulkFacilityIds(p => checked ? [...p, fac.id] : p.filter(id => id !== fac.id))
                    }
                  />
                  <label htmlFor={`bulk-fac-${fac.id}`} className="text-sm cursor-pointer flex-1">{fac.name}</label>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkAssignOpen(false)}>Cancel</Button>
            <Button
              disabled={bulkFacilityIds.length === 0 || bulkAssignMutation.isPending}
              onClick={() => bulkAssignMutation.mutate({ contractorIds: selectedContractors, facilityIds: bulkFacilityIds })}
            >
              {bulkAssignMutation.isPending ? "Assigning…" : `Assign to ${bulkFacilityIds.length} Facilit${bulkFacilityIds.length !== 1 ? "ies" : "y"}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

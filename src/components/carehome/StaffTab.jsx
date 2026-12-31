import { isOwnerAccount } from "@/lib/userVisibility";
import SignedImage from "@/components/ui/SignedImage";
import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canEditUserRoles } from "@/lib/permissions";
import { isOverseerRole } from "@/lib/overseerAccess";
import { telHref } from "@/lib/telHref";
import { Plus, Mail, Phone, User } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import HomeOnboardingCard from "@/components/carehome/HomeOnboardingCard";
import EmptyState from "@/components/EmptyState";
import CareHomeFilesSection from "@/components/carehome/CareHomeFilesSection";
import { fetchHomeStaffLeaderRows, applyHomeStaffLeaderRule } from "@/lib/homeStaffLeaderRule";
import {
  STAFF_ROLE_OPTIONS,
  STAFF_ROLE_COLORS,
  STAFF_ROLE_TO_FUNCTIONAL,
  normalizeStaffRole,
  staffRoleLabel,
} from "@/lib/staffRoles";

// Job titles counted as "admin" in the per-home stat tile.
const ADMIN_STAFF_ROLES = new Set([
  "care_home_director", "stationed_administrator", "administrator_overseer", "team_lead", "office_manager",
]);

export default function StaffTab({ careHome, canManage }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user: me, functionalRole } = useAuth();
  // Changing a login's functional role is an administrator action (the database
  // refuses it for anyone else — guard_functional_assignment_role_email). Other
  // seats can still add the person to this home's staff; the role is left alone.
  const mayEditRoles = canEditUserRoles(me?.role, functionalRole);
  // Administrator Overseer (owner decision 2026-12-04): a VIEW-ONLY list of the people at her homes with name, role, status, phone (tap to
  // call) and email, and nothing else. The database already limits what she can read (staff_directory returns only her homes' people and blanks every other
  // column, migration 20261204014000); this only decides what the screen draws. Every other role keeps exactly what it had.
  const overseerView = isOverseerRole(functionalRole);
  const [addOpen, setAddOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState("");
  const [selectedRole, setSelectedRole] = useState("caregiver");

  const { data: allStaff = [], isLoading } = useQuery({
    queryKey: ["all-staff"],
    queryFn: () => base44.entities.Staff.list(),
  });

  const { data: users = [] } = useQuery({
    queryKey: ["users"],
    queryFn: () => base44.entities.User.list(),
    enabled: addOpen,
  });

  const facilityId = careHome?.facility_id;

  // Overseer only: people who hold an ACTIVE role row at this home (the other way, besides being assigned to it, that a person belongs to a
  // home). Read through staff_role_assignment_directory, which returns her only active rows at her own homes. Other roles never run this.
  const { data: homeRoleRows = [] } = useQuery({
    queryKey: ["staff-role-assignments", "overseer-home", facilityId],
    queryFn: () => base44.entities.StaffRoleAssignment.filter({ facility_id: facilityId, status: "active" }),
    enabled: overseerView && !!facilityId,
  });
  const homeRoleStaffIds = useMemo(() => new Set(homeRoleRows.map(r => r.staff_id)), [homeRoleRows]);

  // Home Directors and Team Leads never show here unless at this home they are the licensee, a caregiver or the administrator on
  // record (owner rule 2026-12-29; decided in the database, see homeStaffLeaderRule.js). While that answer loads, leaders are hidden.
  const { data: leaderAnswer } = useQuery({
    queryKey: ["home-staff-leader-rows", facilityId],
    queryFn: () => fetchHomeStaffLeaderRows(facilityId),
    enabled: !!facilityId,
    staleTime: 5 * 60 * 1000,
  });

  const staffBase = useMemo(() =>
    overseerView
      ? allStaff.filter(s => !!facilityId && (s.assigned_facility_id === facilityId || homeRoleStaffIds.has(s.id)))
      : allStaff.filter(s =>
          s.care_home_assignments?.includes(careHome?.id) ||
          (facilityId && s.assigned_facility_id === facilityId)
        ),
    [allStaff, careHome?.id, facilityId, overseerView, homeRoleStaffIds]
  );
  const staff = useMemo(
    () => applyHomeStaffLeaderRule(staffBase, leaderAnswer ? leaderAnswer.leaders : null),
    [staffBase, leaderAnswer],
  );
  // The role this list shows: a leader who is shown appears as the role that lets her be shown, never as Director / Team Lead.
  const listRole = s => (s.home_list_role === "administrator_on_record" ? "stationed_administrator" : s.home_list_role) || s.role;
  const listRoleLabel = s => s.home_list_label || staffRoleLabel(s.role);

  const isFloat = s => (s.care_home_assignments?.length > 1) || normalizeStaffRole(s.role) === "placement_agent";

  const stats = [
    { label: "Active Staff", value: staff.filter(s => s.status === "active").length, color: "text-blue-600" },
    { label: "Admin Staff", value: staff.filter(s => ADMIN_STAFF_ROLES.has(normalizeStaffRole(listRole(s)))).length, color: "text-purple-600" },
    { label: "Caregivers", value: staff.filter(s => normalizeStaffRole(listRole(s)) === "caregiver").length, color: "text-green-600" },
    { label: "Float/Roaming", value: staff.filter(isFloat).length, color: "text-amber-600" },
  ];

  const addMutation = useMutation({
    mutationFn: async () => {
      const user = users.find(u => u.id === selectedUser);
      if (!user) return;
      const existing = allStaff.find(s => s.user_email === user.email);
      // DO NOT REHIRE hard block: a flagged staff member cannot be re-linked to a
      // facility (which would restore scheduling/payroll eligibility). Refuse
      // before any write. The DB triggers are the ultimate backstop.
      if (existing?.do_not_rehire) {
        throw new Error(
          `${existing.first_name} ${existing.last_name} is flagged DO NOT REHIRE and cannot be added to a facility. ` +
          `Clear the DO NOT REHIRE flag on their staff profile first.`,
        );
      }
      let staffId;
      if (existing) {
        // Allowlist discipline: `care_home_assignments` is NOT a real staff
        // column (the link is modeled by staff_role_assignment rows, created
        // below). Only patch real denormalized columns, and only when unset.
        const patch = {};
        if (facilityId && !existing.assigned_facility_id) patch.assigned_facility_id = facilityId;
        if (!existing.role) patch.role = selectedRole;
        if (Object.keys(patch).length) await base44.entities.Staff.update(existing.id, patch);
        staffId = existing.id;
      } else {
        // Write ONLY real staff columns. `user_email`, `full_name`,
        // `care_home_assignments`, and `assigned_facility_ids` are all phantom
        // (a single unknown column makes Postgres reject the whole insert), and
        // first_name / last_name are required — derive them from the user name.
        const parts = (user.full_name || user.email || "").trim().split(/\s+/);
        const created = await base44.entities.Staff.create({
          first_name: parts[0] || user.email || "Staff",
          last_name: parts.slice(1).join(" "),
          role: selectedRole,
          status: "active",
          assigned_facility_id: facilityId || null,
        });
        staffId = created?.id;
      }

      // HR dimension: one StaffRoleAssignment per (staff, facility). Idempotent.
      if (staffId && facilityId) {
        const rows = await base44.entities.StaffRoleAssignment.filter({ staff_id: staffId });
        const here = rows.find(r => r.facility_id === facilityId);
        if (here) {
          await base44.entities.StaffRoleAssignment.update(here.id, { staff_role: selectedRole, status: "active" });
        } else {
          await base44.entities.StaffRoleAssignment.create({
            staff_id: staffId, facility_id: facilityId, staff_role: selectedRole,
            is_primary: rows.length === 0, // first assignment becomes primary
            status: "active",
          });
        }
      }

      // Permission dimension: ONLY write a functional role when the HR title
      // maps to one. HR-only titles (stationed_administrator,
      // administrator_overseer, team_lead) never touch FunctionalAssignment —
      // doing so would break login access.
      const mappedFunctionalRole = STAFF_ROLE_TO_FUNCTIONAL[selectedRole];
      if (mappedFunctionalRole && !mayEditRoles) {
        return { roleSkipped: true };
      }
      if (mappedFunctionalRole) {
        const fa = await base44.entities.FunctionalAssignment.filter({ user_email: user.email, care_home_id: careHome.id });
        if (fa.length > 0) await base44.entities.FunctionalAssignment.update(fa[0].id, { assigned_role: mappedFunctionalRole });
        else await base44.entities.FunctionalAssignment.create({ user_email: user.email, care_home_id: careHome.id, assigned_role: mappedFunctionalRole });
      }
    },
    onSuccess: (result) => {
      qc.invalidateQueries(["all-staff"]); qc.invalidateQueries(["staff-role-assignments"]); setAddOpen(false);
      if (result?.roleSkipped) {
        toast({ title: "Added to this home", description: "Their login role was not changed — only an administrator can change roles (Admin Users)." });
      }
    },
    onError: (err) => {
      toast({ title: "Cannot add staff", description: err?.message || String(err), variant: "destructive" });
    },
  });

  if (overseerView) {
    return (
      <div className="space-y-4" data-testid="overseer-staff-tab">
        <h3 className="text-sm font-medium">Staff Members ({staff.length})</h3>
        {isLoading ? (
          <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
        ) : staff.length === 0 ? (
          <EmptyState icon={User} title="No staff assigned" description="No staff are assigned to this care home." />
        ) : (
          <div className="space-y-2">
            {staff.map(s => {
              const name = `${s.first_name || ""} ${s.last_name || ""}`.trim();
              return (
                <Card key={s.id}>
                  <CardContent className="p-4 flex items-center gap-4">
                    <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-sm font-bold shrink-0">
                      {(name || "?")[0]?.toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-medium">{name}</p>
                        <Badge className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(listRole(s))] || ""}`}>{listRoleLabel(s)}</Badge>
                      </div>
                      <div className="flex gap-4 mt-1 text-xs text-muted-foreground flex-wrap">
                        {s.contact_email && <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{s.contact_email}</span>}
                        {/* Tap to call (owner decision 2026-12-04): the phone is the ONLY link on this view-only tab. telHref() is the shared
                            helper that strips a free-text number to dialable digits; a number with nothing dialable stays plain text. */}
                        {s.contact_phone && (telHref(s.contact_phone)
                          ? <a href={telHref(s.contact_phone)} className="flex items-center gap-1 text-primary hover:underline"><Phone className="w-3 h-3" />{s.contact_phone}</a>
                          : <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{s.contact_phone}</span>)}
                      </div>
                    </div>
                    <div className="text-right text-xs shrink-0">
                      <div className="flex items-center gap-1.5 justify-end">
                        <span className={`w-1.5 h-1.5 rounded-full ${s.status === "active" ? "bg-green-500" : s.status === "on_leave" ? "bg-amber-500" : "bg-gray-400"}`} />
                        <span className="capitalize text-muted-foreground">{s.status}</span>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {stats.map(s => (
          <Card key={s.label}><CardContent className="p-4">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
          </CardContent></Card>
        ))}
      </div>

      <HomeOnboardingCard facilityId={facilityId} />

      <div className="flex justify-between items-center">
        <h3 className="text-sm font-medium">Staff Members ({staff.length})</h3>
        {canManage && <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="w-3.5 h-3.5 mr-1" />Add Staff</Button>}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : staff.length === 0 ? (
        <EmptyState icon={User} title="No staff assigned" description="Add staff members to this care home." />
      ) : (
        <div className="space-y-2">
          {staff.map(s => (
            <Card key={s.id}>
              <CardContent className="p-4 flex items-center gap-4">
                {s.profile_image_url ? (
                  <SignedImage
                    src={s.profile_image_url}
                    alt={s.full_name}
                    className="w-9 h-9 rounded-full object-cover shrink-0 border border-border"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-sm font-bold shrink-0">
                    {(s.full_name || s.first_name || "?")?.[0]?.toUpperCase()}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium">{s.full_name || `${s.first_name || ""} ${s.last_name || ""}`.trim()}</p>
                    <Badge className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(listRole(s))] || ""}`}>{listRoleLabel(s)}</Badge>
                    {isFloat(s) && <Badge className="text-xs bg-amber-50 text-amber-700">Float/Roaming</Badge>}
                  </div>
                  <div className="flex gap-4 mt-1 text-xs text-muted-foreground flex-wrap">
                    {(s.user_email || s.email) && <span className="flex items-center gap-1"><Mail className="w-3 h-3" />{s.user_email || s.email}</span>}
                    {s.phone && <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{s.phone}</span>}
                  </div>
                </div>
                <div className="text-right text-xs shrink-0">
                  <div className="flex items-center gap-1.5 justify-end">
                    <span className={`w-1.5 h-1.5 rounded-full ${s.status === "active" ? "bg-green-500" : s.status === "on_leave" ? "bg-amber-500" : "bg-gray-400"}`} />
                    <span className="capitalize text-muted-foreground">{s.status}</span>
                  </div>
                  <p className="text-muted-foreground/60 mt-1">Last clock-in unavailable</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {addOpen && (
        <Dialog open onOpenChange={setAddOpen}>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Staff Member</DialogTitle></DialogHeader>
            <div className="space-y-4 py-2">
              <div>
                <Label className="text-xs mb-1 block">Select User</Label>
                <Select value={selectedUser} onValueChange={setSelectedUser}>
                  <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Choose a user..." /></SelectTrigger>
                  <SelectContent>
                    {users.filter(u => !isOwnerAccount(u)).map(u => <SelectItem key={u.id} value={u.id}>{u.full_name} ({u.email})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs mb-1 block">Role</Label>
                <Select value={selectedRole} onValueChange={setSelectedRole}>
                  <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {STAFF_ROLE_OPTIONS.map(o => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
              <Button disabled={!selectedUser || addMutation.isPending} onClick={() => addMutation.mutate()}>
                {addMutation.isPending ? "Adding..." : "Add Staff"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
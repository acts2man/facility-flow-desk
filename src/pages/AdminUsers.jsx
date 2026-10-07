import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertTriangle, Loader2, Building2, ChevronDown, ChevronUp, KeyRound, Pencil, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { roleDisplayName } from "@/lib/permissions";
import TaskRoutingConfigCard from "@/components/tasks/TaskRoutingConfigCard";
import { adminResetSensitiveDocPin } from "@/lib/pinLockedDocsApi";

// Roles that require facility assignment
// home_director / care_home_director removed: they are all-facility back-office
// roles now, so the "Facility Access" picker no longer shows for them.
const FACILITY_SCOPED_ROLES = new Set(["caregiver", "home_admin", "care_home_admin"]);

const FUNCTIONAL_ROLES = [
  "caregiver", "home_admin", "home_director",
  "placement_agent", "accounting_manager", "care_home_admin",
  "care_home_director", "executive_director", "office_manager", "app_manager", "compliance_manager",
  "resident_services_coordinator", "it_department"
];

// Tokens that may ONLY be held as an additional role — never as the primary
// functional role, because they grant no access and a user whose primary role
// was one of these would be locked out. "operations" is the Error Found
// routing token (src/lib/taskErrorFound.js, docs/TASK_ERROR_FOUND_ROUTING.md).
const ADDITIONAL_ONLY_ROLES = ["operations"];
const ADDITIONAL_ROLE_OPTIONS = [...FUNCTIONAL_ROLES, ...ADDITIONAL_ONLY_ROLES];

function FacilitySelector({ userEmail, userId, allFacilities, facilityAccessRecords, onSave, saving }) {
  const current = useMemo(() =>
    new Set(facilityAccessRecords.filter(r => r.user_email === userEmail).map(r => r.facility_id)),
    [facilityAccessRecords, userEmail]
  );
  const [selected, setSelected] = useState(current);
  const [open, setOpen] = useState(false);

  // Sync when external data changes
  useEffect(() => {
    setSelected(new Set(facilityAccessRecords.filter(r => r.user_email === userEmail).map(r => r.facility_id)));
  }, [facilityAccessRecords, userEmail]);

  const toggle = (fid) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(fid) ? next.delete(fid) : next.add(fid);
      return next;
    });
  };

  const handleSave = () => {
    onSave(userEmail, userId, Array.from(selected));
    setOpen(false);
  };

  const count = selected.size;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-2 px-3 py-1.5 border rounded-md text-sm bg-background hover:bg-accent transition-colors w-full min-w-[200px]"
        disabled={saving}
      >
        <Building2 className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
        <span className="flex-1 text-left">{count === 0 ? "No facilities assigned" : `${count} facilit${count !== 1 ? "ies" : "y"}`}</span>
        {open ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
      </button>

      {open && (
        <div className="absolute z-50 mt-1 left-0 w-72 bg-background border rounded-lg shadow-lg p-3">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Assign Facilities</p>
          <div className="space-y-1.5 max-h-48 overflow-y-auto mb-3">
            {allFacilities.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2">No facilities found.</p>
            ) : allFacilities.map(f => (
              <label key={f.id} className="flex items-center gap-2 p-1.5 rounded hover:bg-accent cursor-pointer">
                <Checkbox
                  checked={selected.has(f.id)}
                  onCheckedChange={() => toggle(f.id)}
                />
                <span className="text-sm">{f.name}</span>
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex-1 bg-primary text-primary-foreground text-xs py-1.5 rounded-md hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              onClick={() => setOpen(false)}
              className="flex-1 border text-xs py-1.5 rounded-md hover:bg-accent transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminUsers() {
  const [user, setUser] = useState(null);
  const [users, setUsers] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [facilityAccess, setFacilityAccess] = useState([]);
  const [facilities, setFacilities] = useState([]);
  const [savingStatus, setSavingStatus] = useState({});
  const [feedback, setFeedback] = useState({ message: "", type: "" });
  const [isLoading, setIsLoading] = useState(true);
  const [editingUser, setEditingUser] = useState(null);
  const [editForm, setEditForm] = useState({ first_name: "", last_name: "" });
  const [resetPinUser, setResetPinUser] = useState(null);
  const [resetDocPinUser, setResetDocPinUser] = useState(null);

  useEffect(() => {
    const loadData = async () => {
      try {
        const currentUser = await base44.auth.me();
        setUser(currentUser);

        const [usersRes, assignmentData, facilityData, accessData] = await Promise.all([
          base44.functions.invoke('listAllUsers', {}),
          base44.entities.FunctionalAssignment.list() || [],
          base44.entities.Facility.list() || [],
          base44.entities.UserFacilityAccess.list() || [],
        ]);
        const userData = usersRes?.data?.users || [];

        setUsers(userData);
        setAssignments(assignmentData);
        setFacilities(facilityData);
        setFacilityAccess(accessData);
      } catch (error) {
        console.error("Error loading users:", error);
        setFeedback({ message: "Error loading data", type: "error" });
      } finally {
        setIsLoading(false);
      }
    };
    loadData();
  }, []);

  const showFeedback = (message, type = "success") => {
    setFeedback({ message, type });
    setTimeout(() => setFeedback({ message: "", type: "" }), 3000);
  };

  const handlePlatformRoleChange = async (userId, email, newRole) => {
    setSavingStatus(prev => ({ ...prev, [userId]: true }));
    try {
      const isAdmin = newRole === "admin";
      await base44.entities.User.update(userId, { role: newRole, is_admin: isAdmin });
      setUsers(users.map(u => u.id === userId ? { ...u, role: newRole, is_admin: isAdmin } : u));
      showFeedback(`✓ Platform role updated for ${email}`);
    } catch {
      showFeedback("Error updating role", "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [userId]: false }));
    }
  };

  const handleFunctionalRoleChange = async (email, newRole) => {
    setSavingStatus(prev => ({ ...prev, [email]: true }));
    try {
      const existing = assignments.find(a => a.user_email === email);
      if (existing) {
        await base44.entities.FunctionalAssignment.update(existing.id, { assigned_role: newRole });
      } else {
        await base44.entities.FunctionalAssignment.create({ user_email: email, assigned_role: newRole, care_home_id: "", additional_roles: [] });
      }
      const updated = await base44.entities.FunctionalAssignment.list();
      setAssignments(updated);
      showFeedback(`✓ Functional role updated for ${email}`);
    } catch (error) {
      showFeedback(`Error updating role: ${error.message}`, "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [email]: false }));
    }
  };

  const handleAdditionalRolesChange = async (email, roles) => {
    const key = `add_${email}`;
    setSavingStatus(prev => ({ ...prev, [key]: true }));
    try {
      const existing = assignments.find(a => a.user_email === email);
      if (existing) {
        await base44.entities.FunctionalAssignment.update(existing.id, { additional_roles: roles });
      }
      const updated = await base44.entities.FunctionalAssignment.list();
      setAssignments(updated);
      showFeedback(`✓ Additional roles updated for ${email}`);
    } catch (error) {
      showFeedback(`Error updating roles: ${error.message}`, "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [key]: false }));
    }
  };

  const handleFacilityAccessSave = async (userEmail, userId, facilityIds) => {
    const key = `fac_${userEmail}`;
    setSavingStatus(prev => ({ ...prev, [key]: true }));
    try {
      // Delete existing access records for this user
      const existing = facilityAccess.filter(r => r.user_email === userEmail);
      await Promise.all(existing.map(r => base44.entities.UserFacilityAccess.delete(r.id)));

      // Create new access records
      await Promise.all(facilityIds.map(facilityId =>
        base44.entities.UserFacilityAccess.create({ user_id: userId, user_email: userEmail, facility_id: facilityId })
      ));

      const updated = await base44.entities.UserFacilityAccess.list();
      setFacilityAccess(updated);
      showFeedback(`✓ Facility access updated for ${userEmail}`);
    } catch (error) {
      showFeedback(`Error updating facility access: ${error.message}`, "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [key]: false }));
    }
  };

  const handleEditUser = (user) => {
    setEditingUser(user);
    setEditForm({ first_name: user.first_name || "", last_name: user.last_name || "", email: user.email || "" });
  };

  const handleSaveUserName = async () => {
    if (!editingUser) return;
    setSavingStatus(prev => ({ ...prev, [`name_${editingUser.id}`]: true }));
    try {
      await base44.entities.User.update(editingUser.id, {
        first_name: editForm.first_name,
        last_name: editForm.last_name,
        email: editForm.email,
        full_name: `${editForm.first_name} ${editForm.last_name}`.trim()
      });
      setUsers(users.map(u => u.id === editingUser.id ? { ...u, first_name: editForm.first_name, last_name: editForm.last_name, email: editForm.email, full_name: `${editForm.first_name} ${editForm.last_name}`.trim() } : u));
      setEditingUser(null);
      showFeedback(`✓ User updated for ${editForm.email}`);
    } catch (error) {
      showFeedback(`Error updating user: ${error.message}`, "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [`name_${editingUser.id}`]: false }));
    }
  };

  // Exec-only: clears the target user's Sensitive Document PIN (ACH / credit
  // card forms) and its lockout. Separate PIN from the SSN one. Same contract:
  // refusal comes back as data.error.
  const handleResetDocPin = async (u) => {
    const key = `docpin_${u.id}`;
    setSavingStatus(prev => ({ ...prev, [key]: true }));
    try {
      const data = (await adminResetSensitiveDocPin(u.id)) || {};
      if (data.error === 'not_authorized') {
        showFeedback("Not authorized to reset PINs", "error");
      } else if (data.error === 'user_not_found') {
        showFeedback("User not found", "error");
      } else if (data.error) {
        showFeedback(data.error, "error");
      } else if (data.success && data.had_pin) {
        showFeedback(`✓ Document PIN cleared for ${data.email} — they'll set a new one in their profile`);
      } else if (data.success) {
        showFeedback(`${data.email} had no document PIN set`);
      }
    } catch (error) {
      showFeedback(error.message, "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [key]: false }));
      setResetDocPinUser(null);
    }
  };

  // Exec-only: clears the target user's SSN access PIN and their lockout. The
  // RPC is gated on is_exec() and reports refusal as data.error, not a throw.
  const handleResetSSNPin = async (u) => {
    const key = `pin_${u.id}`;
    setSavingStatus(prev => ({ ...prev, [key]: true }));
    try {
      const res = await base44.functions.invoke('adminResetSSNPin', { user_id: u.id });
      const data = res?.data || {};
      if (data.error === 'not_authorized') {
        showFeedback("Not authorized to reset PINs", "error");
      } else if (data.error === 'user_not_found') {
        showFeedback("User not found", "error");
      } else if (data.error) {
        showFeedback(data.error, "error");
      } else if (data.success && data.had_pin) {
        showFeedback(`✓ PIN cleared for ${data.email} — they'll set a new one on next SSN access`);
      } else if (data.success) {
        showFeedback(`${data.email} had no PIN set; lockout cleared`);
      }
    } catch (error) {
      showFeedback(error.message, "error");
    } finally {
      setSavingStatus(prev => ({ ...prev, [key]: false }));
      setResetPinUser(null);
    }
  };

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div></div>;
  }

  const userAssignment = assignments.find(a => a.user_email === user?.email);
  const isAppManager = userAssignment?.assigned_role === "app_manager" || user?.role === "admin";
  // Mirrors the server's is_exec() gate so the Reset PIN control is never shown
  // to someone the RPC would refuse. Deliberately narrower than isAppManager.
  const isExec = user?.role === "admin";

  if (!user || !isAppManager) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Card className="max-w-md">
          <CardContent className="pt-6 text-center">
            <AlertTriangle className="w-12 h-12 text-destructive mx-auto mb-4" />
            <h2 className="text-lg font-semibold text-foreground mb-2">Access Denied</h2>
            <p className="text-sm text-muted-foreground">App Manager or Admin access required.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="User Access Control"
        description="Manage platform roles, functional roles, and facility access."
      />

      {feedback.message && (
        <Alert className={`mb-6 ${feedback.type === 'success' ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
          <AlertDescription className={feedback.type === 'success' ? 'text-green-800' : 'text-red-800'}>
            {feedback.message}
          </AlertDescription>
        </Alert>
      )}

      {editingUser && (
        <Dialog open={!!editingUser} onOpenChange={() => setEditingUser(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Edit User Name</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-muted-foreground">First Name</label>
                <Input
                  value={editForm.first_name}
                  onChange={(e) => setEditForm({ ...editForm, first_name: e.target.value })}
                  className="mt-1"
                  placeholder="First name"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-muted-foreground">Last Name</label>
                <Input
                  value={editForm.last_name}
                  onChange={(e) => setEditForm({ ...editForm, last_name: e.target.value })}
                  className="mt-1"
                  placeholder="Last name"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-muted-foreground">Email</label>
                <Input
                  value={editForm.email}
                  onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                  className="mt-1"
                  placeholder="Email address"
                  type="email"
                />
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setEditingUser(null)}>Cancel</Button>
                <Button onClick={handleSaveUserName} disabled={savingStatus[`name_${editingUser.id}`]}>
                  {savingStatus[`name_${editingUser.id}`] ? "Saving..." : "Save"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {resetPinUser && (
        <Dialog open={!!resetPinUser} onOpenChange={() => setResetPinUser(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Reset SSN access PIN</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                This clears {`${resetPinUser.first_name || ""} ${resetPinUser.last_name || ""}`.trim() || resetPinUser.email}'s
                {" "}SSN access PIN and unlocks their account. They will be asked to set a new PIN the
                next time they open an SSN. You will not see their old or new PIN.
              </p>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setResetPinUser(null)}>Cancel</Button>
                <Button
                  variant="destructive"
                  onClick={() => handleResetSSNPin(resetPinUser)}
                  disabled={savingStatus[`pin_${resetPinUser.id}`]}
                >
                  {savingStatus[`pin_${resetPinUser.id}`] && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  Reset PIN
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {resetDocPinUser && (
        <Dialog open={!!resetDocPinUser} onOpenChange={() => setResetDocPinUser(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Reset Sensitive Document PIN</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                This clears {`${resetDocPinUser.first_name || ""} ${resetDocPinUser.last_name || ""}`.trim() || resetDocPinUser.email}'s
                {" "}Sensitive Document PIN (ACH / credit card forms) and its lockout. Their SSN PIN is not changed.
                They will set a new PIN in their profile. You will not see their old or new PIN.
              </p>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setResetDocPinUser(null)}>Cancel</Button>
                <Button
                  variant="destructive"
                  onClick={() => handleResetDocPin(resetDocPinUser)}
                  disabled={savingStatus[`docpin_${resetDocPinUser.id}`]}
                >
                  {savingStatus[`docpin_${resetDocPinUser.id}`] && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                  Reset Document PIN
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Users</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Functional Role</TableHead>
                  <TableHead>Additional Roles</TableHead>
                  <TableHead>Facility Access</TableHead>
                  {isExec && <TableHead>SSN PIN</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map(u => {
                  const assignment = assignments.find(a => a.user_email === u.email);
                  const funcRole = assignment?.assigned_role || "";
                  const additionalRoles = assignment?.additional_roles || [];
                  const isScoped = FACILITY_SCOPED_ROLES.has(funcRole);
                  const addKey = `add_${u.email}`;
                  return (
                    <TableRow key={u.id}>
                       <TableCell>
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-medium text-foreground">{`${u.first_name || ""} ${u.last_name || ""}`.trim() || "No Name Set"}</p>
                            <button onClick={() => handleEditUser(u)} className="p-1 hover:bg-accent rounded">
                              <Pencil className="w-3.5 h-3.5 text-muted-foreground" />
                            </button>
                          </div>
                        </TableCell>
                       <TableCell>
                         <div className="flex items-center gap-2">
                           <Select
                             value={u.role}
                             onValueChange={val => handlePlatformRoleChange(u.id, u.email, val)}
                             disabled={savingStatus[u.id]}
                           >
                             <SelectTrigger className="w-28">
                               <SelectValue />
                             </SelectTrigger>
                             <SelectContent>
                               <SelectItem value="user">User</SelectItem>
                               <SelectItem value="admin">Admin</SelectItem>
                             </SelectContent>
                           </Select>
                           {savingStatus[u.id] && <Loader2 className="w-4 h-4 animate-spin" />}
                         </div>
                       </TableCell>
                       <TableCell>
                         <p className="text-xs text-muted-foreground">{u.email}</p>
                       </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Select
                            value={funcRole}
                            onValueChange={val => handleFunctionalRoleChange(u.email, val)}
                            disabled={savingStatus[u.email]}
                          >
                            <SelectTrigger className="w-48">
                              <SelectValue placeholder="No role assigned" />
                            </SelectTrigger>
                            <SelectContent>
                              {FUNCTIONAL_ROLES.map(role => (
                                <SelectItem key={role} value={role}>
                                  {roleDisplayName(role)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {savingStatus[u.email] && <Loader2 className="w-4 h-4 animate-spin" />}
                        </div>
                      </TableCell>
                      <TableCell>
                        {!funcRole ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <div className="flex items-center gap-1 flex-wrap">
                            {additionalRoles.map(r => (
                              <span key={r} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 text-xs">
                                {roleDisplayName(r)}
                                <button
                                  onClick={() => handleAdditionalRolesChange(u.email, additionalRoles.filter(x => x !== r))}
                                  className="hover:text-blue-900"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            ))}
                            <Popover>
                              <PopoverTrigger asChild>
                                <button className="px-2 py-0.5 rounded border text-xs text-muted-foreground hover:bg-accent transition-colors">
                                  + Add
                                </button>
                              </PopoverTrigger>
                              <PopoverContent className="w-52 p-1" align="start">
                                {ADDITIONAL_ROLE_OPTIONS.filter(r => r !== funcRole && !additionalRoles.includes(r)).map(role => (
                                  <button
                                    key={role}
                                    onClick={() => handleAdditionalRolesChange(u.email, [...additionalRoles, role])}
                                    className="w-full text-left px-2 py-1.5 rounded hover:bg-muted text-sm"
                                  >
                                    {roleDisplayName(role)}
                                  </button>
                                ))}
                              </PopoverContent>
                            </Popover>
                            {savingStatus[addKey] && <Loader2 className="w-3 h-3 animate-spin" />}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {u.role === "admin" ? (
                          <Badge className="bg-purple-100 text-purple-700 text-xs">Full Access</Badge>
                        ) : isScoped ? (
                          <FacilitySelector
                            userEmail={u.email}
                            userId={u.id}
                            allFacilities={facilities}
                            facilityAccessRecords={facilityAccess}
                            onSave={handleFacilityAccessSave}
                            saving={savingStatus[`fac_${u.email}`]}
                          />
                        ) : (
                          <Badge variant="outline" className="text-xs text-muted-foreground">All Facilities</Badge>
                        )}
                      </TableCell>
                      {isExec && (
                        <TableCell>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-xs"
                            onClick={() => setResetPinUser(u)}
                            disabled={savingStatus[`pin_${u.id}`]}
                          >
                            {savingStatus[`pin_${u.id}`]
                              ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                              : <KeyRound className="w-3.5 h-3.5 mr-1.5" />}
                            Reset PIN
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-xs ml-1"
                            onClick={() => setResetDocPinUser(u)}
                            disabled={savingStatus[`docpin_${u.id}`]}
                            title="Reset Sensitive Document PIN"
                          >
                            {savingStatus[`docpin_${u.id}`]
                              ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                              : <KeyRound className="w-3.5 h-3.5 mr-1.5" />}
                            Doc PIN
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Department default assignees + the insurance verification default —
          the app_config seats task routing reads (src/lib/taskDepartments.js). */}
      <TaskRoutingConfigCard />
    </>
  );
}
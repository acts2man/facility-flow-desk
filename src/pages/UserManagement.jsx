import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertTriangle, Loader2, Pencil, Check, X, ChevronDown, Camera } from "lucide-react";
import { useRef } from "react";
import FinanceAccessSection from "@/components/admin/FinanceAccessSection";
import ResetSignInCode from "@/components/admin/ResetSignInCode";
import { useAuth } from "@/lib/AuthContext";
import { canEditUserRoles, canAdministerUserAccounts } from "@/lib/permissions";
import { applyActiveChange, setLoginActive, sweepPendingLocks, retryAllFromClick, listPendingLocks } from "@/lib/userLockClient";
import SignedImage from "@/components/ui/SignedImage";
import {
  AVAILABLE_TABS,
  TAB_DESCRIPTIONS,
  TAB_CHILDREN,
  isGroupFullyGranted,
  getGrantedChildKeys,
  setGroupGrant,
} from "@/lib/tabAccessConfig";

const DEPARTMENT_OPTIONS = [
  { value: "placement",         label: "Placement" },
  { value: "accounting",        label: "Accounting" },
  { value: "resident_services", label: "Resident Services" },
  { value: "billing",           label: "Billing" },
  { value: "admin",             label: "Admin" },
  { value: "it_department",     label: "IT Department" },
];

const DEPARTMENT_LABEL_BY_VALUE = Object.fromEntries(
  DEPARTMENT_OPTIONS.map(o => [o.value, o.label])
);

const TROY_EMAIL = "troy@reputationguardians.net";

// Public Supabase Storage bucket shared with the My Profile modal
// (src/components/UserProfileModal.jsx). Same bucket, same upload pattern.
const PROFILE_PHOTO_BUCKET = "user-profile-photos";

export default function UserManagement() {
  // Role changes are an administrator action (enforced by the database guard on
  // user_profile.role). Others can still edit everything else on this form.
  const { user: authUser, functionalRole } = useAuth();
  const mayEditRoles = canEditUserRoles(authUser?.role, functionalRole);
  // Account access settings (active, departments, tab access, inbox email) are
  // likewise administrator-only (guard_user_profile_account_fields).
  const mayAdminAccounts = canAdministerUserAccounts(authUser?.role, functionalRole);
  const [user, setUser] = useState(null);
  const [users, setUsers] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [editingUser, setEditingUser] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState({ message: "", type: "" });
  const photoInputRef = useRef();
  // Leaver-lock: login (Auth) lock/unlock requests an earlier attempt left open.
  const [pendingLocks, setPendingLocks] = useState([]);
  const [lockingIds, setLockingIds] = useState(() => new Set());
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    const loadData = async () => {
      try {
        const currentUser = await base44.auth.me();
        setUser(currentUser);

        const usersRes = await base44.functions.invoke('listAllUsers', {});
        setUsers(usersRes?.data?.users || []);
      } catch (error) {
        console.error("Error loading data:", error);
        setFeedback({ message: "Error loading users", type: "error" });
      } finally {
        setIsLoading(false);
      }
    };

    loadData();
  }, []);

  // Retry-on-open is the only retry mechanism (no scheduler): anything a past
  // lock/unlock left pending or failed is re-run once when an administrator
  // opens this page, and whatever is still open is shown below.
  useEffect(() => {
    if (!mayAdminAccounts) return undefined;
    let live = true;
    sweepPendingLocks().then((open) => { if (live) setPendingLocks(open); }).catch(() => {});
    return () => { live = false; };
  }, [mayAdminAccounts]);

  // After a PARTLY applied change the screen could disagree with the database,
  // so re-read both what is still queued and the user list itself.
  const refreshAfterPartial = async () => {
    try {
      setPendingLocks(await listPendingLocks());
      const res = await base44.functions.invoke('listAllUsers', {});
      setUsers(res?.data?.users || []);
    } catch (e) {
      console.error("Could not refresh after a partial lock change", e);
    }
  };

  // The Retry button is an administrator's click, so a FAILED unlock may be
  // re-run from here. The page-load sweep above never unlocks anything.
  const handleRetryLocks = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      setPendingLocks(await retryAllFromClick(pendingLocks));
    } finally {
      setRetrying(false);
    }
  };

  // is_active is changed ONLY through the set-user-lock function, which also
  // bans / un-bans the Auth login. The switch moves only after the function
  // confirms; on any failure the list is returned unchanged (the switch reverts).
  const handleToggleActive = async (userRecord, value) => {
    setLockingIds(prev => new Set(prev).add(userRecord.id));
    try {
      const r = await applyActiveChange({ users, userId: userRecord.id, active: value });
      if (!r.ok) {
        setFeedback({ message: r.message, type: "error" });
        if (r.partial) await refreshAfterPartial();
        return;
      }
      // Functional update: another row's confirmed change must not be overwritten.
      setUsers(prev => prev.map(u => u.id === userRecord.id ? { ...u, is_active: value } : u));
      setFeedback({ message: `✓ ${userRecord.first_name} ${userRecord.last_name} access ${value ? "enabled" : "disabled"}`, type: "success" });
      setTimeout(() => setFeedback({ message: "", type: "" }), 3000);
    } finally {
      setLockingIds(prev => { const n = new Set(prev); n.delete(userRecord.id); return n; });
    }
  };

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !editingUser) return;
    setSaving(true);
    try {
      // Direct upload to Supabase Storage (the old base44.integrations.Core
      // .UploadFile path is dead off-platform and hung the spinner forever).
      // Unique path per user so re-uploads never collide.
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const path = `${editingUser.id}/${Date.now()}-${safeName}`;

      // No upsert — paths are unique. storage-js can throw a response-parse
      // error ("StorageUnknownError / not valid JSON") AFTER the object was
      // actually created. Treat an upload error as INCONCLUSIVE: verify the
      // object exists before declaring failure.
      const { error: uploadError } = await supabase.storage
        .from(PROFILE_PHOTO_BUCKET)
        .upload(path, file, { contentType: file.type || "image/jpeg" });

      if (uploadError) {
        const folder = path.split("/")[0];
        const fname = path.split("/").slice(1).join("/");
        const { data: listed } = await supabase.storage
          .from(PROFILE_PHOTO_BUCKET)
          .list(folder, { search: fname });
        const created = Array.isArray(listed) && listed.some((o) => o.name === fname);
        if (!created) throw uploadError; // genuine failure — object was not created
        console.warn("[UserManagement] upload reported an error but the object exists; continuing.", uploadError);
      }

      // Derive the public URL from OUR path — independent of the upload return shape.
      const publicUrl = supabase.storage
        .from(PROFILE_PHOTO_BUCKET)
        .getPublicUrl(path).data.publicUrl;

      // Persist via the routed RPC (admin updating another user's photo).
      await base44.functions.invoke("updateUserProfilePicture", {
        userId: editingUser.id,
        profilePictureUrl: publicUrl,
      });

      setEditForm(f => ({ ...f, profile_picture_url: publicUrl }));
      setUsers(prev => prev.map(u => u.id === editingUser.id ? { ...u, profile_picture_url: publicUrl } : u));
    } catch (error) {
      console.error("Error uploading profile picture:", error);
      setFeedback({ message: `Photo upload failed: ${error?.message || error}`, type: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleEditClick = (userRecord) => {
    // Read multi-dept from `departments` array, fall back to legacy single
    // `department` for users not yet backfilled.
    const initialDepts = Array.isArray(userRecord.departments) && userRecord.departments.length > 0
      ? userRecord.departments
      : (userRecord.department ? [userRecord.department] : []);
    setEditingUser(userRecord);
    setEditForm({
      firstName: userRecord.first_name || "",
      lastName: userRecord.last_name || "",
      fullName: userRecord.display_name || `${userRecord.first_name || ""} ${userRecord.last_name || ""}`.trim(),
      role: userRecord.role || "user",
      inbox_email: userRecord.inbox_email || "",
      departments: initialDepts,
      is_active: userRecord.is_active === true,
      profile_picture_url: userRecord.profile_picture_url || "",
      tab_access: userRecord.tab_access || [],
    });
  };

  const toggleDepartment = (value) => {
    setEditForm(prev => {
      const current = prev.departments || [];
      const next = current.includes(value)
        ? current.filter(d => d !== value)
        : [...current, value];
      return { ...prev, departments: next };
    });
  };

  const handleSaveChanges = async () => {
    if (!editForm.firstName.trim() || !editForm.lastName.trim()) {
      setFeedback({ message: "First and last name are required", type: "error" });
      return;
    }

    setSaving(true);
    try {
      // App Access goes through set-user-lock (is_active + Auth ban + sessions),
      // never through User.update. It runs FIRST, so a refusal saves nothing.
      // Compare with the LATEST value in the list (a row toggle may have moved it
      // while this dialog was open), not the value the dialog opened with.
      const currentActive = users.find(u => u.id === editingUser.id)?.is_active === true;
      if (mayAdminAccounts && editForm.is_active !== currentActive) {
        const lock = await setLoginActive({ userId: editingUser.id, active: editForm.is_active });
        if (!lock.ok) {
          setEditForm(prev => ({ ...prev, is_active: currentActive }));
          setFeedback({ message: lock.message, type: "error" });
          if (lock.partial) await refreshAfterPartial();
          return;
        }
        setUsers(prev => prev.map(u => u.id === editingUser.id ? { ...u, is_active: editForm.is_active } : u));
        setEditingUser(prev => ({ ...prev, is_active: editForm.is_active }));
      }

      // Update name
      await base44.functions.invoke("updateUserName", {
        userId: editingUser.id,
        firstName: editForm.firstName,
        lastName: editForm.lastName,
        fullName: editForm.fullName || `${editForm.firstName} ${editForm.lastName}`,
      });

      // Persist `departments` (the source of truth) plus a legacy
      // `department = departments[0]` mirror for any code path that still
      // reads the single field.
      const depts = editForm.departments || [];
      // Account access fields are sent only by an account administrator; for
      // anyone else they are left out entirely, so an untouched form can never
      // look like a change (e.g. a null inbox_email re-saved as "").
      const patch = { role: editForm.role };
      if (mayAdminAccounts) {
        Object.assign(patch, {
          inbox_email: editForm.inbox_email,
          departments: depts,
          department: depts[0] || null,
          tab_access: editForm.tab_access || [],
        });
      }
      await base44.entities.User.update(editingUser.id, patch);

      // Refresh user list
      const updatedRes = await base44.functions.invoke('listAllUsers', {});
      setUsers(updatedRes?.data?.users || []);
      setEditingUser(null);
      setFeedback({ message: `✓ User updated successfully`, type: "success" });
      setTimeout(() => setFeedback({ message: "", type: "" }), 3000);
    } catch (error) {
      console.error("Error updating user:", error);
      setFeedback({ message: `Error: ${error.message}`, type: "error" });
    } finally {
      setSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Card className="max-w-md">
          <CardContent className="pt-6 text-center">
            <AlertTriangle className="w-12 h-12 text-destructive mx-auto mb-4" />
            <h2 className="text-lg font-semibold text-foreground mb-2">Access Denied</h2>
            <p className="text-sm text-muted-foreground">You must be logged in.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="User Management"
        description="View and edit user profiles, identity, and permissions."
      />

      {mayAdminAccounts && pendingLocks.length > 0 && (
        <Alert className="mb-4 border-amber-300 bg-amber-50">
          <AlertDescription className="flex items-center justify-between gap-3 text-amber-900">
            <span>
              {pendingLocks.filter(r => r.action === "lock").length > 0 && (
                <>{pendingLocks.filter(r => r.action === "lock").length} login(s) deactivated but not locked yet. </>
              )}
              {pendingLocks.filter(r => r.action === "unlock").length > 0 && (
                <>{pendingLocks.filter(r => r.action === "unlock").length} unlock(s) failed: Retry will unlock those accounts.</>
              )}
            </span>
            <Button size="sm" variant="outline" onClick={handleRetryLocks} disabled={retrying}>
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {feedback.message && (
        <Alert className={`mb-6 ${feedback.type === "success" ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
          <AlertDescription className={feedback.type === "success" ? "text-green-800" : "text-red-800"}>
            {feedback.message}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>All Users ({users.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name / Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Access</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan="5" className="text-center py-8 text-muted-foreground">
                      No users found
                    </TableCell>
                  </TableRow>
                ) : (
                  users.map(u => (
                    <TableRow key={u.id}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          {u.profile_picture_url ? (
                            <SignedImage src={u.profile_picture_url} alt="" className="w-8 h-8 rounded-full object-cover shrink-0 border border-border" />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center text-xs font-bold text-muted-foreground shrink-0">
                              {(u.first_name?.[0] || u.email?.[0] || "?").toUpperCase()}
                            </div>
                          )}
                          <div>
                            <div className="font-medium text-foreground">
                              {u.display_name
                                ? u.display_name
                                : (u.first_name && u.last_name
                                  ? `${u.first_name} ${u.last_name}`
                                  : u.first_name || u.last_name || "No Name Set")}
                            </div>
                            <div className="text-xs text-muted-foreground">{u.email}</div>
                          </div>
                        </div>
                      </TableCell>
                      
                      <TableCell>
                        <span className="inline-block px-2 py-1 rounded text-xs font-medium bg-blue-100 text-blue-800">
                          {u.role || "user"}
                        </span>
                      </TableCell>
                      <TableCell>
                        {u.email === TROY_EMAIL ? (
                          <span className="text-xs text-emerald-600 font-medium">Always Active</span>
                        ) : (
                          <Switch
                            checked={u.is_active === true}
                            onCheckedChange={(val) => handleToggleActive(u, val)}
                            disabled={!mayAdminAccounts || lockingIds.has(u.id)}
                            title={mayAdminAccounts ? undefined : "Only an administrator can turn access on or off"}
                          />
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {u.created_date ? new Date(u.created_date).toLocaleDateString() : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleEditClick(u)}
                          className="gap-2"
                        >
                          <Pencil className="w-4 h-4" />
                          Edit
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Temporary finance access. Renders nothing (and queries nothing) unless
          the signed-in user is an admin. */}
      <FinanceAccessSection users={users} />

      {/* Edit User Modal */}
      <Dialog open={!!editingUser} onOpenChange={(open) => !open && setEditingUser(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>Edit User</DialogTitle>
          </DialogHeader>

          {editingUser && (
            <div className="space-y-4 overflow-y-auto flex-1 pr-1">
              {/* Profile Photo */}
              <div className="flex justify-center">
                <div className="relative group cursor-pointer" onClick={() => photoInputRef.current?.click()}>
                  {editForm.profile_picture_url ? (
                    <SignedImage src={editForm.profile_picture_url} alt="" className="w-20 h-20 rounded-full object-cover border-2 border-border" />
                  ) : (
                    <div className="w-20 h-20 rounded-full bg-muted flex items-center justify-center text-2xl font-bold text-muted-foreground border-2 border-border">
                      {(editForm.firstName?.[0] || editingUser.email?.[0] || "?").toUpperCase()}
                    </div>
                  )}
                  <div className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    <Camera className="w-6 h-6 text-white" />
                  </div>
                </div>
                <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />
              </div>

              {/* Read-only fields */}
              <div className="bg-muted p-3 rounded-md space-y-2">
                <div>
                  <label className="text-xs font-semibold text-muted-foreground">USER ID</label>
                  <div className="text-sm font-mono text-foreground">{editingUser.id}</div>
                </div>
                <div>
                  <label className="text-xs font-semibold text-muted-foreground">CREATED</label>
                  <div className="text-sm text-foreground">
                    {editingUser.created_date ? new Date(editingUser.created_date).toLocaleDateString() : "—"}
                  </div>
                </div>
              </div>

              {/* Editable fields */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-semibold text-foreground">First Name</label>
                  <Input
                    value={editForm.firstName}
                    onChange={(e) => setEditForm({ ...editForm, firstName: e.target.value })}
                    placeholder="First name"
                    className="mt-1"
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold text-foreground">Last Name</label>
                  <Input
                    value={editForm.lastName}
                    onChange={(e) => setEditForm({ ...editForm, lastName: e.target.value })}
                    placeholder="Last name"
                    className="mt-1"
                    disabled={saving}
                  />
                </div>
              </div>

              <div>
                <label className="text-sm font-semibold text-foreground">
                  Display Name <span className="text-xs text-muted-foreground font-normal">(overrides what shows in the Name column)</span>
                </label>
                <Input
                  value={editForm.fullName}
                  onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })}
                  placeholder="e.g. Nina Johnson"
                  className="mt-1"
                  disabled={saving}
                />
              </div>

              <div>
                <label className="text-sm font-semibold text-foreground">Login Email <span className="text-xs text-muted-foreground font-normal">(read-only)</span></label>
                <Input
                  type="email"
                  value={editingUser?.email || ""}
                  className="mt-1 bg-muted text-muted-foreground"
                  disabled
                  readOnly
                />
              </div>

              <div>
                <label className="text-sm font-semibold text-foreground">Inbox Email</label>
                <Input
                  type="email"
                  value={editForm.inbox_email}
                  onChange={(e) => setEditForm({ ...editForm, inbox_email: e.target.value })}
                  placeholder="e.g. djohnson@inbox.sacseniorcarecrm.com"
                  className="mt-1"
                  disabled={saving || !mayAdminAccounts}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-semibold text-foreground">Departments</label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        type="button"
                        className="mt-1 w-full justify-between font-normal h-auto min-h-[2.25rem] py-1.5 px-2"
                        disabled={saving || !mayAdminAccounts}
                      >
                        <div className="flex flex-wrap gap-1 items-center">
                          {(editForm.departments || []).length === 0 ? (
                            <span className="text-muted-foreground">Select…</span>
                          ) : (
                            (editForm.departments || []).map(d => (
                              <span
                                key={d}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-muted text-xs"
                              >
                                {DEPARTMENT_LABEL_BY_VALUE[d] || d}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); toggleDepartment(d); }}
                                  className="text-muted-foreground hover:text-foreground"
                                  aria-label={`Remove ${d}`}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            ))
                          )}
                        </div>
                        <ChevronDown className="w-4 h-4 opacity-50 shrink-0 ml-1" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-1" align="start">
                      {DEPARTMENT_OPTIONS.map(opt => {
                        const checked = (editForm.departments || []).includes(opt.value);
                        return (
                          <label
                            key={opt.value}
                            className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm"
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => toggleDepartment(opt.value)}
                            />
                            <span>{opt.label}</span>
                          </label>
                        );
                      })}
                    </PopoverContent>
                  </Popover>
                </div>

                <div>
                  <label className="text-sm font-semibold text-foreground">Role</label>
                  <Select
                    value={editForm.role}
                    onValueChange={(value) => setEditForm({ ...editForm, role: value })}
                    disabled={saving || !mayEditRoles}
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="user">User</SelectItem>
                      <SelectItem value="admin">Admin</SelectItem>
                      <SelectItem value="manager">Manager</SelectItem>
                      <SelectItem value="accounting">Accounting</SelectItem>
                      <SelectItem value="resident_services">Resident Services</SelectItem>
                      <SelectItem value="placement">Placement</SelectItem>
                      <SelectItem value="caregiver">Caregiver</SelectItem>
                    </SelectContent>
                  </Select>
                  {!mayEditRoles && (
                    <p className="text-xs text-muted-foreground mt-1">Only an administrator can change a user's role.</p>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between py-2 border rounded-md px-3">
                <label className="text-sm font-semibold text-foreground">App Access</label>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{editForm.is_active ? "Enabled" : "Disabled"}</span>
                  <Switch
                    checked={editForm.is_active}
                    onCheckedChange={(val) => setEditForm({ ...editForm, is_active: val })}
                    disabled={saving || !mayAdminAccounts}
                  />
                </div>
              </div>

              {mayAdminAccounts && editingUser?.id && (
                <ResetSignInCode
                  userId={editingUser.id}
                  userName={[editingUser.first_name, editingUser.last_name].filter(Boolean).join(" ") || editingUser.display_name || editingUser.email}
                  isSelf={editingUser.id === authUser?.id}
                />
              )}

              <div>
                <label className="text-sm font-semibold text-foreground">Additional Tab Access</label>
                {!mayAdminAccounts && (
                  <p className="text-xs text-muted-foreground">Only an administrator can change access, departments, inbox email or tabs.</p>
                )}
                <p className="text-xs text-muted-foreground mb-3">Grant access to additional tabs (stacks with functional role permissions)</p>
                <div className="grid grid-cols-2 gap-2">
                  {AVAILABLE_TABS.map(tab => {
                    const children = TAB_CHILDREN[tab];

                    // ── Granular parent (Facilities / Workforce) ──────────────
                    if (children && children.length > 0) {
                      const current = editForm.tab_access || [];
                      const grantedKeys = getGrantedChildKeys(current, tab);
                      const fully = isGroupFullyGranted(current, tab);
                      const some = grantedKeys.length > 0 && !fully;
                      const parentState = fully ? true : (some ? "indeterminate" : false);
                      const applyKeys = (nextKeys) =>
                        setEditForm({ ...editForm, tab_access: setGroupGrant(current, tab, nextKeys) });
                      return (
                        <div key={tab} className="col-span-2 rounded-md border">
                          <label className="flex items-start gap-2 p-2 rounded-t-md hover:bg-muted cursor-pointer">
                            <Checkbox
                              disabled={!mayAdminAccounts}
                              checked={parentState}
                              className="data-[state=indeterminate]:bg-primary/50 data-[state=indeterminate]:text-primary-foreground data-[state=indeterminate]:border-primary"
                              onCheckedChange={() =>
                                applyKeys(fully ? [] : children.map(c => c.key))
                              }
                            />
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-medium text-foreground">
                                {tab}
                                <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                                  ({grantedKeys.length}/{children.length})
                                </span>
                              </div>
                              <div className="text-[10px] text-muted-foreground">{TAB_DESCRIPTIONS[tab]}</div>
                            </div>
                          </label>
                          <div className="pl-8 pr-2 pb-2 flex flex-col gap-1">
                            {children.map(child => {
                              const childChecked = grantedKeys.includes(child.key);
                              return (
                                <label key={child.key} className="flex items-start gap-2 p-1.5 rounded hover:bg-muted cursor-pointer">
                                  <Checkbox
                              disabled={!mayAdminAccounts}
                                    checked={childChecked}
                                    onCheckedChange={() =>
                                      applyKeys(
                                        childChecked
                                          ? grantedKeys.filter(k => k !== child.key)
                                          : [...grantedKeys, child.key]
                                      )
                                    }
                                  />
                                  <div className="flex-1 min-w-0">
                                    <div className="text-xs font-medium text-foreground">{child.label}</div>
                                    {child.description && (
                                      <div className="text-[10px] text-muted-foreground">{child.description}</div>
                                    )}
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    }

                    // ── Standard all-or-nothing tab (unchanged) ───────────────
                    const isChecked = (editForm.tab_access || []).includes(tab);
                    return (
                      <label key={tab} className="flex items-start gap-2 p-2 rounded hover:bg-muted cursor-pointer">
                        <Checkbox
                              disabled={!mayAdminAccounts}
                          checked={isChecked}
                          onCheckedChange={() => {
                            const current = editForm.tab_access || [];
                            const next = isChecked
                              ? current.filter(t => t !== tab)
                              : [...current, tab];
                            setEditForm({ ...editForm, tab_access: next });
                          }}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium text-foreground">{tab}</div>
                          <div className="text-[10px] text-muted-foreground">{TAB_DESCRIPTIONS[tab]}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
              </div>
              )}

          <DialogFooter className="gap-2 pt-4 border-t mt-2 shrink-0">
            <Button
              variant="outline"
              onClick={() => setEditingUser(null)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              onClick={handleSaveChanges}
              disabled={saving}
              className="gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  Save Changes
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
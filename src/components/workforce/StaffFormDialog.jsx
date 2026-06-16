import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { Eye, EyeOff, Lock, Plus, Trash2 } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canAccessPayroll } from "@/lib/permissions";
import { provisionVendorFromStaff } from "@/lib/provisionVendorFromStaff";
import { STAFF_ROLE_OPTIONS, normalizeStaffRole } from "@/lib/staffRoles";
import { findSimilarNames } from "@/lib/nameSimilarity";
import SimilarNameWarning from "@/components/common/SimilarNameWarning";
import SSNField from "@/components/security/SSNField";

const SSN_LIKE_TYPES = new Set(["ssn", "itin"]);

// Stable client-side group keys (UI only — never persisted).
let _groupSeq = 0;
const newGroupKey = () => `grp_${++_groupSeq}`;

// Pay now lives per-role on StaffRoleAssignment, not on Staff. These fields
// seed each role group; the staff-level copy is synced from the primary group.
const EMPTY_PAY = { pay_rate: "", pay_rate_type: "", pay_frequency: "", pay_cycle_start_date: "", pay_one_time_date: "" };

const EMPTY = {
  first_name: "", last_name: "", role: "caregiver",
  assigned_facility_id: "", assigned_facility_ids: [],
  phone: "", email: "",
  address_street: "", address_city: "", address_state: "", address_zip: "",
  status: "active",
  tax_id_type: "", tax_id_last4: "", tax_id_encrypted: "",
};

export default function StaffFormDialog({ open, onOpenChange, staff }) {
  const [form, setForm] = useState(EMPTY);
  const [taxIdInput, setTaxIdInput] = useState("");
  const [showTaxId, setShowTaxId] = useState(false);
  const [taxIdChanged, setTaxIdChanged] = useState(false);
  const [alsoVendor, setAlsoVendor] = useState(false);
  // HR job-title assignments, grouped by role. Each group = one role + many
  // facilities; on save each group expands to one StaffRoleAssignment row per
  // facility. `loadedRows` holds the rows fetched for this staff so we can diff.
  const [roleGroups, setRoleGroups] = useState([]);
  const [loadedRows, setLoadedRows] = useState([]);
  const qc = useQueryClient();
  const { toast } = useToast();
  const { functionalRole } = useAuth();
  const showPayroll = canAccessPayroll(functionalRole);

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });

  // Advisory duplicate-name check (create only). Reuses the cached ["staff"]
  // list so no extra fetch when the Staff page is already mounted.
  const { data: allStaff = [] } = useQuery({
    queryKey: ["staff"],
    queryFn: () => base44.entities.Staff.list(),
    enabled: open && !staff,
  });
  const candidateName = `${form.first_name || ""} ${form.last_name || ""}`.trim();
  const [debouncedName, setDebouncedName] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedName(candidateName), 300);
    return () => clearTimeout(t);
  }, [candidateName]);
  const similarStaff = useMemo(
    () => (!staff && debouncedName
      ? findSimilarNames(debouncedName, allStaff, { nameOf: s => `${s.first_name || ""} ${s.last_name || ""}`.trim() })
      : []),
    [staff, debouncedName, allStaff],
  );
  // Non-destructive: open the existing staff record in a new tab so the
  // half-filled create form is preserved.
  const viewExistingStaff = (rec) => window.open(`/staff/${rec.id}`, "_blank", "noopener");

  // On edit, detect whether this staff member is already linked to a Vendor.
  const { data: linkedVendor = null } = useQuery({
    queryKey: ["vendor-for-staff", staff?.id],
    queryFn: () => base44.entities.Vendor.filter({ staff_id: staff.id }, "", 1).then(r => r[0] || null),
    enabled: !!staff?.id && showPayroll && open,
  });
  const vendorAlreadyLinked = !!linkedVendor;

  // Existing per-facility role rows for this staff (HR dimension).
  const { data: existingRoleRows = [] } = useQuery({
    queryKey: ["staff-role-assignments", staff?.id],
    queryFn: () => base44.entities.StaffRoleAssignment.filter({ staff_id: staff.id }),
    enabled: !!staff?.id && open,
  });
  // Value-stable signal so the seeding effect doesn't loop on the default [].
  const rowsKey = existingRoleRows.map(r => r.id).join(",");

  useEffect(() => {
    if (open) {
      setForm(staff ? { ...EMPTY, ...staff, assigned_facility_ids: staff.assigned_facility_ids || [] } : EMPTY);
      setTaxIdInput("");
      setTaxIdChanged(false);
      setShowTaxId(false);
      setAlsoVendor(false);
    }
  }, [staff, open]);

  // Seed the role groups from existing rows, or — for staff with no rows yet
  // (pre-backfill) — from the legacy Staff.role + assigned_facility_id so the
  // form shows their real role instead of blank.
  useEffect(() => {
    if (!open) return;
    if (!staff) {
      setRoleGroups([{ key: newGroupKey(), staff_role: "caregiver", facility_ids: [], is_primary: true, ...EMPTY_PAY }]);
      setLoadedRows([]);
      return;
    }
    if (existingRoleRows.length > 0) {
      const byRole = {};
      let primaryRole = null;
      for (const r of existingRoleRows) {
        (byRole[r.staff_role] ||= []).push(r);
        if (r.is_primary) primaryRole = r.staff_role;
      }
      const groups = Object.entries(byRole).map(([role, rows]) => {
        // Pay lives per (staff, role): rows for the same role share one pay set.
        // Prefer the primary row's values, else the first row's.
        const src = rows.find(x => x.is_primary) || rows[0];
        return {
          key: newGroupKey(),
          staff_role: role,
          facility_ids: rows.map(x => x.facility_id),
          is_primary: role === primaryRole,
          pay_rate: src?.pay_rate ?? "",
          pay_rate_type: src?.pay_rate_type ?? "",
          pay_frequency: src?.pay_frequency ?? "",
          pay_cycle_start_date: src?.pay_cycle_start_date ?? "",
          pay_one_time_date: src?.pay_one_time_date ?? "",
        };
      });
      if (!groups.some(g => g.is_primary) && groups[0]) groups[0].is_primary = true;
      setRoleGroups(groups);
      setLoadedRows(existingRoleRows);
    } else {
      // Pre-backfill staff: seed the single role from legacy Staff fields,
      // including the legacy staff-level pay so it isn't lost on first save.
      const seededRole = normalizeStaffRole(staff.role) || "caregiver";
      const facIds = staff.assigned_facility_id ? [staff.assigned_facility_id] : [];
      setRoleGroups([{
        key: newGroupKey(), staff_role: seededRole, facility_ids: facIds, is_primary: true,
        pay_rate: staff.pay_rate ?? "",
        pay_rate_type: staff.pay_rate_type ?? "",
        pay_frequency: staff.pay_frequency ?? "",
        pay_cycle_start_date: staff.pay_cycle_start_date ?? "",
        pay_one_time_date: "",
      }]);
      setLoadedRows([]);
    }
  }, [open, staff, rowsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const f = (k) => (v) => setForm(p => ({ ...p, [k]: v }));

  // ── Role-group editing ──────────────────────────────────────────────────
  const rolesUsedByOthers = (key) => new Set(roleGroups.filter(g => g.key !== key).map(g => g.staff_role));
  const facilitiesUsedByOthers = (key) => new Set(roleGroups.filter(g => g.key !== key).flatMap(g => g.facility_ids));

  const setGroupRole = (key, role) =>
    setRoleGroups(gs => gs.map(g => (g.key === key ? { ...g, staff_role: role } : g)));

  const setGroupPay = (key, field, value) =>
    setRoleGroups(gs => gs.map(g => (g.key === key ? { ...g, [field]: value } : g)));

  const toggleGroupFacility = (key, facilityId) =>
    setRoleGroups(gs => gs.map(g => {
      if (g.key !== key) return g;
      const has = g.facility_ids.includes(facilityId);
      return { ...g, facility_ids: has ? g.facility_ids.filter(x => x !== facilityId) : [...g.facility_ids, facilityId] };
    }));

  const setPrimaryGroup = (key) =>
    setRoleGroups(gs => gs.map(g => ({ ...g, is_primary: g.key === key })));

  const addGroup = () => {
    const used = new Set(roleGroups.map(g => g.staff_role));
    const nextRole = (STAFF_ROLE_OPTIONS.find(o => !used.has(o.value)) || STAFF_ROLE_OPTIONS[0]).value;
    setRoleGroups(gs => [...gs, { key: newGroupKey(), staff_role: nextRole, facility_ids: [], is_primary: gs.length === 0, ...EMPTY_PAY }]);
  };

  const removeGroup = (key) =>
    setRoleGroups(gs => {
      const next = gs.filter(g => g.key !== key);
      if (next.length && !next.some(g => g.is_primary)) next[0] = { ...next[0], is_primary: true };
      return next;
    });

  // ── Validation ──────────────────────────────────────────────────────────
  const rolesValid = (() => {
    if (roleGroups.length === 0) return false;
    if (roleGroups.some(g => !g.staff_role || g.facility_ids.length === 0)) return false;
    if (roleGroups.filter(g => g.is_primary).length !== 1) return false;
    const roles = roleGroups.map(g => g.staff_role);
    if (new Set(roles).size !== roles.length) return false;
    const allFac = roleGroups.flatMap(g => g.facility_ids);
    if (new Set(allFac).size !== allFac.length) return false;
    return true;
  })();

  const mutation = useMutation({
    mutationFn: async (data) => {
      let payload = { ...data };

      // Handle tax ID encryption
      if (taxIdChanged && taxIdInput.trim()) {
        const res = await base44.functions.invoke("encryptSSN", { ssn: taxIdInput.replace(/\D/g, "") });
        if (res.data?.encrypted) {
          payload.tax_id_encrypted = res.data.encrypted;
          payload.tax_id_last4 = taxIdInput.replace(/\D/g, "").slice(-4);
        }
      }
      delete payload.taxIdInput;

      // Derive the denormalized convenience copies from the primary group.
      // StaffRoleAssignment rows are the source of truth; Staff.role and
      // assigned_facility_id are kept in sync from the primary assignment.
      const primaryGroup = roleGroups.find(g => g.is_primary) || roleGroups[0];
      const primaryFacilityId = primaryGroup?.facility_ids[0] || "";
      const allFacilityIds = [...new Set(roleGroups.flatMap(g => g.facility_ids))];
      payload.role = primaryGroup?.staff_role || payload.role;
      payload.assigned_facility_id = primaryFacilityId;
      payload.assigned_facility_ids = allFacilityIds;
      // Pay lives per-role on StaffRoleAssignment now; keep the staff-level copy
      // as a convenience mirror of the primary role (legacy readers/imports).
      payload.pay_rate = primaryGroup?.pay_rate === "" ? null : (primaryGroup?.pay_rate ?? null);
      payload.pay_rate_type = primaryGroup?.pay_rate_type || null;
      payload.pay_frequency = primaryGroup?.pay_frequency || null;
      payload.pay_cycle_start_date = primaryGroup?.pay_cycle_start_date || null;

      const saved = staff
        ? await base44.entities.Staff.update(staff.id, payload)
        : await base44.entities.Staff.create(payload);
      const staffId = saved?.id || staff?.id;

      // "Also add as Vendor" — provision a linked 1099 vendor. The shared
      // helper is idempotent, so an existing link is never duplicated.
      let vendorProvisioned = false;
      if (alsoVendor && !vendorAlreadyLinked) {
        const staffRecord = { ...payload, ...(saved || {}), id: staffId };
        try {
          const { created } = await provisionVendorFromStaff(staffRecord);
          vendorProvisioned = created;
        } catch (err) {
          toast({ title: "Vendor not created", description: err.message, variant: "destructive" });
        }
      }

      // Expand role groups -> one StaffRoleAssignment row per (group, facility).
      // Each role's pay is written to every facility row for that role.
      const ckey = (facility_id, staff_role) => `${facility_id}::${staff_role}`;
      const desired = [];
      for (const g of roleGroups) {
        for (const fid of g.facility_ids) {
          desired.push({
            staff_id: staffId,
            facility_id: fid,
            staff_role: g.staff_role,
            is_primary: g === primaryGroup && fid === primaryFacilityId,
            status: "active",
            pay_rate: g.pay_rate === "" ? null : (g.pay_rate ?? null),
            pay_rate_type: g.pay_rate_type || null,
            pay_frequency: g.pay_frequency || null,
            pay_cycle_start_date: g.pay_cycle_start_date || null,
            pay_one_time_date: g.pay_one_time_date || null,
          });
        }
      }
      const desiredKeys = new Set(desired.map(d => ckey(d.facility_id, d.staff_role)));
      const roleErrors = [];

      // Upsert on the unique (staff_id, facility_id, staff_role) constraint so
      // existing rows are updated in place and no duplicates can be created.
      if (desired.length) {
        try {
          await base44.entities.StaffRoleAssignment.upsert(desired, {
            onConflict: "staff_id,facility_id,staff_role",
          });
        } catch (err) {
          roleErrors.push(`upsert: ${err.message}`);
        }
      }
      // Remove rows whose (facility, role) pair is no longer selected.
      for (const r of loadedRows) {
        if (!desiredKeys.has(ckey(r.facility_id, r.staff_role))) {
          try {
            await base44.entities.StaffRoleAssignment.delete(r.id);
          } catch (err) {
            roleErrors.push(`delete ${r.facility_id}/${r.staff_role}: ${err.message}`);
          }
        }
      }

      // Partial-write safety: the staff record is already saved, but if any
      // role-row op failed we must surface it loudly rather than report success.
      if (roleErrors.length) {
        throw new Error(
          `Staff "${payload.first_name} ${payload.last_name}" was saved, but ${roleErrors.length} role assignment change(s) failed: ${roleErrors.join("; ")}. Re-open the staff member and retry.`,
        );
      }

      return { saved, vendorProvisioned };
    },
    onSuccess: ({ vendorProvisioned }) => {
      qc.invalidateQueries({ queryKey: ["staff"] });
      qc.invalidateQueries({ queryKey: ["staff-role-assignments"] });
      if (vendorProvisioned) {
        qc.invalidateQueries({ queryKey: ["vendors"] });
        qc.invalidateQueries({ queryKey: ["vendor-for-staff"] });
      }
      onOpenChange(false);
      toast({
        title: staff ? "Staff member updated" : "Staff member added",
        description: vendorProvisioned ? "Also added as a Vendor (1099 contractor)." : undefined,
      });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const formatTaxIdDisplay = (val) => {
    const digits = val.replace(/\D/g, "");
    if (form.tax_id_type === "ein") {
      // EIN: XX-XXXXXXX
      if (digits.length <= 2) return digits;
      return `${digits.slice(0, 2)}-${digits.slice(2, 9)}`;
    } else {
      // SSN/ITIN: XXX-XX-XXXX
      if (digits.length <= 3) return digits;
      if (digits.length <= 5) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
      return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5, 9)}`;
    }
  };

  const taxIdPlaceholder = form.tax_id_type === "ein" ? "XX-XXXXXXX" : "XXX-XX-XXXX";
  const taxIdLabel = { ssn: "Social Security Number (SSN)", itin: "Individual Taxpayer ID (ITIN)", ein: "Employer Identification Number (EIN)" };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{staff ? "Edit Staff Member" : "Add Staff Member"}</DialogTitle></DialogHeader>
        <div className="space-y-4 py-2">

          {/* Name */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>First Name *</Label>
              <Input value={form.first_name} onChange={e => f("first_name")(e.target.value)} placeholder="First name" />
            </div>
            <div>
              <Label>Last Name *</Label>
              <Input value={form.last_name} onChange={e => f("last_name")(e.target.value)} placeholder="Last name" />
            </div>
          </div>

          <SimilarNameWarning matches={similarStaff} entityLabel="Staff member" onView={viewExistingStaff} />

          {/* Status */}
          <div>
            <Label>Status *</Label>
            <Select value={form.status} onValueChange={f("status")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
                <SelectItem value="on_leave">On Leave</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Roles & Facilities — group by role, each role spans 1+ facilities */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-semibold">Roles & Facilities *</Label>
              <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={addGroup}>
                <Plus className="w-3.5 h-3.5" /> Add role
              </Button>
            </div>
            <p className="text-xs text-muted-foreground -mt-1">
              One row per role. Pick the facilities where this person holds that role. Mark exactly one as primary.
            </p>

            {roleGroups.map((g) => {
              const otherRoles = rolesUsedByOthers(g.key);
              const otherFacilities = facilitiesUsedByOthers(g.key);
              return (
                <div key={g.key} className="border rounded-lg p-3 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="flex-1">
                      <Select value={g.staff_role} onValueChange={(v) => setGroupRole(g.key, v)}>
                        <SelectTrigger><SelectValue placeholder="Select role" /></SelectTrigger>
                        <SelectContent>
                          {STAFF_ROLE_OPTIONS.map(o => (
                            <SelectItem key={o.value} value={o.value} disabled={otherRoles.has(o.value)}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <label className="flex items-center gap-1.5 text-xs whitespace-nowrap cursor-pointer">
                      <input
                        type="radio"
                        name="primary-role-group"
                        checked={!!g.is_primary}
                        onChange={() => setPrimaryGroup(g.key)}
                      />
                      Primary
                    </label>
                    {roleGroups.length > 1 && (
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={() => removeGroup(g.key)}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    )}
                  </div>

                  <div>
                    <Label className="text-xs mb-1 block text-muted-foreground">Facilities for this role</Label>
                    <div className="border rounded-md p-2 space-y-1.5 max-h-40 overflow-y-auto">
                      {facilities.map(fac => {
                        const usedElsewhere = otherFacilities.has(fac.id);
                        return (
                          <div key={fac.id} className="flex items-center gap-2">
                            <Checkbox
                              id={`${g.key}-fac-${fac.id}`}
                              checked={g.facility_ids.includes(fac.id)}
                              disabled={usedElsewhere}
                              onCheckedChange={() => toggleGroupFacility(g.key, fac.id)}
                            />
                            <label
                              htmlFor={`${g.key}-fac-${fac.id}`}
                              className={`text-sm flex-1 ${usedElsewhere ? "text-muted-foreground/50" : "cursor-pointer"}`}
                            >
                              {fac.name}
                              {usedElsewhere && <span className="ml-1.5 text-xs">(used by another role)</span>}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Pay Rate & Schedule — per role, payroll-restricted */}
                  {showPayroll && (
                    <div className="border-t pt-3 space-y-3">
                      <p className="text-xs font-semibold text-muted-foreground">Pay Rate &amp; Schedule</p>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs">Rate Amount</Label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              className="pl-6"
                              value={g.pay_rate ?? ""}
                              onChange={e => setGroupPay(g.key, "pay_rate", e.target.value ? parseFloat(e.target.value) : "")}
                              placeholder="0.00"
                            />
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs">Rate Type</Label>
                          <Select value={g.pay_rate_type || ""} onValueChange={v => setGroupPay(g.key, "pay_rate_type", v)}>
                            <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="daily">Daily</SelectItem>
                              <SelectItem value="monthly">Monthly</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div>
                        <Label className="text-xs">Pay Frequency</Label>
                        <Select
                          value={g.pay_frequency || ""}
                          onValueChange={v => { setGroupPay(g.key, "pay_frequency", v); setGroupPay(g.key, "pay_cycle_start_date", ""); setGroupPay(g.key, "pay_one_time_date", ""); }}
                        >
                          <SelectTrigger><SelectValue placeholder="Select frequency..." /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="biweekly">Bi-Weekly — every 2 weeks</SelectItem>
                            <SelectItem value="semimonthly">Semi-Monthly — 5th &amp; 20th of each month</SelectItem>
                            <SelectItem value="one_time">One-Time Payment — single disbursement</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {g.pay_frequency === "biweekly" && (
                        <div>
                          <Label className="text-xs">First Pay Cycle Start Date</Label>
                          <Input
                            type="date"
                            value={g.pay_cycle_start_date || ""}
                            onChange={e => setGroupPay(g.key, "pay_cycle_start_date", e.target.value)}
                          />
                          {g.pay_cycle_start_date && (
                            <p className="text-xs text-muted-foreground mt-1">
                              Pay cycles will run every 2 weeks from this date.
                            </p>
                          )}
                        </div>
                      )}
                      {g.pay_frequency === "semimonthly" && (
                        <p className="text-xs text-muted-foreground bg-blue-50 border border-blue-100 rounded p-2">
                          Payments will be issued on the <strong>5th</strong> and <strong>20th</strong> of each month.
                        </p>
                      )}
                      {g.pay_frequency === "one_time" && (
                        <div>
                          <Label className="text-xs">Payout Date</Label>
                          <Input
                            type="date"
                            value={g.pay_one_time_date || ""}
                            onChange={e => setGroupPay(g.key, "pay_one_time_date", e.target.value)}
                          />
                          {g.pay_one_time_date && (
                            <p className="text-xs text-muted-foreground mt-1">
                              A single payment will be issued on this date.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Contact */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Phone</Label>
              <Input value={form.phone} onChange={e => f("phone")(e.target.value)} placeholder="(555) 000-0000" />
            </div>
            <div>
              <Label>Email</Label>
              <Input type="email" value={form.email} onChange={e => f("email")(e.target.value)} placeholder="email@example.com" />
            </div>
          </div>

          {/* Address */}
          <div className="space-y-3">
            <p className="text-sm font-semibold">Address <span className="text-xs text-muted-foreground font-normal">(required for 1099)</span></p>
            <div>
              <Label>Street</Label>
              <Input value={form.address_street || ""} onChange={e => f("address_street")(e.target.value)} placeholder="123 Main St" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-1">
                <Label>City</Label>
                <Input value={form.address_city || ""} onChange={e => f("address_city")(e.target.value)} placeholder="City" />
              </div>
              <div>
                <Label>State</Label>
                <Input value={form.address_state || ""} onChange={e => f("address_state")(e.target.value.toUpperCase().slice(0, 2))} placeholder="CA" maxLength={2} />
              </div>
              <div>
                <Label>ZIP</Label>
                <Input value={form.address_zip || ""} onChange={e => f("address_zip")(e.target.value)} placeholder="90001" maxLength={10} />
              </div>
            </div>
          </div>

          {/* Tax ID Section — payroll-restricted */}
          {showPayroll && <div className="border rounded-lg p-4 space-y-3 bg-amber-50/50 border-amber-200">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-600" />
              <p className="text-sm font-semibold text-amber-900">Tax Identification — 1099 Reporting</p>
            </div>
            <p className="text-xs text-amber-700">This information is encrypted and stored securely. Required for 1099 filing.</p>

            <div>
              <Label>ID Type</Label>
              <Select value={form.tax_id_type || ""} onValueChange={v => { f("tax_id_type")(v); setTaxIdInput(""); setTaxIdChanged(false); }}>
                <SelectTrigger><SelectValue placeholder="Select type..." /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ssn">SSN — Social Security Number</SelectItem>
                  <SelectItem value="itin">ITIN — Individual Taxpayer ID</SelectItem>
                  <SelectItem value="ein">EIN — Employer Identification Number</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.tax_id_type && (
              <div>
                <Label>{taxIdLabel[form.tax_id_type]}</Label>
                {staff?.tax_id_last4 && !taxIdChanged && SSN_LIKE_TYPES.has(form.tax_id_type) ? (
                  <SSNField
                    encrypted={staff.tax_id_encrypted}
                    last4={staff.tax_id_last4}
                    staffId={staff.id}
                    label={form.tax_id_type === "itin" ? "ITIN" : "SSN"}
                    onSave={async ({ encrypted, last4 }) => {
                      await base44.entities.Staff.update(staff.id, {
                        tax_id_encrypted: encrypted, tax_id_last4: last4,
                      });
                      qc.invalidateQueries({ queryKey: ["staff"] });
                    }}
                  />
                ) : staff?.tax_id_last4 && !taxIdChanged ? (
                  <div className="flex items-center gap-2 mt-1">
                    <div className="flex-1 p-2 border rounded-md bg-muted text-sm font-mono">
                      ···-··-{staff.tax_id_last4}
                    </div>
                    <Button size="sm" variant="outline" onClick={() => { setTaxIdChanged(true); setTaxIdInput(""); }}>
                      Update
                    </Button>
                  </div>
                ) : (
                  <div className="relative mt-1">
                    <Input
                      type={showTaxId ? "text" : "password"}
                      value={taxIdInput}
                      onChange={e => {
                        const formatted = formatTaxIdDisplay(e.target.value);
                        setTaxIdInput(formatted);
                        setTaxIdChanged(true);
                      }}
                      placeholder={taxIdPlaceholder}
                      className="pr-10 font-mono"
                      maxLength={form.tax_id_type === "ein" ? 10 : 11}
                    />
                    <button
                      type="button"
                      onClick={() => setShowTaxId(p => !p)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      {showTaxId ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>}

          {/* Also add as Vendor — payroll-restricted (exec / OM / app mgr) */}
          {showPayroll && (
            <div className="border rounded-lg p-4 bg-muted/30">
              <div className="flex items-start gap-2">
                <Checkbox
                  id="also-vendor"
                  checked={vendorAlreadyLinked || alsoVendor}
                  disabled={vendorAlreadyLinked}
                  onCheckedChange={(v) => setAlsoVendor(!!v)}
                />
                <label htmlFor="also-vendor" className="text-sm cursor-pointer flex-1">
                  <span className="font-medium">Also add as Vendor</span>
                  <span className="block text-xs text-muted-foreground mt-0.5">
                    {vendorAlreadyLinked
                      ? "Already linked to a Vendor — appears in the Vendors list as a 1099 contractor."
                      : "Creates a linked Vendor record (1099 contractor) so this person appears in the Vendors list with W-9 requirements."}
                  </span>
                </label>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!form.first_name || !form.last_name || !rolesValid || mutation.isPending}
            onClick={() => mutation.mutate(form)}
          >
            {mutation.isPending ? "Saving…" : staff ? "Save Changes" : "Add Staff"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

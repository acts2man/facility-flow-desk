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
import { Eye, EyeOff, Lock, Plus, Trash2, Users } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canAccessPayroll } from "@/lib/permissions";
import { provisionVendorFromStaff } from "@/lib/provisionVendorFromStaff";
import { STAFF_ROLE_OPTIONS, normalizeStaffRole } from "@/lib/staffRoles";
import { akaList } from "@/lib/staffAka";
import { findSimilarNames } from "@/lib/nameSimilarity";
import SimilarNameWarning from "@/components/common/SimilarNameWarning";
import SSNField from "@/components/security/SSNField";
import PinPromptDialog from "@/components/security/PinPromptDialog";
import { PIN_RE, PIN_NOT_SET_MESSAGE, PIN_WRONG_LENGTH_MESSAGE } from "@/lib/pinPolicy";
import { TAX_ID_DIGITS, VENDOR_REQUIRED_MSG, taxIdErrorMessage } from "@/lib/taxIdErrors";
import { depositFormFrom, depositFormError, depositFieldsPatch } from "@/lib/staffDepositHolder";
import { planRoleAssignmentSave } from "@/lib/staffRoleRows";

const SSN_LIKE_TYPES = new Set(["ssn", "itin"]);

// Stable client-side group keys (UI only — never persisted).
let _groupSeq = 0;
const newGroupKey = () => `grp_${++_groupSeq}`;

// Pay now lives per-role on StaffRoleAssignment, not on Staff. These fields
// seed each role group; the staff-level copy is synced from the primary group.
const EMPTY_PAY = { pay_rate: "", pay_rate_type: "", pay_frequency: "", pay_cycle_start_date: "", pay_one_time_date: "" };

const EMPTY = {
  first_name: "", last_name: "", role: "caregiver",
  assigned_facility_id: "",
  // Real staff columns are contact_phone / contact_email (NOT phone / email).
  contact_phone: "", contact_email: "",
  // Address is NOT a staff column — it lives on the linked vendor row. Held in
  // form state only so the dialog can read it from / write it to that vendor.
  address_street: "", address_city: "", address_state: "", address_zip: "",
  status: "active",
  tax_id_type: "", tax_id_last4: "",
};

export default function StaffFormDialog({ open, onOpenChange, staff }) {
  const [form, setForm] = useState(EMPTY);
  // aka_names (TEXT[]) is edited as a comma-separated string, parsed on save.
  const [akaText, setAkaText] = useState("");
  const [taxIdInput, setTaxIdInput] = useState("");
  const [showTaxId, setShowTaxId] = useState(false);
  const [taxIdChanged, setTaxIdChanged] = useState(false);
  const [alsoVendor, setAlsoVendor] = useState(false);
  // PIN gate for the FIRST-TIME tax id input. The SSNField "Update" path runs its
  // own PIN prompt; this makes entering a brand-new number gated identically
  // instead of slipping through unauthenticated.
  const [taxPinOpen, setTaxPinOpen] = useState(false);
  const [taxPinError, setTaxPinError] = useState("");
  const [taxPinChecking, setTaxPinChecking] = useState(false);
  // Set when save_staff_tax_id() answered 'no_linked_vendor', so the dialog can
  // point at the "Also add as Vendor" checkbox that fixes it.
  const [needsVendorForTaxId, setNeedsVendorForTaxId] = useState(false);
  // HR job-title assignments, grouped by role. Each group = one role + many
  // facilities; on save each group expands to one StaffRoleAssignment row per
  // facility. `loadedRows` holds the rows fetched for this staff so we can diff.
  const [roleGroups, setRoleGroups] = useState([]);
  // The person's DEFAULT pay rate (staff.pay_rate / pay_rate_type): applies at
  // every home. Each role group's `home_rates` holds only the homes that pay a
  // DIFFERENT rate; a blank there means "uses the default".
  const [defaultPay, setDefaultPay] = useState({ pay_rate: "", pay_rate_type: "" });
  const [loadedRows, setLoadedRows] = useState([]);
  // Deposit into another person's account (payroll roles only). Seeded from
  // the staff row on open; only CHANGED fields are ever written.
  const [deposit, setDeposit] = useState(() => depositFormFrom(null));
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

  // Everyone on staff, for "whose account". Shares the Staff page's cache.
  const { data: holderOptions = [] } = useQuery({
    queryKey: ["staff"],
    queryFn: () => base44.entities.Staff.list(),
    enabled: open && showPayroll,
  });

  // Existing per-facility role rows for this staff (HR dimension).
  const { data: existingRoleRows = [] } = useQuery({
    // Keyed on pay visibility like StaffDetail: rows cached without the pay
    // columns must never seed a payroll viewer's form (a save would blank
    // every home override).
    queryKey: ["staff-role-assignments", staff?.id, { payRates: showPayroll }],
    queryFn: () => base44.entities.StaffRoleAssignment.filter({ staff_id: staff.id }),
    enabled: !!staff?.id && open,
  });
  // Value-stable signal so the seeding effect doesn't loop on the default [].
  const rowsKey = existingRoleRows.map(r => r.id).join(",");

  useEffect(() => {
    if (open) {
      // Seed from the real staff columns (contact_phone / contact_email, etc.).
      // Address is not a staff column; it is overlaid from the linked vendor by
      // the effect below once that query resolves.
      setForm(staff ? { ...EMPTY, ...staff } : EMPTY);
      setAkaText(akaList(staff).join(", "));
      setTaxIdInput("");
      setTaxIdChanged(false);
      setShowTaxId(false);
      setAlsoVendor(false);
      setDeposit(depositFormFrom(staff));
      setTaxPinOpen(false);
      setTaxPinError("");
      setNeedsVendorForTaxId(false);
    }
  }, [staff, open]);

  // Address lives on the linked vendor, not on staff. When editing, overlay the
  // vendor's address into the form once it loads so the fields populate and any
  // edits write back to the correct (vendor) row.
  useEffect(() => {
    if (open && staff && linkedVendor) {
      setForm(p => ({
        ...p,
        address_street: linkedVendor.address_street || "",
        address_city: linkedVendor.address_city || "",
        address_state: linkedVendor.address_state || "",
        address_zip: linkedVendor.address_zip || "",
      }));
    }
  }, [open, staff, linkedVendor]);

  // Seed the role groups from existing rows, or — for staff with no rows yet
  // (pre-backfill) — from the legacy Staff.role + assigned_facility_id so the
  // form shows their real role instead of blank.
  useEffect(() => {
    if (!open) return;
    setDefaultPay({ pay_rate: staff?.pay_rate ?? "", pay_rate_type: staff?.pay_rate_type ?? "" });
    if (!staff) {
      setRoleGroups([{ key: newGroupKey(), staff_role: "caregiver", facility_ids: [], is_primary: true, ...EMPTY_PAY, home_rates: {} }]);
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
          // Homes whose row carries its OWN rate. Rows with no rate use the default.
          home_rates: Object.fromEntries(
            rows
              .filter(x => x.pay_rate != null && x.pay_rate !== "")
              .map(x => [x.facility_id, { pay_rate: x.pay_rate, pay_rate_type: x.pay_rate_type ?? "" }]),
          ),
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
        // Pre-backfill: the legacy staff-level pay IS the default now, so no
        // home needs its own rate.
        home_rates: {},
      }]);
      setLoadedRows([]);
    }
  }, [open, staff, rowsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const f = (k) => (v) => setForm(p => ({ ...p, [k]: v }));

  // ── Role-group editing ──────────────────────────────────────────────────
  // Roles must stay unique across groups (one row per role), but a facility MAY
  // be shared across roles — the DB key is (staff_id, facility_id, staff_role).
  const rolesUsedByOthers = (key) => new Set(roleGroups.filter(g => g.key !== key).map(g => g.staff_role));

  const setGroupRole = (key, role) =>
    setRoleGroups(gs => gs.map(g => (g.key === key ? { ...g, staff_role: role } : g)));

  const setGroupPay = (key, field, value) =>
    setRoleGroups(gs => gs.map(g => (g.key === key ? { ...g, [field]: value } : g)));

  const setHomeRate = (key, facilityId, field, value) =>
    setRoleGroups(gs => gs.map(g => {
      if (g.key !== key) return g;
      const cur = (g.home_rates || {})[facilityId] || { pay_rate: "", pay_rate_type: "" };
      return { ...g, home_rates: { ...(g.home_rates || {}), [facilityId]: { ...cur, [field]: value } } };
    }));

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
    setRoleGroups(gs => [...gs, { key: newGroupKey(), staff_role: nextRole, facility_ids: [], is_primary: gs.length === 0, ...EMPTY_PAY, home_rates: {} }]);
  };

  const removeGroup = (key) =>
    setRoleGroups(gs => {
      const next = gs.filter(g => g.key !== key);
      if (next.length && !next.some(g => g.is_primary)) next[0] = { ...next[0], is_primary: true };
      return next;
    });

  // ── Validation ──────────────────────────────────────────────────────────
  // Only genuinely-required data blocks the save, and it is surfaced INLINE
  // (never a silently-greyed button). Roles/facilities/pay are all optional:
  //  - a role with zero facilities is allowed — it simply persists no
  //    assignment row (a non-blocking inline note flags it);
  //  - the SAME facility may back MORE THAN ONE role. The DB uniqueness key is
  //    (staff_id, facility_id, staff_role), so e.g. caregiver + licensee at one
  //    home is valid (and real: Adi Lina Tuiloma). The old form forbade this and
  //    made such records permanently unsaveable.
  const firstNameError = form.first_name?.trim() ? "" : "First name is required.";
  const lastNameError = form.last_name?.trim() ? "" : "Last name is required.";
  const depositError = showPayroll ? depositFormError(deposit, staff?.id || null) : null;

  const mutation = useMutation({
    // `data` is the form; `taxPin` is present ONLY when a brand-new tax id was
    // typed into the first-time input and the PIN prompt was answered.
    mutationFn: async ({ data, taxPin }) => {
      // A newly typed tax id, validated BEFORE anything is written so a bad
      // entry can never leave a half-saved record behind.
      const newTaxIdDigits =
        taxIdChanged && taxIdInput.trim() ? taxIdInput.replace(/\D/g, "") : "";
      if (newTaxIdDigits) {
        if (!data.tax_id_type) throw new Error("Select an ID type before saving a tax ID.");
        if (newTaxIdDigits.length !== TAX_ID_DIGITS) {
          throw new Error(`Tax ID must be exactly ${TAX_ID_DIGITS} digits.`);
        }
        if (!taxPin) throw new Error("A PIN is required to save a tax ID.");
      }

      // DO NOT REHIRE hard block: a flagged staff member cannot be reactivated
      // through this form. Setting status to anything other than inactive/
      // terminated is refused here with a clear message, and the DB trigger
      // (block_reactivate_do_not_rehire) refuses it too if this is bypassed.
      // Clearing the flag is done from the profile's "Clear DO NOT REHIRE"
      // control (canSetDoNotRehire tier), never by editing status here.
      if (staff?.do_not_rehire) {
        const nextStatus = data.status || "active";
        if (nextStatus !== "inactive" && nextStatus !== "terminated") {
          throw new Error(
            `${staff.first_name} ${staff.last_name} is flagged DO NOT REHIRE and cannot be reactivated. ` +
            `An Executive Director or Office Manager must clear the DO NOT REHIRE flag first (from the staff profile).`,
          );
        }
      }
      // Choose the primary role group: prefer a primary group that actually has
      // a facility, else the first group with a facility, else any primary/first.
      const primaryGroup =
        roleGroups.find(g => g.is_primary && g.facility_ids.length > 0) ||
        roleGroups.find(g => g.facility_ids.length > 0) ||
        roleGroups.find(g => g.is_primary) ||
        roleGroups[0] ||
        null;
      const primaryFacilityId = primaryGroup?.facility_ids?.[0] || null;

      // ── Staff payload: EXPLICIT allowlist of real `staff` columns only ──────
      // A single unknown column makes Postgres reject the ENTIRE update, so we
      // never spread the form (which carries phantom keys like address_* /
      // assigned_facility_ids / tax_id_encrypted). We also OMIT every field the
      // dialog does not manage — payout_llc_override, notes, payment_method,
      // pay_frequency / pay_cycle_*, needs_facility_assignment — so a save can
      // never blank live production data. `aka_names` IS managed here (parsed
      // from akaText, below). The DEFAULT pay_rate / pay_rate_type are added
      // below for payroll viewers only, and only when changed; a home that pays
      // differently carries its own rate on staff_role_assignment (below).
      //
      // aka_names: comma-separated aliases -> deduped TEXT[]. Seeded from the
      // existing value on open, so a normal save preserves them; an empty array
      // only when the editor deliberately clears the field.
      const akaNames = [...new Set(
        akaText.split(",").map(a => a.trim()).filter(Boolean),
      )];
      const staffPayload = {
        first_name: (data.first_name || "").trim(),
        last_name: (data.last_name || "").trim(),
        status: data.status || "active",
        aka_names: akaNames,
        contact_phone: (data.contact_phone || "").trim() || null,
        contact_email: (data.contact_email || "").trim() || null,
        // Denormalized mirrors of the primary assignment (kept in sync per the
        // architecture rules); resolve to the current values on a contact edit.
        role: primaryGroup?.staff_role || data.role || null,
        assigned_facility_id: primaryFacilityId, // uuid or null — never ""
      };
      // tax_id_type is a real staff column, so a type-only change (no new
      // number) still persists. tax_id_last4 is NOT set here — save_staff_tax_id()
      // owns it and writes it alongside the ciphertext.
      if (data.tax_id_type) staffPayload.tax_id_type = data.tax_id_type;

      // Deposit into another person's account — payroll roles only, and only
      // the fields that changed, so a save that did not touch them names none
      // of these columns (and cannot blank them).
      if (showPayroll) {
        const depErr = depositFormError(deposit, staff?.id || null);
        if (depErr) throw new Error(depErr);
        Object.assign(staffPayload, depositFieldsPatch(staff, deposit));
        // The DEFAULT pay rate (applies at every home). Payroll viewers only —
        // everyone else never received staff.pay_rate (stripped at fetch), so
        // naming it for them would blank it. Only sent when it changed.
        const nextRate = defaultPay.pay_rate === "" || defaultPay.pay_rate == null ? null : Number(defaultPay.pay_rate);
        const nextType = nextRate == null ? (defaultPay.pay_rate_type || null) : (defaultPay.pay_rate_type || "daily");
        if (nextRate !== (staff?.pay_rate ?? null)) staffPayload.pay_rate = nextRate;
        if (nextType !== (staff?.pay_rate_type ?? null)) staffPayload.pay_rate_type = nextType;
      }

      // The tax id is NOT written here. staff has no tax_id_encrypted column, and
      // the ciphertext + both last4 mirrors have to land together — that is what
      // save_staff_tax_id() does, PIN-gated and audited, further down. (The old
      // code called an "encryptSSN" function that has no route and always
      // throws; nothing here may depend on it.)

      const saved = staff
        ? await base44.entities.Staff.update(staff.id, staffPayload)
        : await base44.entities.Staff.create(staffPayload);
      const staffId = saved?.id || staff?.id;

      // ── Address lives on the linked vendor, not on staff ───────────────────
      const addr = {
        address_street: (data.address_street || "").trim() || null,
        address_city: (data.address_city || "").trim() || null,
        address_state: (data.address_state || "").trim() || null,
        address_zip: (data.address_zip || "").trim() || null,
      };
      const hasAddress = Object.values(addr).some(Boolean);

      let vendorProvisioned = false;
      if (linkedVendor) {
        // Address only — the encrypted tax id is written by the RPC below, which
        // owns that column and is the only thing allowed to set it.
        await base44.entities.Vendor.update(linkedVendor.id, { ...addr });
      } else if (alsoVendor) {
        // Create a linked 1099 vendor, carrying the address onto the new record.
        // The helper is idempotent (never duplicates an existing link). It must
        // run BEFORE the tax-id RPC, which needs a vendor row to write into.
        const staffRecord = {
          ...(saved || {}),
          id: staffId,
          first_name: staffPayload.first_name,
          last_name: staffPayload.last_name,
          tax_id_type: data.tax_id_type || saved?.tax_id_type,
          tax_id_last4: staffPayload.tax_id_last4 || saved?.tax_id_last4,
          ...addr,
        };
        const { created } = await provisionVendorFromStaff(staffRecord);
        vendorProvisioned = created;
      } else if (hasAddress) {
        // Nowhere to store the address (no vendor, box unchecked). Surface it
        // instead of silently dropping — do NOT fail the whole save for it.
        toast({
          title: "Address not saved",
          description: 'Address is stored on the linked Vendor record. Check "Also add as Vendor" to save it.',
          variant: "destructive",
        });
      }

      // ── Tax ID: PIN-gated, written server-side by save_staff_tax_id() ──────
      // Runs AFTER the staff row and any vendor exist, because the RPC writes
      // vendor.tax_id_encrypted / last4 / type AND staff.tax_id_last4 / type in
      // one transaction and needs both rows. Failure is surfaced loudly: the
      // staff record is already saved, so reporting a plain success here would
      // be the exact lie this dialog used to tell.
      let taxIdLast4 = null;
      if (newTaxIdDigits) {
        const res = await base44.functions.invoke("saveStaffTaxId", {
          pin: taxPin,
          staff_id: staffId,
          tax_id: newTaxIdDigits,
          tax_id_type: data.tax_id_type,
        });
        const payload = res?.data || {};
        if (payload.error) {
          setNeedsVendorForTaxId(payload.error === "no_linked_vendor");
          throw new Error(
            `Staff "${staffPayload.first_name} ${staffPayload.last_name}" was saved, ` +
            `but the tax ID was NOT: ${taxIdErrorMessage(payload)}`,
          );
        }
        setNeedsVendorForTaxId(false);
        taxIdLast4 = payload.last4;
      }

      // ── Expand role groups -> one StaffRoleAssignment per (group, facility) ─
      // Each role's pay is written to every facility row for that role — but
      // ONLY for a payroll viewer. Everyone else never received the pay columns
      // (stripped at fetch), so their rows name no pay column and the existing
      // pay is left as it is. See lib/staffRoleRows.js.
      const { upserts: desired, deletes } = planRoleAssignmentSave({
        roleGroups, staffId, primaryGroup, primaryFacilityId, loadedRows, includePay: showPayroll,
        defaultPay,
      });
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
      for (const r of deletes) {
        try {
          await base44.entities.StaffRoleAssignment.delete(r.id);
        } catch (err) {
          roleErrors.push(`delete ${r.facility_id}/${r.staff_role}: ${err.message}`);
        }
      }

      // Partial-write safety: the staff record is already saved, but if any
      // role-row op failed we must surface it loudly rather than report success.
      if (roleErrors.length) {
        throw new Error(
          `Staff "${staffPayload.first_name} ${staffPayload.last_name}" was saved, but ${roleErrors.length} role assignment change(s) failed: ${roleErrors.join("; ")}. Re-open the staff member and retry.`,
        );
      }

      return { saved, vendorProvisioned, taxIdLast4 };
    },
    onSuccess: ({ vendorProvisioned, taxIdLast4 }) => {
      qc.invalidateQueries({ queryKey: ["staff"] });
      qc.invalidateQueries({ queryKey: ["staff-role-assignments"] });
      qc.invalidateQueries({ queryKey: ["vendor-for-staff"] });
      qc.invalidateQueries({ queryKey: ["staff-deposit-holders"] });
      qc.invalidateQueries({ queryKey: ["staff-deposit-holder"] });
      if (vendorProvisioned) qc.invalidateQueries({ queryKey: ["vendors"] });
      onOpenChange(false);
      toast({
        title: staff ? "Staff member updated" : "Staff member added",
        description: vendorProvisioned ? "Also added as a Vendor (1099 contractor)." : undefined,
      });
      // Confirm the tax id separately, and only when the RPC actually wrote one.
      if (taxIdLast4) toast({ title: `Tax ID saved (···-··-${taxIdLast4})` });
    },
    // Never fail silently: log the full error object and surface the real message.
    onError: (err) => {
      console.error("[StaffFormDialog] save failed:", err);
      const msg =
        err?.message || err?.error?.message || err?.details ||
        (typeof err === "string" ? err : "Unexpected error while saving.");
      toast({ title: "Save failed", description: msg, variant: "destructive" });
    },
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

  // A brand-new number typed into the first-time input (as opposed to the
  // SSNField "Update" path, which runs its own PIN prompt and RPC call).
  const taxIdDigits = taxIdInput.replace(/\D/g, "");
  const enteringNewTaxId = taxIdChanged && taxIdDigits.length > 0;

  // Mirrors SSNField.openPinDialog: check the PIN's state before prompting, so
  // "no PIN set" / "locked out" is said up front instead of after a staff write.
  const openTaxIdPin = async () => {
    setTaxPinError("");
    setTaxPinChecking(true);
    try {
      const res = await base44.functions.invoke("getSSNPinStatus", {});
      const status = res?.data;
      if (!status?.can_access) {
        toast({ title: "Not authorized", description: "You are not authorized to save tax IDs.", variant: "destructive" });
        return;
      }
      if (!status.has_pin) {
        toast({
          title: "PIN required",
          description: PIN_NOT_SET_MESSAGE,
          variant: "destructive",
        });
        return;
      }
      if (status.locked) {
        const until = new Date(status.locked_until).toLocaleTimeString();
        toast({ title: "PIN locked", description: `Try again at ${until}.`, variant: "destructive" });
        return;
      }
      setTaxPinOpen(true);
    } catch (err) {
      toast({ title: "Could not check PIN status", description: err?.message || "Try again.", variant: "destructive" });
    } finally {
      setTaxPinChecking(false);
    }
  };

  // Entering a tax id is PIN-gated exactly like editing one: no PIN, no save.
  const handleSubmit = () => {
    if (!enteringNewTaxId) {
      mutation.mutate({ data: form });
      return;
    }
    if (!form.tax_id_type) {
      toast({ title: "Select an ID type first", variant: "destructive" });
      return;
    }
    if (taxIdDigits.length !== TAX_ID_DIGITS) {
      toast({ title: `Tax ID must be exactly ${TAX_ID_DIGITS} digits`, variant: "destructive" });
      return;
    }
    openTaxIdPin();
  };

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
              {firstNameError && <p className="text-xs text-destructive mt-1">{firstNameError}</p>}
            </div>
            <div>
              <Label>Last Name *</Label>
              <Input value={form.last_name} onChange={e => f("last_name")(e.target.value)} placeholder="Last name" />
              {lastNameError && <p className="text-xs text-destructive mt-1">{lastNameError}</p>}
            </div>
          </div>

          <SimilarNameWarning matches={similarStaff} entityLabel="Staff member" onView={viewExistingStaff} />

          {/* Status */}
          <div>
            <Label>Status *</Label>
            <Select value={form.status} onValueChange={f("status")} disabled={!!staff?.do_not_rehire}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
                <SelectItem value="on_leave">On Leave</SelectItem>
              </SelectContent>
            </Select>
            {staff?.do_not_rehire && (
              <p className="text-xs text-red-600 mt-1">
                Locked — this person is flagged DO NOT REHIRE and cannot be reactivated.
                Clear the flag from the staff profile first.
              </p>
            )}
          </div>

          {/* Default pay rate — one rate for this person at every home
              (staff.pay_rate / pay_rate_type), payroll-restricted. A home only
              needs its own rate when it pays differently (below, per role). */}
          {showPayroll && (
            <div className="border rounded-lg p-3 space-y-2">
              <Label className="text-sm font-semibold">Default pay rate</Label>
              <p className="text-xs text-muted-foreground -mt-1">Applies at all homes unless a home below has a different rate.</p>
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
                      aria-label="Default pay rate amount"
                      value={defaultPay.pay_rate ?? ""}
                      onChange={e => setDefaultPay(d => ({ ...d, pay_rate: e.target.value ? parseFloat(e.target.value) : "" }))}
                      placeholder="0.00"
                    />
                  </div>
                </div>
                <div>
                  <Label className="text-xs">Rate Type</Label>
                  <Select value={defaultPay.pay_rate_type || ""} onValueChange={v => setDefaultPay(d => ({ ...d, pay_rate_type: v }))}>
                    <SelectTrigger aria-label="Default pay rate type"><SelectValue placeholder="Select..." /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">Daily</SelectItem>
                      <SelectItem value="monthly">Monthly</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {(defaultPay.pay_rate === "" || defaultPay.pay_rate == null) && (
                <p className="text-xs text-amber-700">No default rate: this person is paid only at homes that have their own rate below.</p>
              )}
            </div>
          )}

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
                      {facilities.map(fac => (
                        <div key={fac.id} className="flex items-center gap-2">
                          <Checkbox
                            id={`${g.key}-fac-${fac.id}`}
                            checked={g.facility_ids.includes(fac.id)}
                            onCheckedChange={() => toggleGroupFacility(g.key, fac.id)}
                          />
                          <label
                            htmlFor={`${g.key}-fac-${fac.id}`}
                            className="text-sm flex-1 cursor-pointer"
                          >
                            {fac.name}
                          </label>
                        </div>
                      ))}
                    </div>
                    {g.facility_ids.length === 0 && (
                      <p className="text-xs text-amber-600 mt-1">
                        No facilities selected — this role won't be saved.
                      </p>
                    )}
                  </div>

                  {/* Pay Rate & Schedule — per role, payroll-restricted */}
                  {showPayroll && (
                    <div className="border-t pt-3 space-y-3">
                      <p className="text-xs font-semibold text-muted-foreground">Different rate at a specific home (optional)</p>
                      {g.facility_ids.length === 0 ? (
                        <p className="text-xs text-muted-foreground">Pick a facility above to set a different rate there.</p>
                      ) : (
                        <div className="space-y-1.5">
                          <p className="text-xs text-muted-foreground">
                            Leave blank to use the default pay rate. Only fill this in when this home pays a different rate.
                          </p>
                          {g.facility_ids.map(fid => {
                            const fac = facilities.find(x => x.id === fid);
                            const o = g.home_rates?.[fid] || {};
                            const hasOverride = o.pay_rate !== "" && o.pay_rate != null;
                            return (
                              <div key={fid} className="grid grid-cols-[1fr_7rem_7rem] items-center gap-2">
                                <span className="text-sm truncate" title={fac?.name || fid}>{fac?.name || fid}</span>
                                <div className="relative">
                                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                                  <Input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    className="pl-5 h-8"
                                    aria-label={`Different rate at ${fac?.name || "this home"}`}
                                    value={o.pay_rate ?? ""}
                                    onChange={e => setHomeRate(g.key, fid, "pay_rate", e.target.value ? parseFloat(e.target.value) : "")}
                                    placeholder="Default"
                                  />
                                </div>
                                <Select
                                  value={o.pay_rate_type || ""}
                                  onValueChange={v => setHomeRate(g.key, fid, "pay_rate_type", v)}
                                  disabled={!hasOverride}
                                >
                                  <SelectTrigger className="h-8"><SelectValue placeholder={hasOverride ? "Type..." : "—"} /></SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="daily">Daily</SelectItem>
                                    <SelectItem value="monthly">Monthly</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            );
                          })}
                        </div>
                      )}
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
                            <SelectItem value="monthly">Monthly — once a month</SelectItem>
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
                      {g.pay_frequency === "monthly" && (
                        <p className="text-xs text-muted-foreground bg-blue-50 border border-blue-100 rounded p-2">
                          The full monthly amount is paid <strong>once a month</strong>.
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

          {/* Contact — maps to the real staff columns contact_phone / contact_email */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Phone</Label>
              <Input value={form.contact_phone || ""} onChange={e => f("contact_phone")(e.target.value)} placeholder="(555) 000-0000" />
            </div>
            <div>
              <Label>Email</Label>
              <Input type="email" value={form.contact_email || ""} onChange={e => f("contact_email")(e.target.value)} placeholder="email@example.com" />
            </div>
          </div>

          {/* Also-known-as — aliases used to tell same-surname staff apart and
              to match them in search/pickers. Comma-separated. */}
          <div>
            <Label>Also known as (aliases)</Label>
            <Input
              value={akaText}
              onChange={e => setAkaText(e.target.value)}
              placeholder="e.g. Donovan Sr, Sr, Dillion"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Comma-separated. Used to distinguish staff who share a last name and to match search.
            </p>
          </div>

          {/* Address — stored on the linked VENDOR row (staff has no address
              columns). Payroll-restricted, matching vendor access control. */}
          {showPayroll && (
            <div className="space-y-3">
              <p className="text-sm font-semibold">
                Address <span className="text-xs text-muted-foreground font-normal">(saved on the linked Vendor — required for 1099)</span>
              </p>
              {!linkedVendor && !alsoVendor && (
                <p className="text-xs text-amber-600">
                  No linked Vendor yet — check "Also add as Vendor" below to save an address.
                </p>
              )}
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
          )}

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

            {/* The number can never be typed before an ID type is chosen: the RPC
                rejects a missing type, and a disabled input says so first. */}
            <div>
              <Label>{form.tax_id_type ? taxIdLabel[form.tax_id_type] : "Tax ID Number"}</Label>
              {!form.tax_id_type ? (
                <Input disabled className="font-mono mt-1" placeholder="Select an ID type first" />
              ) : staff?.tax_id_last4 && !taxIdChanged && SSN_LIKE_TYPES.has(form.tax_id_type) ? (
                <SSNField
                  encrypted={linkedVendor?.tax_id_encrypted || staff.tax_id_encrypted}
                  last4={staff.tax_id_last4}
                  staffId={staff.id}
                  label={form.tax_id_type === "itin" ? "ITIN" : "SSN"}
                  onSave={async ({ ssn, pin }) => {
                    // save_staff_tax_id() is the ONLY thing that persists a tax
                    // id: it re-verifies the PIN, encrypts, and writes the
                    // vendor ciphertext + both last4 mirrors in one
                    // transaction. Throwing here is what stops SSNField from
                    // toasting "SSN updated" over a write that did not happen.
                    const res = await base44.functions.invoke("saveStaffTaxId", {
                      pin,
                      staff_id: staff.id,
                      tax_id: ssn,
                      tax_id_type: form.tax_id_type,
                    });
                    const payload = res?.data || {};
                    if (payload.error) {
                      setNeedsVendorForTaxId(payload.error === "no_linked_vendor");
                      throw new Error(taxIdErrorMessage(payload));
                    }
                    setNeedsVendorForTaxId(false);
                    qc.invalidateQueries({ queryKey: ["staff"] });
                    qc.invalidateQueries({ queryKey: ["vendor-for-staff"] });
                    toast({ title: `Tax ID saved (···-··-${payload.last4})` });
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

            {/* save_staff_tax_id() stores the ciphertext on the linked VENDOR
                row, so without one there is nowhere to put it. Point at the
                checkbox that creates it rather than leaving a bare error. */}
            {needsVendorForTaxId && (
              <p className="text-xs text-destructive">
                {VENDOR_REQUIRED_MSG} Check &quot;Also add as Vendor&quot; below, then save again.
              </p>
            )}
          </div>}

          {/* Deposit into another person's account — payroll-restricted, like
              the tax id. Changes WHERE the money is deposited, never whose
              1099 income it is. Last 4 only; never a full account number. */}
          {showPayroll && (
            <div className="border rounded-lg p-4 space-y-3 bg-sky-50/50 border-sky-200 dark:bg-sky-950/20 dark:border-sky-900" data-deposit-holder-fields>
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-sky-700" />
                <p className="text-sm font-semibold text-sky-900 dark:text-sky-200">Deposit into another person&apos;s account</p>
              </div>
              <p className="text-xs text-sky-800 dark:text-sky-300">
                Only when this worker&apos;s pay goes into someone else&apos;s bank account (e.g. a spouse). Payout
                screens will say whose account to pay. 1099 income stays this worker&apos;s.
              </p>
              <div>
                <Label>Account holder</Label>
                <Select
                  value={deposit.holderId || "__none__"}
                  onValueChange={v => setDeposit(d => ({ ...d, holderId: v === "__none__" ? "" : v }))}
                >
                  <SelectTrigger><SelectValue placeholder="Paid into their own account" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None — paid into their own account</SelectItem>
                    {holderOptions
                      .filter(s => s.id !== staff?.id)
                      .slice()
                      .sort((a, b) => `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`))
                      .map(s => (
                        <SelectItem key={s.id} value={s.id}>
                          {`${s.first_name || ""} ${s.last_name || ""}`.trim() || "(unnamed)"}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-1">
                  <Label>Account last 4 digits</Label>
                  <Input
                    value={deposit.last4}
                    onChange={e => setDeposit(d => ({ ...d, last4: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="0000"
                    className="font-mono"
                    autoComplete="off"
                  />
                </div>
                <div className="col-span-2">
                  <Label>Note</Label>
                  <Input
                    value={deposit.note}
                    onChange={e => setDeposit(d => ({ ...d, note: e.target.value }))}
                    placeholder="e.g. owner-approved"
                  />
                </div>
              </div>
              <p className="text-xs text-amber-700 dark:text-amber-300">
                The last 4 digits must match the payee set up at the bank for this deposit. Enter the last 4 only —
                never the full account number.
              </p>
              {depositError && <p className="text-xs text-destructive">{depositError}</p>}
            </div>
          )}

          {/* Also add as Vendor — payroll-restricted (exec / OM / app mgr) */}
          {showPayroll && (
            <div className={`border rounded-lg p-4 bg-muted/30 ${needsVendorForTaxId ? "border-destructive ring-1 ring-destructive" : ""}`}>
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
            disabled={!!firstNameError || !!lastNameError || !!depositError || mutation.isPending || taxPinChecking}
            onClick={handleSubmit}
          >
            {mutation.isPending ? "Saving…" : staff ? "Save Changes" : "Add Staff"}
          </Button>
        </DialogFooter>

        {/* First-time tax-id entry is gated by the same PIN as an edit.
            The PIN is never held in this component's state — PinPromptDialog
            owns it and hands it straight to the mutation, which passes it to
            the RPC. */}
        <PinPromptDialog
          open={taxPinOpen}
          onOpenChange={() => { setTaxPinOpen(false); setTaxPinError(""); }}
          description="Enter your PIN to save this tax ID."
          error={taxPinError}
          submitting={mutation.isPending}
          submitLabel="Save"
          busyLabel="Saving..."
          onSubmit={(pin) => {
            if (!PIN_RE.test(pin)) {
              setTaxPinError(PIN_WRONG_LENGTH_MESSAGE);
              return;
            }
            setTaxPinOpen(false);
            mutation.mutate({ data: form, taxPin: pin });
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

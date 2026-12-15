import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { llcShortName } from "@/lib/llcLabel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { canAccess, canAccessPayroll } from "@/lib/permissions";
import { displayActor } from "@/lib/billingAudit";
import { findSimilarNames } from "@/lib/nameSimilarity";
import SimilarNameWarning from "@/components/common/SimilarNameWarning";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Search, Pencil, RefreshCw, AlertCircle, ShieldAlert } from "lucide-react";
import SSNField from "@/components/security/SSNField";
import PinPromptDialog from "@/components/security/PinPromptDialog";
import { PIN_LENGTH, PIN_RE, PIN_NOT_SET_MESSAGE, PIN_WRONG_LENGTH_MESSAGE } from "@/lib/pinPolicy";
import W9StatusCard from "@/components/vendor/W9StatusCard";
import { fetchVendor1099Ytd, yearOf } from "@/lib/vendor1099";
import { todayLA } from "@/lib/dateLA";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
import { normalizeForMatch } from "@/lib/payeeMatch";
import { TAX_ID_DIGITS, taxIdErrorMessage } from "@/lib/taxIdErrors";

const PAYEE_TYPES = [
  { value: "1099_contractor", label: "1099 Contractor" },
  { value: "vendor_corporate", label: "Vendor (Corporate)" },
  { value: "employee_w2", label: "Employee (W-2)" },
  { value: "landlord", label: "Landlord" },
  { value: "attorney", label: "Attorney" },
  { value: "government", label: "Government" },
  { value: "other", label: "Other" },
];

const PAYEE_TYPE_LABEL = Object.fromEntries(PAYEE_TYPES.map(p => [p.value, p.label]));

// vendor.form_1099_type — which 1099 a payee's payments report on. Staff
// payments in contractor_payment are always NEC whatever this says; the type
// decides where contractor CHECKS to this payee land (rent → 1099-MISC box 1).
// "" in form state means "not set" and is saved as NULL — never defaulted on
// an existing row, so saving an unrelated edit cannot silently type a payee.
const FORM_1099_TYPES = [
  { value: "nec", label: "1099-NEC — contractor / placement pay" },
  { value: "misc_rent", label: "1099-MISC — rent to landlord" },
  { value: "none", label: "None — not reportable" },
];
const FORM_1099_TYPE_LABEL = { nec: "NEC", misc_rent: "MISC (rent)", none: "No 1099" };
// Payee types that are 1099-reportable by nature; a NEW vendor of one of these
// types starts with the "1099 required" box checked. Edits never touch it.
const DEFAULT_1099_PAYEE_TYPES = new Set(["1099_contractor", "landlord", "attorney"]);

function emptyForm() {
  return {
    payee_type: "1099_contractor",
    is_1099: true,
    form_1099_type: "",
    display_name: "",
    legal_name: "",
    dba_name: "",
    tax_id_type: "",
    tax_id_encrypted: "",
    tax_id_last4: "",
    w9_url: "",
    w9_received_at: "",
    w9_expires_at: "",
    w9_on_file: false,
    ach_account_last4: [],
    payment_aliases: [],
    address_street: "",
    address_city: "",
    address_state: "",
    address_zip: "",
    llc_id: "",
    is_active: true,
    notes: "",
    staff_id: "",
  };
}

// Diff helper — emits one VendorAuditLog row per logical bucket per CLAUDE-spec.
function diffForAudit(before, after) {
  const changes = [];
  const buckets = [
    { type: "payee_type", fields: ["payee_type"] },
    { type: "display_name", fields: ["display_name"] },
    { type: "tax_id", fields: ["tax_id_encrypted", "tax_id_last4", "tax_id_type"] },
    { type: "address", fields: ["address_street", "address_city", "address_state", "address_zip"] },
    { type: "is_active", fields: ["is_active"] },
    { type: "w9", fields: ["w9_url", "w9_received_at", "w9_expires_at"] },
    { type: "other", fields: ["legal_name", "dba_name", "llc_id", "notes", "staff_id", "ach_account_last4", "payment_aliases", "is_1099", "form_1099_type", "w9_on_file"] },
  ];
  for (const b of buckets) {
    const changedFields = b.fields.filter(f => (before?.[f] ?? "") !== (after?.[f] ?? ""));
    if (changedFields.length === 0) continue;
    if (b.fields.length === 1) {
      changes.push({
        change_type: b.type,
        old_value: String(before?.[b.fields[0]] ?? ""),
        new_value: String(after?.[b.fields[0]] ?? ""),
      });
    } else {
      const oldSnap = Object.fromEntries(b.fields.map(f => [f, before?.[f] ?? ""]));
      const newSnap = Object.fromEntries(b.fields.map(f => [f, after?.[f] ?? ""]));
      changes.push({
        change_type: b.type,
        old_value: JSON.stringify(oldSnap),
        new_value: JSON.stringify(newSnap),
      });
    }
  }
  return changes;
}

export default function Vendors() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();

  const allowed = canAccess(functionalRole, user?.role, "/vendors");

  // Seed the search box from ?q= so the "View existing" deep link (opened in a
  // new tab from the duplicate-name warning) lands filtered to that vendor.
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get("q") || "");
  const [payeeTypeFilter, setPayeeTypeFilter] = useState("all");
  const [showInactive, setShowInactive] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingVendor, setEditingVendor] = useState(null);

  const { data: vendors = [], isLoading, refetch } = useQuery({
    queryKey: ["vendors-all"],
    queryFn: () => listAll("Vendor", "-created_date"),
    enabled: allowed,
  });

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list("", 500),
    enabled: allowed,
  });

  // Phase 5: each vendor's recorded payments this calendar year, computed live
  // (get_vendor_1099_ytd — same math as the 1099 report). Nothing is stored.
  const ytdYear = yearOf(todayLA());
  const { data: ytdByVendor = {}, isSuccess: ytdLoaded } = useQuery({
    queryKey: ["vendor-1099-ytd", ytdYear, "all"],
    queryFn: () => fetchVendor1099Ytd(ytdYear),
    enabled: allowed,
  });
  const [w9NeededOnly, setW9NeededOnly] = useState(false);
  const w9NeededCount = useMemo(() => Object.values(ytdByVendor).filter(r => r.w9_flag).length, [ytdByVendor]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = vendors.filter(v => {
      if (!showInactive && v.is_active === false) return false;
      if (w9NeededOnly && !ytdByVendor[v.id]?.w9_flag) return false;
      if (payeeTypeFilter !== "all" && v.payee_type !== payeeTypeFilter) return false;
      if (q) {
        const hay = `${v.display_name || ""} ${v.legal_name || ""} ${v.dba_name || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    // Sort by payee_type first, then by display_name alphabetically (A-Z)
    return list.sort((a, b) => {
      const typeCompare = (a.payee_type || "").localeCompare(b.payee_type || "");
      if (typeCompare !== 0) return typeCompare;
      return (a.display_name || "").localeCompare(b.display_name || "");
    });
  }, [vendors, search, payeeTypeFilter, showInactive, w9NeededOnly, ytdByVendor]);

  if (!allowed) {
    return (
      <div className="p-8 max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="w-4 h-4 text-destructive" />
              Access denied
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            You don't have access to the Vendor directory.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold">Vendors</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Master payee list for AP-side records. System-wide — 1099 forms group by (vendor, LLC).
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Reload
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)} className="gap-1.5">
            <Plus className="w-4 h-4" /> New Vendor
          </Button>
        </div>
      </div>

      <Card className="mb-4">
        <CardContent className="pt-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search vendors…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={payeeTypeFilter} onValueChange={setPayeeTypeFilter}>
              <SelectTrigger className="w-[200px]"><SelectValue placeholder="Payee type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All payee types</SelectItem>
                {PAYEE_TYPES.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={showInactive} onCheckedChange={(v) => setShowInactive(!!v)} />
              Show inactive
            </label>
            {ytdLoaded && (
              <label className="flex items-center gap-2 text-sm" title={`Paid at least the 1099 threshold in ${ytdYear} and no W-9 on file`}>
                <Checkbox checked={w9NeededOnly} onCheckedChange={(v) => setW9NeededOnly(!!v)} />
                W-9 needed only ({w9NeededCount})
              </label>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              {isLoading ? "Loading…" : `${filtered.length} of ${vendors.length}`}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {filtered.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground">
              <AlertCircle className="w-6 h-6 mx-auto mb-2 opacity-50" />
              No vendors match the current filters.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Display Name</TableHead>
                  <TableHead>Payee Type</TableHead>
                  <TableHead>Tax ID</TableHead>
                  <TableHead>LLC (hint)</TableHead>
                  {ytdLoaded && <TableHead className="text-right">{ytdYear} paid</TableHead>}
                  <TableHead>Status</TableHead>
                  <TableHead className="w-20" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map(v => (
                  <TableRow key={v.id}>
                    <TableCell>
                      <div className="font-medium">{v.display_name}</div>
                      {v.legal_name && v.legal_name !== v.display_name && (
                        <div className="text-xs text-muted-foreground">{v.legal_name}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-[10px] uppercase">
                        {PAYEE_TYPE_LABEL[v.payee_type] || v.payee_type}
                      </Badge>
                      {v.is_1099 && (
                        <Badge
                          variant="outline"
                          className={`ml-1 text-[10px] ${v.form_1099_type ? "bg-indigo-50 text-indigo-700 border-indigo-200" : "text-amber-700 border-amber-200"}`}
                          title={v.form_1099_type ? "1099 form type" : "1099 required — form type not set yet"}
                        >
                          {FORM_1099_TYPE_LABEL[v.form_1099_type] || "1099 type?"}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {v.tax_id_last4 ? `${(v.tax_id_type || "").toUpperCase()} •••-••-${v.tax_id_last4}` : "—"}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{v.llc_id || "—"}</TableCell>
                    {ytdLoaded && (
                      <TableCell className="text-right text-xs whitespace-nowrap">
                        {ytdByVendor[v.id] ? USD.format(Number(ytdByVendor[v.id].ytd_total)) : <span className="text-muted-foreground">—</span>}
                        {ytdByVendor[v.id]?.w9_flag && (
                          <Badge variant="outline" className="ml-1 text-[10px] bg-red-50 text-red-700 border-red-200"
                            title="Paid at least the 1099 threshold this year and no W-9 on file">
                            W-9 needed
                          </Badge>
                        )}
                      </TableCell>
                    )}
                    <TableCell>
                      <Badge variant="outline" className={v.is_active === false ? "" : "bg-emerald-50 text-emerald-700 border-emerald-200"}>
                        {v.is_active === false ? "Inactive" : "Active"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setEditingVendor(v)}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {createOpen && (
        <VendorFormDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          vendor={null}
          llcs={llcs}
          onSuccess={() => qc.invalidateQueries({ queryKey: ["vendors-all"] })}
        />
      )}
      {editingVendor && (
        <VendorFormDialog
          open={!!editingVendor}
          onOpenChange={(v) => { if (!v) setEditingVendor(null); }}
          vendor={editingVendor}
          llcs={llcs}
          ytd={ytdLoaded ? (ytdByVendor[editingVendor.id] || { ytd_total: 0, by_llc: [], tax_year: ytdYear }) : null}
          onSuccess={() => qc.invalidateQueries({ queryKey: ["vendors-all"] })}
        />
      )}
    </div>
  );
}

function VendorFormDialog({ open, onOpenChange, vendor, llcs, onSuccess, ytd = null }) {
  const { toast } = useToast();
  const { functionalRole } = useAuth();
  // The Staff back-link is workforce-adjacent — only exec/OM/payroll roles see it.
  const showStaffLink = canAccessPayroll(functionalRole);
  const isEdit = !!vendor;
  const qc = useQueryClient();
  const [form, setForm] = useState(() => vendor ? { ...emptyForm(), ...vendor } : emptyForm());
  const [saving, setSaving] = useState(false);
  const [taxIdInput, setTaxIdInput] = useState("");
  // PIN gate for a newly typed tax id. save_vendor_tax_id() is the only thing
  // that writes the encrypted number, and it demands the same PIN as
  // revealing one, so the prompt has to happen before the save runs.
  const [taxPinOpen, setTaxPinOpen] = useState(false);
  const [taxPinError, setTaxPinError] = useState("");
  const [taxPinChecking, setTaxPinChecking] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [staffOptions, setStaffOptions] = useState([]);

  // Stronger autofill suppression for the published domain. Chrome ignores
  // autoComplete="off" on form fields it has saved data for. Defeats stacked:
  //   1) Honeypot decoy inputs that browsers fill instead of the real fields.
  //   2) readOnly-on-load: browser skips readOnly fields at autofill time;
  //      flag flips to false on first focus so the field becomes editable.
  //   3) Randomized field-name suffixes so saved-data heuristics can't match.
  const fieldNonce = useMemo(() => Math.random().toString(36).slice(2, 10), [open, vendor?.id]);
  const [fieldsUnlocked, setFieldsUnlocked] = useState(false);
  const unlockFields = () => { if (!fieldsUnlocked) setFieldsUnlocked(true); };

  // Advisory duplicate-name check (create only). Reuses the cached
  // ["vendors-all"] list the page already loads — no extra fetch.
  const { data: allVendors = [] } = useQuery({
    queryKey: ["vendors-all"],
    queryFn: () => listAll("Vendor", "-created_date"),
    enabled: open && !isEdit,
  });
  const [debouncedName, setDebouncedName] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedName((form.display_name || "").trim()), 300);
    return () => clearTimeout(t);
  }, [form.display_name]);
  const similarVendors = useMemo(
    () => (!isEdit && debouncedName
      ? findSimilarNames(debouncedName, allVendors, { nameOf: v => v.display_name })
      : []),
    [isEdit, debouncedName, allVendors],
  );
  // Non-destructive: open the existing vendor (search pre-filtered) in a new tab
  // so the half-filled create form is preserved.
  const viewExistingVendor = (rec) =>
    window.open(`/vendors?q=${encodeURIComponent(rec.display_name || "")}`, "_blank", "noopener");

  useEffect(() => {
    if (!open) return;
    setForm(vendor ? { ...emptyForm(), ...vendor } : emptyForm());
    setTaxIdInput("");
    setTaxPinOpen(false);
    setTaxPinError("");
    if (isEdit) loadAuditLogs();
    loadStaff();
  }, [open, vendor?.id]);

  const loadAuditLogs = async () => {
    if (!vendor?.id) return;
    setLoadingAudit(true);
    try {
      const logs = await base44.entities.VendorAuditLog?.filter({ vendor_id: vendor.id }, "-changed_at", 100) ?? [];
      setAuditLogs(logs);
    } catch (err) {
      console.error("Error loading vendor audit logs:", err);
    } finally {
      setLoadingAudit(false);
    }
  };

  const loadStaff = async () => {
    try {
      const list = await listAll("Staff", "-created_date");
      setStaffOptions(list || []);
    } catch (err) {
      console.error("Error loading staff:", err);
    }
  };

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

  const handleSyncFromStaff = () => {
    if (!form.staff_id) {
      toast({ title: "No linked Staff record", variant: "destructive" });
      return;
    }
    const s = staffOptions.find(x => x.id === form.staff_id);
    if (!s) {
      toast({ title: "Linked Staff not found", variant: "destructive" });
      return;
    }
    setForm(prev => ({
      ...prev,
      display_name: prev.display_name || `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.full_name || "",
      legal_name: prev.legal_name || s.full_name || `${s.first_name || ""} ${s.last_name || ""}`.trim(),
      // Only the TYPE syncs. staff has no tax_id_encrypted column, and
      // tax_id_last4 / tax_id_encrypted on the vendor are owned by
      // save_vendor_tax_id() — copying a last4 here would show a number this
      // dialog cannot persist, which is the same lie this screen just stopped
      // telling. Enter the number below to actually store it.
      tax_id_type: s.tax_id_type || prev.tax_id_type,
      address_street: s.address_street || prev.address_street,
      address_city: s.address_city || prev.address_city,
      address_state: s.address_state || prev.address_state,
      address_zip: s.address_zip || prev.address_zip,
    }));
    toast({ title: "Synced from Staff record" });
  };

  // A newly typed tax id. Empty is valid — corporate vendors (PG&E, SMUD, etc.)
  // are 1099-exempt and never get one.
  const taxIdDigits = (taxIdInput || "").replace(/\D/g, "");
  const enteringNewTaxId = taxIdDigits.length > 0;

  /**
   * Persist a tax id through save_vendor_tax_id() — the ONLY thing that writes
   * the encrypted number. The old code called an "encryptSSN" function with no
   * FUNCTION_ROUTES entry, so it merely encrypted (when it worked at all) and
   * left the write to a payload the RPC now owns.
   *
   * Throws on any business error so no caller can report a save that did not
   * happen. Returns the new last4.
   */
  const saveTaxId = async (vendorId, pin) => {
    const res = await base44.functions.invoke("saveVendorTaxId", {
      pin,
      vendor_id: vendorId,
      tax_id: taxIdDigits,
      tax_id_type: form.tax_id_type,
    });
    const payload = res?.data || {};
    if (payload.error) throw new Error(taxIdErrorMessage(payload));
    // The RPC also mirrors last4 + type onto the linked staff row, so both
    // sides of that link have to be re-read.
    qc.invalidateQueries({ queryKey: ["vendors"] });
    qc.invalidateQueries({ queryKey: ["vendors-all"] });
    qc.invalidateQueries({ queryKey: ["vendor-for-staff"] });
    qc.invalidateQueries({ queryKey: ["staff"] });
    return payload.last4;
  };

  // Mirrors SSNField.openPinDialog / StaffFormDialog: check the PIN's state
  // before prompting, so "no PIN set" / "locked out" is said up front rather
  // than after a vendor row has already been written.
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

  // Validate, then gate on the PIN when a number was typed. The real work is in
  // runSave(); this is only the "may we proceed" step.
  const handleSave = async () => {
    if (!form.display_name?.trim()) {
      toast({ title: "Display name is required", variant: "destructive" });
      return;
    }
    if (!form.payee_type) {
      toast({ title: "Payee type is required", variant: "destructive" });
      return;
    }
    if (!enteringNewTaxId) {
      runSave(null);
      return;
    }
    // Tax ID Type is required only when a Tax ID is being provided.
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

  const runSave = async (taxPin) => {
    setSaving(true);
    try {
      let payload = { ...form };
      // strip server-managed fields
      delete payload.id;
      delete payload.created_at;
      delete payload.created_by_user_id;
      delete payload.created_date;
      delete payload.updated_date;
      // Don't send an empty string for the enum-typed tax_id_type field.
      if (!payload.tax_id_type) delete payload.tax_id_type;
      // tax_id_encrypted / tax_id_last4 belong to save_vendor_tax_id(). Sending
      // them from form state would let a stale copy overwrite what the RPC just
      // wrote — and on the create path they are always empty anyway. (The TYPE
      // stays: setting it alone, with no number, is a legitimate edit.)
      delete payload.tax_id_encrypted;
      delete payload.tax_id_last4;
      // uuid + date columns reject "" — send null instead.
      for (const k of ["staff_id", "default_expense_category_id", "default_facility_id", "w9_received_at", "w9_expires_at", "form_1099_type"]) {
        if (payload[k] === "") payload[k] = null;
      }
      // The column is NOT NULL in Postgres; an undefined from an older row shape
      // must not be sent as a null.
      payload.is_1099 = payload.is_1099 === true;
      payload.w9_on_file = payload.w9_on_file === true;

      const me = await base44.auth.me().catch(() => null);
      const changedBy = displayActor(me);
      const changedAt = new Date().toISOString();

      let saved;
      if (isEdit) {
        saved = await base44.entities.Vendor.update(vendor.id, payload);
        const after = { ...vendor, ...payload };
        const diffs = diffForAudit(vendor, after);
        for (const d of diffs) {
          try {
            await base44.entities.VendorAuditLog.create({
              vendor_id: vendor.id,
              change_type: d.change_type,
              old_value: d.old_value,
              new_value: d.new_value,
              changed_by: changedBy,
              changed_at: changedAt,
            });
          } catch (err) {
            console.warn("VendorAuditLog write failed (non-fatal):", err.message);
          }
        }
        toast({ title: "Vendor updated", description: `${diffs.length} audit entr${diffs.length === 1 ? "y" : "ies"} written.` });
      } else {
        payload.created_at = changedAt;
        payload.created_by_user_id = me?.id || undefined;
        saved = await base44.entities.Vendor.create(payload);
        try {
          await base44.entities.VendorAuditLog.create({
            vendor_id: saved.id,
            change_type: "other",
            old_value: "",
            new_value: JSON.stringify({ display_name: payload.display_name, payee_type: payload.payee_type }),
            changed_by: changedBy,
            changed_at: changedAt,
            notes: "Vendor created",
          });
        } catch (err) {
          console.warn("VendorAuditLog write failed (non-fatal):", err.message);
        }
        // If a W-9 was attached during the create flow (draft upload), write
        // a dedicated w9 audit row so the document event is filterable.
        if (payload.w9_url) {
          try {
            await base44.entities.VendorAuditLog.create({
              vendor_id: saved.id,
              change_type: "w9",
              old_value: JSON.stringify({ w9_received_at: "", w9_expires_at: "" }),
              new_value: JSON.stringify({
                w9_received_at: payload.w9_received_at || "",
                w9_expires_at: payload.w9_expires_at || "",
              }),
              changed_by: changedBy,
              changed_at: changedAt,
              notes: "W-9 uploaded at creation",
            });
          } catch (err) {
            console.warn("VendorAuditLog w9 write failed (non-fatal):", err.message);
          }
        }
        toast({ title: "Vendor created" });
      }

      // ── Tax ID: PIN-gated, written server-side by save_vendor_tax_id() ─────
      // Runs LAST because it needs the vendor row to exist — on the create path
      // that row is only a few lines old.
      let taxIdFailure = null;
      if (enteringNewTaxId) {
        try {
          const vendorId = saved?.id || vendor?.id;
          if (!vendorId) throw new Error("no vendor id came back from the save.");
          const last4 = await saveTaxId(vendorId, taxPin);
          toast({ title: `Tax ID saved (···-··-${last4})` });
        } catch (err) {
          taxIdFailure = err.message;
        }
      }

      onSuccess?.(saved);
      onOpenChange(false);

      // A tax-id failure must NOT be rethrown into the outer catch: the vendor
      // row is already written, and leaving the dialog open would let a retry
      // create a SECOND vendor. Close, refresh, and say exactly what did and did
      // not land — the number is re-entered by reopening the (now existing)
      // vendor, which offers the same PIN-gated field.
      if (taxIdFailure) {
        toast({
          title: "Tax ID NOT saved",
          description: `The vendor record was saved, but the tax ID was not: ${taxIdFailure} Reopen the vendor to enter it.`,
          variant: "destructive",
        });
      }
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? `Edit Vendor — ${vendor.display_name}` : "New Vendor"}</DialogTitle>
          <DialogDescription>
            {isEdit ? "Changes are recorded in the vendor audit log." : "Create a payee record for AP and 1099 reporting."}
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="details" className="w-full">
          <TabsList className={isEdit ? "grid w-full grid-cols-2" : "grid w-full grid-cols-1"}>
            <TabsTrigger value="details">Details</TabsTrigger>
            {isEdit && <TabsTrigger value="history">Change History</TabsTrigger>}
          </TabsList>

          <TabsContent value="details" className="space-y-4">
            {/* Honeypot decoys — Chrome fills these instead of real fields. */}
            <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", top: "-10000px", width: 1, height: 1, opacity: 0, overflow: "hidden" }}>
              <input type="text" name="username" tabIndex={-1} autoComplete="username" defaultValue="" />
              <input type="text" name="email" tabIndex={-1} autoComplete="email" defaultValue="" />
              <input type="password" name="password" tabIndex={-1} autoComplete="new-password" defaultValue="" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Payee Type *</label>
                <Select
                  value={form.payee_type}
                  onValueChange={(v) => {
                    set("payee_type", v);
                    // Only a NEW vendor follows the type; an existing row keeps
                    // whatever the office set.
                    if (!isEdit) set("is_1099", DEFAULT_1099_PAYEE_TYPES.has(v));
                  }}
                >
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYEE_TYPES.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm font-medium">LLC (display hint)</label>
                <Select value={form.llc_id || "__none__"} onValueChange={(v) => set("llc_id", v === "__none__" ? "" : v)}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="(none)" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">(none)</SelectItem>
                    {llcs.filter(l => l.llc_id).map(l => (
                      <SelectItem key={l.id} value={l.llc_id}>{l.llc_id} — {llcShortName(l)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">Display Name *</label>
                <Input
                  name={`displayname_${fieldNonce}`}
                  autoComplete="off"
                  value={form.display_name}
                  onChange={(e) => set("display_name", e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Legal Name</label>
                <Input
                  name={`legalname_${fieldNonce}`}
                  autoComplete="off"
                  value={form.legal_name}
                  onChange={(e) => set("legal_name", e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>

            <SimilarNameWarning matches={similarVendors} entityLabel="Vendor" onView={viewExistingVendor} />

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium">DBA Name</label>
                <Input
                  name={`dbaname_${fieldNonce}`}
                  autoComplete="off"
                  readOnly={!fieldsUnlocked}
                  onFocus={unlockFields}
                  value={form.dba_name}
                  onChange={(e) => set("dba_name", e.target.value)}
                  className="mt-1"
                />
              </div>
              <div className="flex items-end">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={form.is_active !== false} onCheckedChange={(v) => set("is_active", !!v)} />
                  Active
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={form.is_1099 === true} onCheckedChange={(v) => set("is_1099", !!v)} />
                  1099 required
                </label>
              </div>
              {form.is_1099 === true && (
                <div>
                  <label className="text-sm font-medium">1099 type</label>
                  <Select
                    value={form.form_1099_type || "__unset__"}
                    onValueChange={(v) => set("form_1099_type", v === "__unset__" ? "" : v)}
                  >
                    <SelectTrigger className="mt-1"><SelectValue placeholder="Not set" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__unset__">Not set</SelectItem>
                      {FORM_1099_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">
                    Rent to a landlord goes on 1099-MISC; contractor and placement pay on 1099-NEC.
                    Staff payouts always report as NEC.
                  </p>
                </div>
              )}
            </div>

            <div>
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox checked={form.w9_on_file === true} onCheckedChange={(v) => set("w9_on_file", !!v)} />
                W-9 on file
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                Tick when a signed W-9 is in hand. An uploaded W-9 below also counts. "1099 required" is set
                automatically once this payee is paid {USD.format(ytd?.threshold != null ? Number(ytd.threshold) : 2000)} in a calendar year.
              </p>
            </div>

            {isEdit && ytd && (
              <div className={`rounded border px-3 py-2 text-xs ${ytd.w9_flag && form.w9_on_file !== true ? "border-red-200 bg-red-50 text-red-800" : "bg-muted/30"}`}>
                <div className="font-medium">
                  Paid in {ytd.tax_year}: {USD.format(Number(ytd.ytd_total || 0))}
                  {ytd.threshold != null && <span className="font-normal text-muted-foreground"> (1099 threshold {USD.format(Number(ytd.threshold))})</span>}
                </div>
                {(ytd.by_llc || []).length > 0 && (
                  <div className="mt-1 text-muted-foreground">
                    {ytd.by_llc.map(l => `${l.llc_name || l.llc_id}: ${USD.format(Number(l.total))}`).join(" · ")}
                  </div>
                )}
                {ytd.w9_flag && form.w9_on_file !== true && (
                  <div className="mt-1 font-medium">Over the 1099 threshold and no W-9 on file. Get a W-9 before year-end.</div>
                )}
              </div>
            )}

            <Card className="bg-muted/30">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-muted-foreground" />
                  Tax ID (encrypted)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium">Tax ID Type</label>
                    <Select value={form.tax_id_type || "__none__"} onValueChange={(v) => set("tax_id_type", v === "__none__" ? "" : v)}>
                      <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">—</SelectItem>
                        <SelectItem value="ssn">SSN</SelectItem>
                        <SelectItem value="itin">ITIN</SelectItem>
                        <SelectItem value="ein">EIN</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {showStaffLink && (
                    <div>
                      <label className="text-sm font-medium">Linked Staff (optional)</label>
                      <Select value={form.staff_id || "__none__"} onValueChange={(v) => set("staff_id", v === "__none__" ? "" : v)}>
                        <SelectTrigger className="mt-1"><SelectValue placeholder="(none)" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">(none)</SelectItem>
                          {staffOptions.map(s => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.full_name || `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                {isEdit && form.tax_id_last4 ? (
                  <SSNField
                    encrypted={form.tax_id_encrypted}
                    last4={form.tax_id_last4}
                    staffId={form.staff_id || undefined}
                    label="Tax ID"
                    onSave={async ({ ssn, pin }) => {
                      // save_vendor_tax_id() is the ONLY thing that persists.
                      // The old handler just set local form state, so closing
                      // the dialog after "SSN updated" wrote nothing at all.
                      // Throwing here is what stops that toast on a failed save.
                      if (!form.tax_id_type) throw new Error("Select an ID type before saving a tax ID.");
                      const res = await base44.functions.invoke("saveVendorTaxId", {
                        pin,
                        vendor_id: vendor.id,
                        tax_id: ssn,
                        tax_id_type: form.tax_id_type,
                      });
                      const payload = res?.data || {};
                      if (payload.error) throw new Error(taxIdErrorMessage(payload));
                      setForm(prev => ({ ...prev, tax_id_last4: payload.last4 }));
                      qc.invalidateQueries({ queryKey: ["vendors"] });
                      qc.invalidateQueries({ queryKey: ["vendors-all"] });
                      qc.invalidateQueries({ queryKey: ["vendor-for-staff"] });
                      qc.invalidateQueries({ queryKey: ["staff"] });
                      toast({ title: `Tax ID saved (···-··-${payload.last4})` });
                    }}
                  />
                ) : null}
                {isEdit && form.tax_id_last4 && !form.tax_id_type && (
                  <p className="text-xs text-destructive">
                    Select an ID type first — it is required to save a new number.
                  </p>
                )}
                {!(isEdit && form.tax_id_last4) && (
                  <div>
                    <label className="text-sm font-medium">
                      Tax ID {isEdit ? "(none on file)" : "(will be encrypted on save)"}
                    </label>
                    {/* The number can never be typed before an ID type is
                        chosen: the RPC rejects a missing type, and a disabled
                        input says so first. */}
                    <Input
                      type="text"
                      name={`taxid_${fieldNonce}`}
                      autoComplete="new-password"
                      inputMode="numeric"
                      disabled={!form.tax_id_type}
                      readOnly={!fieldsUnlocked}
                      onFocus={unlockFields}
                      placeholder={form.tax_id_type ? "9 digits" : "Select an ID type first"}
                      value={taxIdInput}
                      onChange={(e) => setTaxIdInput(e.target.value.replace(/\D/g, "").slice(0, TAX_ID_DIGITS))}
                      className="mt-1 font-mono"
                    />
                    <p className="text-xs text-muted-foreground mt-1">
                      Plaintext is never stored. Only the last 4 digits are visible after save.
                      Saving asks for your {PIN_LENGTH}-digit PIN.
                    </p>
                  </div>
                )}

                {showStaffLink && form.staff_id && (
                  <Button type="button" variant="outline" size="sm" onClick={handleSyncFromStaff} className="gap-1.5">
                    <RefreshCw className="w-3.5 h-3.5" /> Sync from Staff
                  </Button>
                )}
              </CardContent>
            </Card>

            <AchTailsEditor
              tails={Array.isArray(form.ach_account_last4) ? form.ach_account_last4 : []}
              onChange={(next) => set("ach_account_last4", next)}
            />

            <PaymentAliasesEditor
              aliases={Array.isArray(form.payment_aliases) ? form.payment_aliases : []}
              onChange={(next) => set("payment_aliases", next)}
            />

            <div className="grid grid-cols-4 gap-4 max-md:grid-cols-2">
              <div className="col-span-2">
                <label className="text-sm font-medium">Street</label>
                <Input name={`street_${fieldNonce}`} autoComplete="off" value={form.address_street} onChange={(e) => set("address_street", e.target.value)} className="mt-1" />
              </div>
              <div>
                <label className="text-sm font-medium">City</label>
                <Input name={`city_${fieldNonce}`} autoComplete="off" value={form.address_city} onChange={(e) => set("address_city", e.target.value)} className="mt-1" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-sm font-medium">State</label>
                  <Input name={`state_${fieldNonce}`} autoComplete="off" value={form.address_state} onChange={(e) => set("address_state", e.target.value.toUpperCase().slice(0, 2))} className="mt-1" maxLength={2} />
                </div>
                <div>
                  <label className="text-sm font-medium">ZIP</label>
                  <Input name={`zip_${fieldNonce}`} autoComplete="off" value={form.address_zip} onChange={(e) => set("address_zip", e.target.value)} className="mt-1" />
                </div>
              </div>
            </div>

            <W9StatusCard
              vendor={{ ...(vendor || {}), ...form }}
              onUpdated={(updated) => {
                setForm(prev => ({
                  ...prev,
                  w9_url: updated.w9_url || "",
                  w9_received_at: updated.w9_received_at || "",
                  w9_expires_at: updated.w9_expires_at || "",
                }));
                if (isEdit) onSuccess?.(updated);
              }}
              onDraftUpload={(patch) => {
                // Draft mode (create) — bubble the upload result into form state.
                // Persisted on Create Vendor click; a w9 audit row is written
                // after the Vendor row exists in handleSave below.
                setForm(prev => ({
                  ...prev,
                  w9_url: patch.w9_url || "",
                  w9_received_at: patch.w9_received_at || "",
                  w9_expires_at: patch.w9_expires_at || "",
                }));
              }}
            />

            <div>
              <label className="text-sm font-medium">Notes</label>
              <textarea
                name={`notes_${fieldNonce}`}
                autoComplete="off"
                value={form.notes}
                onChange={(e) => set("notes", e.target.value)}
                className="w-full h-20 border rounded-md p-2 text-sm mt-1"
              />
            </div>
          </TabsContent>

          {isEdit && (
            <TabsContent value="history" className="space-y-3">
              {loadingAudit ? (
                <div className="flex justify-center py-8">
                  <div className="w-6 h-6 border-2 border-slate-200 border-t-slate-800 rounded-full animate-spin" />
                </div>
              ) : auditLogs.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground text-sm">
                  <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-50" />
                  No change history yet
                </div>
              ) : (
                auditLogs.map(log => (
                  <Card key={log.id} className="bg-muted/30">
                    <CardContent className="pt-4 space-y-2 text-sm">
                      <div className="flex items-center gap-2 justify-between">
                        <Badge variant="outline">{log.change_type}</Badge>
                        <span className="text-xs text-muted-foreground">
                          {new Date(log.changed_at).toLocaleString("en-US", {
                            month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 py-2">
                        <div>
                          <p className="text-xs text-muted-foreground mb-1">Old Value</p>
                          <p className="font-mono bg-background p-2 rounded border text-xs break-words">{log.old_value || "—"}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground mb-1">New Value</p>
                          <p className="font-mono bg-background p-2 rounded border text-xs break-words">{log.new_value || "—"}</p>
                        </div>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t">
                        <p className="text-xs"><span className="font-medium">Changed by:</span> {log.changed_by || "Unknown"}</p>
                      </div>
                      {log.notes && (
                        <p className="text-xs pt-2 border-t"><span className="font-medium">Notes:</span> {log.notes}</p>
                      )}
                    </CardContent>
                  </Card>
                ))
              )}
            </TabsContent>
          )}
        </Tabs>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving || taxPinChecking}>{saving ? "Saving…" : isEdit ? "Save Changes" : "Create Vendor"}</Button>
        </DialogFooter>

        {/* Entering a tax id is PIN-gated exactly like revealing one. The PIN is
            never held in this component's state — PinPromptDialog owns it and
            hands it straight to runSave(), which passes it to the RPC. */}
        <PinPromptDialog
          open={taxPinOpen}
          onOpenChange={() => { setTaxPinOpen(false); setTaxPinError(""); }}
          description="Enter your PIN to save this tax ID."
          error={taxPinError}
          submitting={saving}
          submitLabel="Save"
          busyLabel="Saving..."
          onSubmit={(pin) => {
            if (!PIN_RE.test(pin)) {
              setTaxPinError(PIN_WRONG_LENGTH_MESSAGE);
              return;
            }
            setTaxPinOpen(false);
            runSave(pin);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
/**
 * AchTailsEditor — small tag-input for Vendor.ach_account_last4.
 * Accepts only 4-digit entries; deduplicates. Each tail renders as a
 * removable pill.
 */
function AchTailsEditor({ tails, onChange }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  const addTail = () => {
    const v = draft.replace(/\D/g, "");
    if (v.length !== 4) {
      setError("Enter exactly 4 digits.");
      return;
    }
    if (tails.includes(v)) {
      setError("Already added.");
      setDraft("");
      return;
    }
    onChange([...tails, v]);
    setDraft("");
    setError("");
  };

  const removeTail = (t) => onChange(tails.filter(x => x !== t));

  return (
    <div>
      <label className="text-sm font-medium">ACH Account Last-4</label>
      <p className="text-xs text-muted-foreground mt-0.5 mb-2">
        Trailing 4 digits of every bank account this vendor receives ACH payments into.
        Used to auto-match Chase ACH bank rows to this vendor. Multiple tails are supported.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {tails.map(t => (
          <span key={t} className="inline-flex items-center gap-1 px-2 py-1 rounded-md border bg-muted/50 text-xs font-mono">
            {t}
            <button
              type="button"
              onClick={() => removeTail(t)}
              className="text-muted-foreground hover:text-destructive"
              aria-label={`Remove ${t}`}
            >
              ×
            </button>
          </span>
        ))}
        <Input
          value={draft}
          onChange={(e) => { setDraft(e.target.value.replace(/\D/g, "").slice(0, 4)); setError(""); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTail(); } }}
          placeholder="e.g. 0771"
          maxLength={4}
          inputMode="numeric"
          className="w-24 font-mono"
        />
        <Button type="button" size="sm" variant="outline" onClick={addTail} disabled={draft.length !== 4}>
          Add
        </Button>
      </div>
      {error && <p className="text-xs text-destructive mt-1">{error}</p>}
    </div>
  );
}

/**
 * PaymentAliasesEditor — tag-input for Vendor.payment_aliases. Stores the
 * normalized form (via shared normalizeForMatch helper) so the engine's
 * sub-path (a) match is symmetric. Most aliases land here automatically
 * via runPayeeAutoMatch's learning step; this editor is for manual
 * curation (add a known synonym, remove a wrong one).
 */
function PaymentAliasesEditor({ aliases, onChange }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  const addAlias = () => {
    const norm = normalizeForMatch(draft);
    if (!norm) {
      setError("Enter a non-empty alias.");
      return;
    }
    if (aliases.map(a => normalizeForMatch(a)).includes(norm)) {
      setError("Already on the list.");
      setDraft("");
      return;
    }
    onChange([...aliases, norm]);
    setDraft("");
    setError("");
  };

  const removeAlias = (a) => onChange(aliases.filter(x => x !== a));

  return (
    <div>
      <label className="text-sm font-medium">Payment Aliases</label>
      <p className="text-xs text-muted-foreground mt-0.5 mb-2">
        Normalized bank-description strings that map to this vendor. Auto-added
        when a name-match is confirmed on /payee-matching; manual additions are
        for known synonyms.
      </p>
      <div className="flex flex-wrap items-start gap-2">
        {aliases.map(a => (
          <span key={a} className="inline-flex items-center gap-1 px-2 py-1 rounded-md border bg-muted/50 text-xs font-mono break-all max-w-full">
            {a}
            <button
              type="button"
              onClick={() => removeAlias(a)}
              className="text-muted-foreground hover:text-destructive shrink-0"
              aria-label={`Remove ${a}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2 mt-2">
        <Input
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setError(""); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addAlias(); } }}
          placeholder="e.g. wf direct pay payment adi lina tuiloma"
          className="flex-1 text-xs"
        />
        <Button type="button" size="sm" variant="outline" onClick={addAlias} disabled={!draft.trim()}>
          Add
        </Button>
      </div>
      {error && <p className="text-xs text-destructive mt-1">{error}</p>}
    </div>
  );
}

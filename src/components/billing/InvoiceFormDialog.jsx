import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { format, addDays, parseISO } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { getAvailableFunds, autoApplyFundsToInvoice } from "@/lib/autoApplyFunds";
import ApplyFundsConfirmDialog from "@/components/billing/ApplyFundsConfirmDialog";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { Plus, Trash2, Loader2, Paperclip, X, AlertTriangle, Send } from "lucide-react";
import { payTermsStringFromDays } from "@/lib/billingProfileDefaults";
import DeliveryStatusBadge from "@/components/invoice/DeliveryStatusBadge";
import InvoiceDeliveryOverride from "@/components/invoice/InvoiceDeliveryOverride";
import { Mail, MailX } from "lucide-react";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import BillingContactSelector from "@/components/billing/BillingContactSelector";
import { resolveBillingRecipient } from "@/lib/billingRecipient";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { validateInvoiceDate } from "@/lib/dateValidation";
import { recomputeInvoiceBalance } from "@/lib/invoiceBalance";
import { useNavigate } from "react-router-dom";
import {
  detectPniCategory,
  validateInvoicePeriod,
  friendlyInvoiceSaveError,
  pniPurchaseHandoffUrl,
} from "@/lib/invoiceFormGuards";
import PniCategoryNotice from "@/components/billing/PniCategoryNotice";
import StorageLink from "@/components/ui/StorageLink";

import { scrubOwnerName, displayLoginEmail } from "@/lib/userVisibility";
const CHARGE_TYPES = [
  { value: "care_service", label: "Care Service" },
  { value: "prescription_copay", label: "Prescription Co-Pay" },
  { value: "transportation", label: "Transportation" },
  { value: "other", label: "Other" },
];

const emptyLine = () => ({ description: "", charge_type: "care_service", quantity: 1, unit_price: "", amount: "" });

// Resolve payer_alias_id and customer_id from a billing profile.
// SOURCE OF TRUTH: profile.payer_alias_id ONLY. No fallback, no name matching.
function usePayerResolution(billingProfileId, profiles) {
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["accounting-customers"],
    queryFn: () => base44.entities.AccountingCustomer.list(),
  });

  const profile = profiles?.find(p => p.id === billingProfileId);
  if (!profile || !profile.payer_alias_id) return { payer_alias_id: null, customer_id: null };

  const alias = payerAliases.find(a => a.id === profile.payer_alias_id) || null;
  const customer = alias
    ? customers.find(c => c.canonical_key === alias.canonical) || null
    : null;

  return {
    payer_alias_id: alias?.id || null,
    customer_id: customer?.id || null,
  };
}

function calcDueDate(invoiceDate, terms) {
  if (!invoiceDate || !terms) return "";
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = termDays[terms] ?? 30;
  return format(addDays(new Date(invoiceDate), days), "yyyy-MM-dd");
}

// Saved notes name the person, not their login email (the owner reads as the neutral label).
const actorName = (u) => scrubOwnerName(u?.full_name) || displayLoginEmail(u?.email) || "unknown";

export default function InvoiceFormDialog({ open, onOpenChange, residentId, resident, profiles, editingInvoice }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();

  const defaultDate = format(new Date(), "yyyy-MM-dd");
  const [form, setForm] = useState({
    billing_profile_id: "",
    date: defaultDate,
    due_date: "",
    billing_start_date: "",
    period_start: "",
    period_end: "",
    terms: "net_30",
    notes: "",
    status: "open",
  });

  const [lines, setLines] = useState([emptyLine()]);
  const [claimedDraft, setClaimedDraft] = useState(null); // { id, invoice_number }
  const [claiming, setClaiming] = useState(false);
  const [attachments, setAttachments] = useState([]); // [{ name, url }]
  const [uploading, setUploading] = useState(false);
  const [deliveryEmailOverride, setDeliveryEmailOverride] = useState("");
  const [existingLineItems, setExistingLineItems] = useState([]);
  // Ids of existing line-item rows the user removed from the edit grid. These are
  // deleted from the DB on save so existingTotal matches the surviving rows.
  const [removedLineItemIds, setRemovedLineItemIds] = useState([]);
  const [kaiserOverrideDialog, setKaiserOverrideDialog] = useState(false);
  // Apply-funds confirmation. When a freshly-created invoice has eligible funds,
  // the create mutation stops and stashes what's needed here so the operator can
  // confirm/skip in ApplyFundsConfirmDialog before anything is applied.
  const [applyFundsPending, setApplyFundsPending] = useState(null);
  const [applyingFunds, setApplyingFunds] = useState(false);
  // Facility re-attribution (legacy-imported invoices only). The selected
  // facility is the SINGLE source of truth for llc_id — they never drift apart.
  const [facilityId, setFacilityId] = useState("");
  const [llcChangeConfirmed, setLlcChangeConfirmed] = useState(false);
  // PNI advisory ("Continue as invoice") — dismissed for the rest of this dialog
  // session. Purely cosmetic: it never gates the save.
  const [pniNoticeDismissed, setPniNoticeDismissed] = useState(false);
  // Has the operator touched a period field? Controls only how loudly the
  // requirement is rendered (muted hint before, red error after) — the Save gate
  // itself is unconditional.
  const [periodTouched, setPeriodTouched] = useState(false);

  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["accounting-customers"],
    queryFn: () => base44.entities.AccountingCustomer.list(),
  });

  // Active facilities for the re-attribution picker (legacy invoices only).
  // Fields used: id, home_number, name, llc_id. Ordered by home_number asc.
  const { data: activeFacilities = [] } = useQuery({
    queryKey: ["active-facilities"],
    queryFn: () => base44.entities.Facility.filter({ status: "active" }),
    enabled: open,
  });
  const facilityOptions = useMemo(
    () => [...activeFacilities].sort((a, b) =>
      (Number(a.home_number || 0) - Number(b.home_number || 0)) ||
      String(a.name || "").localeCompare(String(b.name || ""))
    ),
    [activeFacilities]
  );

  // LLC code (LLC-NNNN) -> display name, for the cross-LLC warning banner.
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
    enabled: open,
  });
  const llcNameByCode = useMemo(() => {
    const map = {};
    for (const l of llcs) {
      if (l.llc_id) map[l.llc_id] = l.name || l.llc_id;
    }
    return map;
  }, [llcs]);
  const llcLabel = (code) => (code ? (llcNameByCode[code] || code) : "—");

  // Facility field is editable ONLY for legacy-imported invoices. Engine
  // invoices stay locked to the resident's assignment chain.
  const facilityEditable = editingInvoice?.is_legacy_import === true;

  // Selected facility is the source of truth for llc_id — always derived, never typed.
  const selectedFacility = facilityId ? activeFacilities.find(f => f.id === facilityId) || null : null;
  const selectedLlcId = selectedFacility?.llc_id || null;

  // Resolve the current facility's display name for the read-only (engine) view.
  const currentFacility = editingInvoice?.facility_id
    ? activeFacilities.find(f => f.id === editingInvoice.facility_id) || null
    : null;
  const currentFacilityLabel = currentFacility
    ? `#${currentFacility.home_number} ${currentFacility.name}`
    : (editingInvoice?.facility_id ? "Current facility" : "—");

  // Did the accountant actually pick a different facility?
  const facilityChanged = !!(editingInvoice && facilityId && facilityId !== editingInvoice.facility_id);
  // Cross-LLC move — shifts revenue between legal entities. Requires confirmation.
  const crossLlcMove = facilityChanged && !!selectedLlcId && selectedLlcId !== editingInvoice?.llc_id;
  // Save is blocked until the accountant confirms a cross-LLC move.
  const blockedByLlcConfirm = crossLlcMove && !llcChangeConfirmed;

  // Resolve the operator who imported a legacy invoice to a human display name.
  // The stored value is either a User.id (preferred) or an email (fallback).
  const legacyImporterRef = editingInvoice?.is_legacy_import ? editingInvoice.legacy_imported_by : null;
  const { data: legacyImporterUser } = useQuery({
    queryKey: ["user-by-id-or-email", legacyImporterRef],
    queryFn: async () => {
      if (!legacyImporterRef) return null;
      try {
        const byId = await base44.entities.User.filter({ id: legacyImporterRef });
        if (byId?.[0]) return byId[0];
      } catch { /* fall through */ }
      try {
        const byEmail = await base44.entities.User.filter({ email: legacyImporterRef });
        if (byEmail?.[0]) return byEmail[0];
      } catch { /* fall through */ }
      return null;
    },
    enabled: !!legacyImporterRef,
    staleTime: 5 * 60 * 1000,
  });

  // Build the legacy import banner sentence with graceful fallbacks.
  const legacyBannerSentence = useMemo(() => {
    if (!editingInvoice?.is_legacy_import) return null;
    let dateStr = "";
    if (editingInvoice.legacy_imported_at) {
      try {
        const parsed = parseISO(editingInvoice.legacy_imported_at);
        if (!Number.isNaN(parsed.getTime())) {
          dateStr = format(parsed, "MMM d, yyyy");
        }
      } catch { /* swallow */ }
    }
    const userStr = legacyImporterUser
      ? displayActor(legacyImporterUser)
      : (legacyImporterRef || "");
    if (dateStr && userStr) return `This invoice was imported from QuickBooks on ${dateStr} by ${userStr}.`;
    if (dateStr)            return `This invoice was imported from QuickBooks on ${dateStr}.`;
    if (userStr)            return `This invoice was imported from QuickBooks by ${userStr}.`;
    return "This invoice was imported from QuickBooks.";
  }, [editingInvoice?.is_legacy_import, editingInvoice?.legacy_imported_at, legacyImporterRef, legacyImporterUser]);

  const { payer_alias_id, customer_id } = usePayerResolution(form.billing_profile_id, profiles);

  // For each unique payer_alias_id, pick the best profile for the invoice period:
  //   1. Valid for invoice period: start_date <= period_end AND (end_date null OR end_date >= period_start)
  //   2. Among those, the one with the latest start_date
  //   3. Fallback: latest start_date regardless of date range
  // When period dates are set, show ALL profiles (active + inactive) valid for that period (for backbilling).
  // When no period is set, show only active profiles. Derived after `form` is initialized.
  const eligibleProfiles = useMemo(() => {
    const all = profiles || [];
    const { period_start, period_end } = form;
    if (period_start && period_end) {
      // Backbilling: include all profiles (active + inactive) valid for the period using date range overlap check
      return all.filter(p => {
        const startOk = !p.start_date || p.start_date <= period_end;
        const endOk = !p.end_date || p.end_date >= period_start;
        return startOk && endOk;
      });
    }
    // Normal invoicing: active profiles only
    return all.filter(p => p.status === "active");
  }, [profiles, form.period_start, form.period_end]);

  const dedupedProfiles = useMemo(() => {
    const periodStart = form.period_start || form.date;
    const periodEnd = form.period_end || form.date;
    const groups = new Map();
    for (const p of eligibleProfiles) {
      const key = p.payer_alias_id || `${p.payer_name}__${p.payer_type}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    return Array.from(groups.values()).map(group => {
      const isValidForPeriod = (p) => {
        const started = !p.start_date || p.start_date <= periodStart;
        const notEnded = !p.end_date || p.end_date >= periodEnd;
        return started && notEnded;
      };
      const valid = group.filter(isValidForPeriod);
      const pool = valid.length > 0 ? valid : group;
      return pool.reduce((best, p) =>
        (!best || (p.start_date || "") > (best.start_date || "")) ? p : best
      , null);
    }).filter(Boolean);
  }, [eligibleProfiles, form.period_start, form.period_end, form.date]);

  // Only auto-select if there's exactly one eligible profile; otherwise force the user to choose
  const primaryProfile = dedupedProfiles.length === 1 ? dedupedProfiles[0] : null;

  // Has the operator switched the billing profile on an existing invoice? Used
  // to (a) require a resolvable payer on the new profile, (b) re-derive the
  // delivery email + payer alias on save, and (c) warn when money is applied.
  const profileChanged = !!editingInvoice
    && !!form.billing_profile_id
    && form.billing_profile_id !== editingInvoice.billing_profile_id;

  // Options shown in the Billing Profile select. In CREATE mode we keep the
  // period-aware, one-per-payer deduped list. In EDIT mode the operator needs to
  // switch payer, and the invoice's own profile is frequently NOT the deduped
  // representative for its payer group (so the field renders empty). So for edit
  // we show every distinct profile (deduped by id), GUARANTEE the invoice's
  // current profile is present, and include active profiles so any payer can be
  // chosen.
  const profileOptions = useMemo(() => {
    if (!editingInvoice) return dedupedProfiles;
    const byId = new Map();
    for (const p of dedupedProfiles) byId.set(p.id, p);
    const current = (profiles || []).find(p => p.id === editingInvoice.billing_profile_id);
    if (current) byId.set(current.id, current);
    for (const p of (profiles || [])) {
      if (p.status === "active" && !byId.has(p.id)) byId.set(p.id, p);
    }
    return Array.from(byId.values()).sort(
      (a, b) => (a.payer_name || "").localeCompare(b.payer_name || "")
    );
  }, [editingInvoice, profiles, dedupedProfiles]);

  // Whether this invoice already has money applied (payments or credits). When
  // the payer is being changed, we surface a non-blocking confirmation note.
  const hasAppliedMoney = !!editingInvoice
    && ((parseFloat(editingInvoice.amount_paid) || 0) > 0
      || (parseFloat(editingInvoice.credits_applied) || 0) > 0);

  // Stash selected files; the actual upload happens at save time once the invoice
  // id exists (see uploadInvoiceAttachments), so the storage key can be scoped to
  // invoice-attachments/<invoiceId>/.
  function handleAttachmentUpload(e) {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    setAttachments(prev => [...prev, ...files.map(f => ({ name: f.name, file: f }))]);
    e.target.value = "";
  }

  // Upload any not-yet-uploaded attachment Files to the billing-documents bucket
  // under the invoice id, returning the full URL list (existing URLs preserved).
  // Matches the pattern in InvoiceAttachmentsButton.jsx.
  async function uploadInvoiceAttachments(invoiceId) {
    const urls = [];
    setUploading(true);
    try {
      for (let i = 0; i < attachments.length; i++) {
        const att = attachments[i];
        if (att.url) { urls.push(att.url); continue; }
        const ext = (att.file?.name || att.name || "file").split(".").pop();
        const path = `invoice-attachments/${invoiceId}/${Date.now()}-${i}.${ext}`;
        const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, att.file, { upsert: false });
        if (error) throw new Error(error.message);
        urls.push(supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl);
      }
    } finally {
      setUploading(false);
    }
    return urls;
  }

  useEffect(() => {
    if (open) {
      setClaimedDraft(null);
      setAttachments([]);
      setRemovedLineItemIds([]);
      setFacilityId(editingInvoice?.facility_id || "");
      setLlcChangeConfirmed(false);
      setPniNoticeDismissed(false);
      setPeriodTouched(false);
      if (editingInvoice) {
        setForm({
          billing_profile_id: editingInvoice.billing_profile_id || "",
          date: editingInvoice.date || defaultDate,
          due_date: editingInvoice.due_date || "",
          billing_start_date: editingInvoice.billing_start_date || "",
          period_start: editingInvoice.period_start || "",
          period_end: editingInvoice.period_end || "",
          terms: editingInvoice.terms || "net_30",
          notes: editingInvoice.notes || "",
          status: editingInvoice.status || "open",
        });
        setDeliveryEmailOverride(editingInvoice.delivery_email || "");
        // Fetch existing line items for editing
        base44.entities.InvoiceLineItem.filter({ invoice_id: editingInvoice.id }).then(items => {
          setExistingLineItems(items || []);
        });
      } else {
        const defaultProfile = primaryProfile;
        const defaultProfileAlias = defaultProfile?.payer_alias_id
          ? payerAliases.find(a => a.id === defaultProfile.payer_alias_id)
          : null;
        const defaultTerms = defaultProfile?.pay_terms
          || payTermsStringFromDays(defaultProfileAlias?.payment_terms_days)
          || null;
        const defaultDue = calcDueDate(defaultDate, defaultTerms);
        // Billing Start Date source priority: the primary active profile's
        // start_date, else the first active profile that has a start_date, else
        // the resident move-in date — but never fall back to move-in date when
        // any active profile already supplies a start_date.
        const primaryStartProfile = profiles?.find(p => p.is_primary && p.billing_active && p.start_date);
        const firstStartProfile = profiles?.find(p => p.billing_active && p.start_date);
        const defaultBillingStartDate =
          primaryStartProfile?.start_date
          || firstStartProfile?.start_date
          || resident?.move_in_date
          || "";
        setForm({
          billing_profile_id: defaultProfile?.id || "",
          billing_start_date: defaultBillingStartDate,
          date: defaultDate,
          due_date: defaultDue,
          period_start: "",
          period_end: "",
          terms: defaultTerms,
          notes: "",
          status: "open",
        });
        setLines([emptyLine()]);
        setExistingLineItems([]);
      }
    }
  }, [open, editingInvoice]);

  // Late-loading autofill: when the dialog is open in create mode and
  // primaryProfile becomes available after profiles finish loading, fill
  // billing_profile_id only if the user hasn't already picked one. Never
  // overwrite a user selection or anything else on the form.
  useEffect(() => {
    if (!open) return;
    if (!primaryProfile) return;
    setForm(prev => prev.billing_profile_id
      ? prev
      : { ...prev, billing_profile_id: primaryProfile.id });
  }, [open, primaryProfile]);

  // Auto-compute due date when invoice date or terms change
  function handleTermsChange(val) {
    setForm(f => ({ ...f, terms: val, due_date: calcDueDate(f.date, val) }));
  }
  function handleDateChange(val) {
    setForm(f => ({ ...f, date: val, due_date: calcDueDate(val, f.terms) }));
  }

  const setLine = (idx, field, val) => {
    const updated = lines.map((l, i) => {
      if (i !== idx) return l;
      const newL = { ...l, [field]: val };
      if (field === "quantity" || field === "unit_price") {
        const q = parseFloat(field === "quantity" ? val : newL.quantity) || 0;
        const u = parseFloat(field === "unit_price" ? val : newL.unit_price) || 0;
        newL.amount = (q * u).toFixed(2);
      }
      return newL;
    });
    setLines(updated);
  };

  const setExistingLine = (idx, field, val) => {
    const updated = existingLineItems.map((l, i) => {
      if (i !== idx) return l;
      const newL = { ...l, [field]: val };
      if (field === "quantity" || field === "unit_price") {
        const q = parseFloat(field === "quantity" ? val : newL.quantity) || 0;
        const u = parseFloat(field === "unit_price" ? val : newL.unit_price) || 0;
        newL.amount = (q * u).toFixed(2);
      }
      return newL;
    });
    setExistingLineItems(updated);
  };

  const total = lines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
  const existingTotal = existingLineItems.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);

  // ── Billing period gate ──────────────────────────────────────────────────
  // period_start/period_end are REQUIRED on any non-void invoice: without them
  // an invoice cannot be grouped, aged, or matched to a remittance line. The DB
  // enforces the same rule on insert (trigger invoice_import_integrity); this
  // catches it first so the operator never sees a raw Postgres error.
  // Existing period-less invoices still LOAD fine — the gate is on save only.
  const periodCheck = validateInvoicePeriod({
    period_start: form.period_start,
    period_end: form.period_end,
    status: form.status,
  });

  // ── PNI advisory ─────────────────────────────────────────────────────────
  // Scans the line items being edited (create → `lines`, edit → the existing
  // grid) plus the notes. ADVISORY ONLY — never gates the save.
  const pniScan = detectPniCategory({
    description: form.notes,
    lines: editingInvoice ? existingLineItems : lines,
  });
  const showPniNotice = pniScan.matched && !pniNoticeDismissed;

  // Hand the charge to the resident's PNI tab, prefilled with the matched
  // amount / invoice date / description. Discards any reserved draft number on
  // the way out so no orphan invoice is left behind.
  async function handleRecordAsPni() {
    const url = pniPurchaseHandoffUrl(residentId, {
      amount: pniScan.amount > 0 ? pniScan.amount : (editingInvoice ? existingTotal : total),
      date: form.date,
      description: pniScan.description,
    });
    await handleDiscard();
    navigate(url);
  }

  // Claim an invoice number atomically when user is ready to save
  async function claimNumber() {
    if (claimedDraft) return claimedDraft; // already claimed

    // Resolve facility_id from assignment chain — NEVER from resident.llc_id
    // Re-fetch the active assignment fresh to avoid stale resident prop (e.g. post-transfer)
    let facilityId = resident?.assigned_facility_id;
    if (!facilityId) {
      // Try to resolve from active assignment directly
      const assignments = await base44.entities.Assignment.filter({ resident_id: residentId, status: 'active' });
      console.log(`[InvoiceFormDialog] assigned_facility_id missing on resident — queried ${assignments.length} active assignment(s)`);
      if (assignments.length > 0) {
        const asgn = assignments[0];
        const beds = await base44.entities.Bed.filter({ id: asgn.bed_id });
        if (beds.length > 0) {
          const rooms = await base44.entities.Room.filter({ id: beds[0].room_id });
          if (rooms.length > 0) facilityId = rooms[0].facility_id;
        }
        console.log(`[InvoiceFormDialog] Resolved facility_id=${facilityId} from assignment chain`);
      }
    }
    console.log(`[InvoiceFormDialog] claimNumber — facility_id=${facilityId} resident.assigned_facility_id=${resident?.assigned_facility_id}`);

    if (!facilityId) {
      throw new Error("Cannot create invoice: no facility assignment found for this resident. Please ensure the resident has an active bed assignment.");
    }

    // HARD BLOCK: payer_alias_id is required
    if (!payer_alias_id) {
      throw new Error("A valid payer must be selected before creating this invoice. Please ensure the billing profile has a matching PayerAlias record.");
    }

    const resolvedCustomerId = customer_id;
    if (!resolvedCustomerId) {
      throw new Error("No AccountingCustomer found for this payer. Please link the billing profile to a payer alias with a matching customer.");
    }

    setClaiming(true);
    // facility_id is the source of truth for LLC derivation (assignment → facility → llc_id)
    // claimInvoiceNumber resolves LLC from facility_id server-side; never use resident.llc_id
    const res = await base44.functions.invoke("claimInvoiceNumber", {
      facility_id: facilityId,
      customer_id: resolvedCustomerId,
      date: form.date,
      resident_id: residentId,
      billing_profile_id: form.billing_profile_id || undefined,
      payer_alias_id: payer_alias_id || undefined,
      period_start: form.period_start || undefined,
      period_end: form.period_end || undefined,
    });
    setClaiming(false);
    const draft = { id: res.data.id, invoice_number: res.data.invoice_number };
    setClaimedDraft(draft);
    return draft;
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Defensive re-check — the Save button is already disabled without a
      // period, but never let a save reach the DB trigger and come back as raw
      // Postgres text.
      const period = validateInvoicePeriod({
        period_start: form.period_start,
        period_end: form.period_end,
        status: form.status,
      });
      if (!period.valid) throw new Error(period.message);

      const user = await resolveCurrentActor(base44);
      const now = new Date().toISOString();

      if (editingInvoice) {
        // Editing — update fields and sync line items
        // Update/delete existing line items
        for (const item of existingLineItems) {
          if (item.id) {
            // Update existing
            await base44.entities.InvoiceLineItem.update(item.id, {
              description: item.description,
              quantity: item.quantity,
              unit_price: item.unit_price,
              amount: item.amount,
            });
          }
        }

        // Delete line-item rows the user removed from the grid, BEFORE the header
        // update, so existingTotal (sum of the surviving rows) matches what's
        // actually persisted for this invoice.
        for (const removedId of removedLineItemIds) {
          await base44.entities.InvoiceLineItem.delete(removedId);
        }

        // Upload any newly-added attachments under the existing invoice id and
        // append them to the invoice's attachment_urls (preserving existing).
        const newAttachmentUrls = attachments.length ? await uploadInvoiceAttachments(editingInvoice.id) : [];

        // Facility re-attribution (legacy invoices only). Only touch facility_id /
        // llc_id / correction_note when the accountant actually picked a different
        // facility. llc_id ALWAYS follows the selected facility (never typed).
        let facilityFields = {};
        if (facilityEditable && facilityChanged && selectedFacility) {
          const stamp = format(new Date(), "yyyy-MM-dd");
          const correctionLine =
            `Facility re-attributed to #${selectedFacility.home_number} ${selectedFacility.name} ` +
            `via invoice editor by ${actorName(user)} on ${stamp}.`;
          const mergedCorrectionNote = editingInvoice.correction_note
            ? `${editingInvoice.correction_note} | ${correctionLine}`
            : correctionLine;
          facilityFields = {
            facility_id: selectedFacility.id,
            llc_id: selectedFacility.llc_id,
            correction_note: mergedCorrectionNote,
          };
        }

        // Only recompute stored totals when the invoice actually has line items.
        // Legacy-imported invoices with ZERO line items (257 of them, ~$923K)
        // would otherwise have subtotal/total/balance silently zeroed by the
        // line-item recompute below. When there are no line items, OMIT these
        // three keys entirely so the stored values are preserved untouched.
        const hasLineItems = existingLineItems.length > 0;

        // Balance is ALWAYS recomputed from scratch (canonical), never delta-patched.
        //   balance = round(total - amount_paid - credits_applied - write_offs_applied, 2)
        // Editing the total on an invoice that already has payments/credits/write-offs
        // therefore keeps every prior application in the math — the old delta rule
        // (oldBalance + (newTotal - oldTotal)) ignored amount_paid/credits and stranded
        // them (a paid $4,500 invoice edited to $4,000 wrongly showed ~$5 instead of a
        // -$500 credit). recomputeInvoiceBalance derives balance + status in one place.
        const oldTotal = parseFloat(editingInvoice.total) || 0;
        const oldBalance = parseFloat(editingInvoice.balance) || 0;
        const { balance: recomputedBalance, status: recomputedStatus } =
          recomputeInvoiceBalance({ ...editingInvoice, total: existingTotal });

        // Legacy-zero-line-item invoices keep their stored balance/status untouched
        // (their totals are omitted below). For line-item invoices, honor an explicit
        // 'draft' selection; otherwise use the canonically-derived status.
        const newBalance = hasLineItems ? recomputedBalance : oldBalance;
        const resolvedStatus = hasLineItems
          ? (form.status === "draft" ? "draft" : recomputedStatus)
          : form.status;

        const totalsFields = hasLineItems
          ? {
              subtotal: existingTotal,
              total: existingTotal,
              balance: newBalance,
            }
          : {};

        // When the payer/profile changes, re-derive the delivery email through
        // resolveBillingRecipient (alias.invoice_email → billing contact →
        // payer_email) — same precedence as create mode — unless the operator
        // has typed an explicit override. Keeps the delivery target in step
        // with the payer chip and statements.
        const selectedProfileForEdit = profiles?.find(p => p.id === form.billing_profile_id);
        const editAlias = payer_alias_id ? payerAliases?.find(a => a.id === payer_alias_id) : null;
        const editCustomer = editAlias ? customers?.find(c => c.canonical_key === editAlias.canonical) : null;
        const editDeliveryEmail =
          deliveryEmailOverride ||
          resolveBillingRecipient(selectedProfileForEdit, editAlias).email ||
          editCustomer?.contact_email ||
          null;

        const updated = await base44.entities.AccountingInvoice.update(editingInvoice.id, {
          attachment_urls: newAttachmentUrls.length
            ? [...(editingInvoice.attachment_urls || []), ...newAttachmentUrls]
            : undefined,
          billing_profile_id: form.billing_profile_id,
          date: form.date,
          due_date: form.due_date || undefined,
          period_start: form.period_start || undefined,
          period_end: form.period_end || undefined,
          terms: form.terms,
          notes: form.notes || undefined,
          status: resolvedStatus,
          // On a profile change the payer ALWAYS follows the new profile — never
          // keep the stale alias (save is gated on a resolvable payer below).
          // On an unchanged profile, preserve the existing alias as before.
          payer_alias_id: profileChanged
            ? (payer_alias_id || undefined)
            : (payer_alias_id || editingInvoice.payer_alias_id || undefined),
          // Re-derived email when available; clear a stale email if the payer
          // changed and the new profile supplies none; otherwise leave untouched.
          delivery_email: editDeliveryEmail || (profileChanged ? null : undefined),
          ...totalsFields,
          ...facilityFields,
          last_edited_by_email: user?.email,
          last_edited_at: now,
        });
        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: updated?.id,
          action: "edited",
          notes: `Edited invoice ${editingInvoice.number} — total $${existingTotal.toFixed(2)}`,
          performed_by: displayActor(user),
          // Record old/new total, balance, status, and period so date-only edits
          // (which change nothing else) remain traceable in the audit trail.
          field_changes: JSON.stringify({
            total: { old: oldTotal, new: hasLineItems ? existingTotal : oldTotal },
            balance: { old: oldBalance, new: newBalance },
            status: { old: editingInvoice.status, new: resolvedStatus },
            period_start: { old: editingInvoice.period_start || null, new: form.period_start || null },
            period_end: { old: editingInvoice.period_end || null, new: form.period_end || null },
            billing_profile_id: { old: editingInvoice.billing_profile_id || null, new: form.billing_profile_id || null },
            payer_alias_id: { old: editingInvoice.payer_alias_id || null, new: (profileChanged ? payer_alias_id : (payer_alias_id || editingInvoice.payer_alias_id)) || null },
          }),
        });
      } else {
        // Kaiser LOA soft-warning check (already confirmed via dialog before reaching here)
        // saveMutation is called either normally OR with kaiserOverrideConfirmed=true
        // The dialog intercept happens in handleSaveClick below.

        // New invoice — claim number atomically first
        const draft = await claimNumber();

        // Resolve delivery email: override → resolveBillingRecipient
        // (alias.invoice_email → billing contact → payer_email) → customer fallback
        const alias = payer_alias_id ? (await base44.entities.PayerAlias.filter({ id: payer_alias_id }))?.[0] : null;
        const customer = customer_id ? (await base44.entities.AccountingCustomer.filter({ id: customer_id }))?.[0] : null;

        const selectedProfile = profiles?.find(p => p.id === form.billing_profile_id);
        const resolvedDeliveryEmail =
          deliveryEmailOverride ||
          resolveBillingRecipient(selectedProfile, alias).email ||
          customer?.contact_email ||
          null;

        // Available funds (manual path). Read-only probe first — this ONLY
        // changes behavior when the resident actually has ELIGIBLE funds. The
        // pool is LLC-scoped to this invoice: cross-LLC deposits are excluded
        // (they go through the intercompany transfer flow, never direct apply).
        const draftFull = (await base44.entities.AccountingInvoice.filter({ id: draft.id }))?.[0];
        const invoiceLlcId = draftFull?.llc_id || null;
        const funds = await getAvailableFunds({ base44, residentId, invoiceLlcId });
        const hasFunds = funds.total > 0.005;

        // Determine delivery_status and scheduled_send_at. When funds exist we
        // DEFER the decision (not_sent) and re-decide after auto-apply, so a
        // fully-covered invoice is never queued for delivery.
        const decideDelivery = () => {
          if (alias?.requires_manual_portal_upload) {
            return { deliveryStatus: "portal_required", scheduledSendAt: null };
          }
          if (resolvedDeliveryEmail) {
            return { deliveryStatus: "queued", scheduledSendAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
          }
          return { deliveryStatus: "not_sent", scheduledSendAt: null };
        };
        const { deliveryStatus, scheduledSendAt } = hasFunds
          ? { deliveryStatus: "not_sent", scheduledSendAt: null }
          : decideDelivery();

        // Upload attachments now that the draft invoice id exists.
        const createAttachmentUrls = attachments.length ? await uploadInvoiceAttachments(draft.id) : [];

        // Promote draft to open with full details
        await base44.entities.AccountingInvoice.update(draft.id, {
          attachment_urls: createAttachmentUrls.length ? createAttachmentUrls : undefined,
          billing_profile_id: form.billing_profile_id || undefined,
          date: form.date,
          due_date: form.due_date || undefined,
          period_start: form.period_start || undefined,
          period_end: form.period_end || undefined,
          terms: form.terms,
          notes: form.notes || undefined,
          status: "open",
          payer_alias_id: payer_alias_id || undefined,
          subtotal: total,
          total,
          balance: total,
          invoice_type: "standard",
          last_edited_by_email: user?.email,
          last_edited_at: now,
          delivery_email: resolvedDeliveryEmail || undefined,
          delivery_status: deliveryStatus,
          scheduled_send_at: scheduledSendAt,
        });

        // Create line items
        for (const line of lines) {
          if (line.description && parseFloat(line.amount)) {
            await base44.entities.InvoiceLineItem.create({
              invoice_id: draft.id,
              resident_id: residentId,
              description: line.description,
              charge_type: line.charge_type,
              quantity: parseFloat(line.quantity) || 1,
              unit_price: parseFloat(line.unit_price) || 0,
              amount: parseFloat(line.amount) || 0,
              period_start: form.period_start || undefined,
              period_end: form.period_end || undefined,
            });
          }
        }

        // Eligible funds are NO LONGER applied silently. If any exist, stash the
        // created invoice + eligible pool + the deferred delivery decision so the
        // operator can confirm/skip in ApplyFundsConfirmDialog. The apply + final
        // delivery decision run in that dialog's handlers (see handleApplyFunds /
        // handleSkipFunds), never here. With no funds this is a no-op and delivery
        // was already decided above.
        let fundsToConfirm = null;
        if (hasFunds) {
          const created = (await base44.entities.AccountingInvoice.filter({ id: draft.id }))?.[0];
          if (created) {
            fundsToConfirm = {
              invoice: created,
              credits: funds.credits,
              heldPayments: funds.heldPayments,
              // The delivery decision to run once the dialog resolves (skip, or a
              // partial apply that leaves a balance). Deferred until then.
              deliveryDecision: decideDelivery(),
            };
          }
        }

        // If Kaiser LOA override: log audit trail and increment invoices_generated
        const selectedProfileForAudit = profiles?.find(p => p.id === form.billing_profile_id);
        const selectedAliasForAudit = payer_alias_id ? payerAliases?.find(a => a.id === payer_alias_id) : null;
        const isKaiserOverride = selectedAliasForAudit?.canonical === 'kaiser'
          && (selectedProfileForAudit?.invoices_generated ?? 0) >= (selectedProfileForAudit?.max_invoices ?? selectedAliasForAudit?.max_invoices ?? 2);

        if (isKaiserOverride) {
          const newCount = (selectedProfileForAudit?.invoices_generated ?? 0) + 1;
          await base44.entities.BillingProfile.update(selectedProfileForAudit.id, { invoices_generated: newCount });
          await logBillingAudit({
            resident_id: residentId,
            entity_type: "Invoice",
            entity_id: draft.id,
            action: "kaiser_loa_override",
            notes: `Manual invoice override — LOA limit exceeded. Generated by ${actorName(user)} on ${new Date().toLocaleDateString()}. Invoice ${draft.invoice_number} — total $${total.toFixed(2)}`,
            performed_by: displayActor(user),
          });
        }

        await logBillingAudit({
          resident_id: residentId,
          entity_type: "Invoice",
          entity_id: draft.id,
          action: "created",
          notes: `Created invoice ${draft.invoice_number} — total $${total.toFixed(2)}`,
          performed_by: displayActor(user),
        });

        // If eligible funds exist, hand off to the confirmation dialog instead of
        // completing here. The main form stays open behind it; the dialog's
        // handlers finish delivery + close everything.
        if (fundsToConfirm) {
          setApplyFundsPending(fundsToConfirm);
          return { awaitingFunds: true };
        }
      }
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      // Funds-confirmation handoff: the invoice exists and ApplyFundsConfirmDialog
      // is now showing on top of the form. Do NOT close/reset — its handlers own
      // the rest of the flow.
      if (result?.awaitingFunds) return;
      setClaimedDraft(null);
      toast({ title: editingInvoice ? "Invoice updated" : "Invoice created" });
      onOpenChange(false);
    },
    onError: (err) => {
      setClaiming(false);
      // Prefer the server's error body over the generic Axios "status code 400"
      // message, and translate the DB period trigger into plain English.
      toast({ title: "Invoice Error", description: friendlyInvoiceSaveError(err), variant: "destructive" });
    },
  });

  const saveAndResendMutation = useMutation({
    mutationFn: async () => {
      // First save the invoice changes
      await saveMutation.mutateAsync();
      // Then resend immediately
      const user = await resolveCurrentActor(base44);
      const resendRes = await base44.functions.invoke('resendInvoice', {
        invoice_id: editingInvoice.id,
        sendNow: true,
      });
      // The invoice was saved. If the repeat-send guard refused the resend of an
      // already-emailed invoice (409, no confirm_resend from here), that is not a
      // save error — report it plainly and stop, without throwing.
      if (resendRes.data?.code === 'already_sent') {
        return { savedOnly: true, message: resendRes.data?.error || 'Already emailed — not sent again.' };
      }
      if (!resendRes.data?.success && resendRes.data?.error) {
        throw new Error(resendRes.data.error);
      }
      await logBillingAudit({
        resident_id: residentId,
        entity_type: 'Invoice',
        entity_id: editingInvoice.id,
        action: 'resent',
        notes: `Invoice resent via Save & Resend at ${new Date().toLocaleString()}`,
        performed_by: displayActor(user),
      });
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      if (result?.savedOnly) {
        toast({ title: 'Invoice saved', description: result.message });
      } else {
        toast({ title: 'Invoice saved and resent' });
      }
      onOpenChange(false);
    },
    onError: (err) => {
      toast({ title: 'Resend Error', description: friendlyInvoiceSaveError(err), variant: 'destructive' });
    },
  });

  // Kaiser soft-warning interceptor — check before saving
  async function handleSaveClick() {
    if (!editingInvoice) {
      const selectedProfile = profiles?.find(p => p.id === form.billing_profile_id);
      const selectedAlias = payer_alias_id ? payerAliases?.find(a => a.id === payer_alias_id) : null;
      const isKaiser = selectedAlias?.canonical === 'kaiser';
      const maxInv = selectedProfile?.max_invoices ?? selectedAlias?.max_invoices ?? 2;
      const alreadyGen = selectedProfile?.invoices_generated ?? 0;
      if (isKaiser && alreadyGen >= maxInv) {
        setKaiserOverrideDialog(true);
        return;
      }
    }
    saveMutation.mutate();
  }

  async function handleDiscard() {
    if (claimedDraft) {
      // Delete the orphan draft
      await base44.entities.AccountingInvoice.delete(claimedDraft.id);
      setClaimedDraft(null);
    }
    onOpenChange(false);
  }

  // Close out the apply-funds flow: clear pending state, refresh, and close the
  // (still-open) form. onOpenChange is the parent setter, so it does NOT trigger
  // the form's onOpenChange→handleDiscard path — the invoice is preserved.
  function finishFundsFlow() {
    setApplyFundsPending(null);
    setApplyingFunds(false);
    setClaimedDraft(null);
    qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
    toast({ title: "Invoice created" });
    onOpenChange(false);
  }

  // Apply Selected — apply only the operator-checked funds (FIFO within the
  // selection, credits before cash), then finish the delivery decision: fully
  // covered → paid & out of the send queue; otherwise run the deferred decision.
  async function handleApplyFunds(selectedIds) {
    const pending = applyFundsPending;
    if (!pending) return;
    setApplyingFunds(true);
    try {
      const user = await resolveCurrentActor(base44);
      let newBalance = pending.invoice.balance || 0;
      if (selectedIds && selectedIds.length > 0) {
        const res = await autoApplyFundsToInvoice({
          base44,
          invoice: pending.invoice,
          residentId,
          user,
          funds: { credits: pending.credits, heldPayments: pending.heldPayments },
          selectedIds,
        });
        newBalance = res.newBalance;
      }
      if (newBalance <= 0.005) {
        // Fully covered — paid and never queued.
        await base44.entities.AccountingInvoice.update(pending.invoice.id, {
          status: "paid",
          delivery_status: "not_sent",
          scheduled_send_at: null,
        });
      } else {
        // Partly covered (or nothing selected) — run the deferred delivery decision.
        await base44.entities.AccountingInvoice.update(pending.invoice.id, {
          delivery_status: pending.deliveryDecision.deliveryStatus,
          scheduled_send_at: pending.deliveryDecision.scheduledSendAt,
        });
      }
      finishFundsFlow();
    } catch (err) {
      setApplyingFunds(false);
      toast({ title: "Apply Error", description: err.message, variant: "destructive" });
    }
  }

  // Skip / dismiss — leave every fund unapplied and run the delivery decision on
  // the full balance (delivery was deferred to not_sent while funds existed).
  async function handleSkipFunds() {
    const pending = applyFundsPending;
    if (!pending) return;
    setApplyingFunds(true);
    try {
      await base44.entities.AccountingInvoice.update(pending.invoice.id, {
        delivery_status: pending.deliveryDecision.deliveryStatus,
        scheduled_send_at: pending.deliveryDecision.scheduledSendAt,
      });
      finishFundsFlow();
    } catch (err) {
      setApplyingFunds(false);
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  }

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleDiscard(); else onOpenChange(v); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editingInvoice ? "Edit Invoice" : "Generate Invoice"}</DialogTitle>
        </DialogHeader>

        {editingInvoice?.is_legacy_import && (
          <div className="flex items-start gap-2 p-3 bg-blue-50 border border-blue-200 rounded-md text-sm text-blue-900">
            <span className="shrink-0" aria-hidden="true">📋</span>
            <div>
              <p>{legacyBannerSentence}</p>
              {editingInvoice.legacy_import_notes && (
                <p className="text-xs mt-0.5 text-blue-800">Notes: {editingInvoice.legacy_import_notes}</p>
              )}
            </div>
          </div>
        )}

        <div className="space-y-4">
          {/* Invoice number display (new invoices) */}
          {!editingInvoice && claimedDraft && (
            <div className="flex items-center gap-2 p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-sm">
              <span className="text-emerald-700 font-medium">Invoice # reserved:</span>
              <span className="font-mono font-bold text-emerald-800">{claimedDraft.invoice_number}</span>
            </div>
          )}

          {/* No facility assignment warning */}
          {!editingInvoice && !resident?.assigned_facility_id && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 font-medium">
              ⚠ Cannot create invoice: resident has no active facility assignment. Please assign the resident to a bed first.
            </div>
          )}

          {/* Billing Profile + Status */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Billing Profile</Label>
              <Select value={form.billing_profile_id} onValueChange={v => {
                const chosen = profiles?.find(p => p.id === v);
                setForm(f => ({
                  ...f,
                  billing_profile_id: v,
                  // Follow the selected profile's start_date; leave the date
                  // unchanged if the chosen profile doesn't supply one.
                  billing_start_date: chosen?.start_date || f.billing_start_date,
                }));
              }}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select profile..." /></SelectTrigger>
                <SelectContent>
                   {profileOptions.map(p => (
                     <SelectItem key={p.id} value={p.id}>
                       {p.payer_name}{p.status && p.status !== "active" ? " (inactive)" : ""}
                     </SelectItem>
                   ))}
                </SelectContent>
              </Select>
              {form.billing_profile_id && !payer_alias_id && (
                <p className="text-xs text-red-600 mt-1 font-medium">
                  ⚠ No payer alias found for "{profiles?.find(p => p.id === form.billing_profile_id)?.payer_name}". A matching PayerAlias record is required before this invoice can be {editingInvoice ? "saved" : "created"}.
                </p>
              )}
              {profileChanged && hasAppliedMoney && (
                <p className="text-xs text-amber-700 mt-1 font-medium flex items-start gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>This invoice has payments/credits applied — confirm they belong to the new payer.</span>
                </p>
              )}
            </div>
            {editingInvoice && (
              <div>
                <Label>Status</Label>
                <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">Draft</SelectItem>
                    <SelectItem value="open">Open</SelectItem>
                    <SelectItem value="paid">Paid</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {/* Facility / LLC attribution (edit mode only) */}
          {editingInvoice && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Facility</Label>
                {facilityEditable ? (
                  <>
                    <Select value={facilityId} onValueChange={(v) => { setFacilityId(v); setLlcChangeConfirmed(false); }}>
                      <SelectTrigger className="mt-1"><SelectValue placeholder="Select facility…" /></SelectTrigger>
                      <SelectContent>
                        {facilityOptions.map(f => (
                          <SelectItem key={f.id} value={f.id}>
                            #{f.home_number} {f.name}
                            {f.id === editingInvoice.facility_id ? " · current" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Legacy-imported invoice — re-attribute to the facility this period actually belongs to.
                    </p>
                  </>
                ) : (
                  <>
                    <div className="mt-1 h-9 flex items-center px-3 rounded-md border border-input bg-muted/50 text-sm">
                      {currentFacilityLabel}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Facility follows the resident's assignment and can't be edited here.
                    </p>
                  </>
                )}
              </div>
              <div>
                <Label>LLC</Label>
                <div className="mt-1 h-9 flex items-center px-3 rounded-md border border-input bg-muted/50 text-sm font-mono">
                  {facilityEditable
                    ? (selectedLlcId
                        ? selectedLlcId
                        : <span className="text-red-600 font-sans">no LLC on facility</span>)
                    : (editingInvoice.llc_id || "—")}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {facilityEditable ? "Auto-derived from the selected facility." : "Derived from the invoice's facility."}
                </p>
              </div>
            </div>
          )}

          {/* Cross-LLC re-attribution warning + confirmation (legacy only) */}
          {crossLlcMove && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900 space-y-2">
              <p className="font-medium">
                ⚠ This moves the invoice from {llcLabel(editingInvoice.llc_id)} to {llcLabel(selectedLlcId)}.
                That shifts revenue between legal entities. Confirm this is correct.
              </p>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <Checkbox checked={llcChangeConfirmed} onCheckedChange={(v) => setLlcChangeConfirmed(v === true)} />
                <span>I understand this changes the LLC</span>
              </label>
            </div>
          )}

          {/* Dates */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <Label>Invoice Date *</Label>
              <ValidatedDateInput value={form.date} onChange={e => handleDateChange(e.target.value)} className="mt-1" validate={validateInvoiceDate} />
            </div>
            <div>
              <Label>Due Date</Label>
              <ValidatedDateInput value={form.due_date} onChange={e => setForm({ ...form, due_date: e.target.value })} className="mt-1" validate={validateInvoiceDate} />
              <p className="text-xs text-muted-foreground mt-0.5">Auto-set by terms</p>
            </div>
            <div>
              <Label>Billing Start Date</Label>
              <ValidatedDateInput value={form.billing_start_date} onChange={e => setForm({ ...form, billing_start_date: e.target.value })} className="mt-1" validate={validateInvoiceDate} />
              <p className="text-xs text-muted-foreground mt-0.5">Separate from move-in date</p>
            </div>
            <div>
              <Label>Terms</Label>
              <Select value={form.terms} onValueChange={handleTermsChange}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="due_on_receipt">Due on Receipt</SelectItem>
                  <SelectItem value="net_15">Net 15</SelectItem>
                  <SelectItem value="net_30">Net 30</SelectItem>
                  <SelectItem value="net_45">Net 45</SelectItem>
                  <SelectItem value="net_60">Net 60</SelectItem>
                  <SelectItem value="net_90">Net 90</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Period — required on every non-void invoice (see periodCheck) */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Period Start {!periodCheck.exempt && <span className="text-red-500">*</span>}</Label>
              <ValidatedDateInput value={form.period_start} onChange={e => { setPeriodTouched(true); setForm({ ...form, period_start: e.target.value }); }} className="mt-1" validate={validateInvoiceDate} />
              {periodCheck.periodStartError && (
                <p className={`text-xs mt-1 flex items-start gap-1 ${periodTouched ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
                  {periodTouched && <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                  <span>{periodCheck.periodStartError}</span>
                </p>
              )}
            </div>
            <div>
              <Label>Period End {!periodCheck.exempt && <span className="text-red-500">*</span>}</Label>
              <ValidatedDateInput value={form.period_end} onChange={e => { setPeriodTouched(true); setForm({ ...form, period_end: e.target.value }); }} className="mt-1" validate={validateInvoiceDate} />
              {periodCheck.periodEndError && (
                <p className={`text-xs mt-1 flex items-start gap-1 ${periodTouched ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
                  {periodTouched && <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                  <span>{periodCheck.periodEndError}</span>
                </p>
              )}
            </div>
          </div>

          {/* Line items for editing */}
          {editingInvoice && (
            <div className="border rounded-lg p-3 space-y-2">
              <p className="text-sm font-semibold">Line Items</p>
              {existingLineItems.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No line items</p>
              ) : (
                <>
                  {existingLineItems.map((line, idx) => (
                    <div key={line.id} className="space-y-2 pb-3 border-b last:border-b-0 last:pb-0">
                      <div className="flex gap-2">
                        <div className="flex-1">
                          {idx === 0 && <Label className="text-xs">Description</Label>}
                          <Input
                            placeholder="Description"
                            value={line.description || ""}
                            onChange={e => setExistingLine(idx, "description", e.target.value)}
                            className="mt-1"
                          />
                        </div>
                        <div className="flex items-end">
                          <Button 
                            variant="ghost" 
                            size="icon" 
                            className="h-9 w-9 text-destructive"
                            onClick={() => {
                              const removed = existingLineItems[idx];
                              if (removed?.id) setRemovedLineItemIds(prev => [...prev, removed.id]);
                              setExistingLineItems(existingLineItems.filter((_, i) => i !== idx));
                            }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="grid grid-cols-4 gap-2">
                        <div>
                          <Label className="text-xs">Qty</Label>
                          <Input
                            type="number"
                            min="1"
                            value={line.quantity || 1}
                            onChange={e => setExistingLine(idx, "quantity", parseFloat(e.target.value) || 1)}
                            className="mt-1"
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Unit Price</Label>
                          <Input 
                            type="number" 
                            placeholder="0.00" 
                            value={line.unit_price || ""}
                            onChange={e => setExistingLine(idx, "unit_price", parseFloat(e.target.value) || 0)}
                            className="mt-1" 
                          />
                        </div>
                        <div>
                          <Label className="text-xs">Amount</Label>
                          <div className="mt-1 h-9 flex items-center px-3 rounded-md border border-input bg-muted/50 text-sm font-medium">
                            ${parseFloat(line.amount || 0).toFixed(2)}
                          </div>
                        </div>
                        <div />
                      </div>
                    </div>
                  ))}
                  <div className="flex justify-end pt-2 border-t">
                    <p className="text-sm font-bold">Total: ${existingTotal.toFixed(2)}</p>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Line items (only on create) */}
          {!editingInvoice && (
            <div className="border rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between mb-1">
                <p className="text-sm font-semibold">Line Items</p>
                <Button size="sm" variant="outline" onClick={() => setLines([...lines, emptyLine()])}>
                  <Plus className="w-3.5 h-3.5 mr-1" />Add Line
                </Button>
              </div>
              {lines.map((line, idx) => (
                <div key={idx} className="space-y-2 pb-3 border-b last:border-b-0 last:pb-0">
                  <div className="flex gap-2">
                    <div className="flex-1">
                      {idx === 0 && <Label className="text-xs">Description</Label>}
                      <Input
                        placeholder="Description"
                        value={line.description}
                        onChange={e => setLine(idx, "description", e.target.value)}
                        className="mt-1"
                      />
                    </div>
                    {lines.length > 1 && (
                      <div className="flex items-end">
                        <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive" onClick={() => setLines(lines.filter((_, i) => i !== idx))}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    <div>
                      <Label className="text-xs">Type</Label>
                      <Select value={line.charge_type} onValueChange={v => setLine(idx, "charge_type", v)}>
                        <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {CHARGE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-xs">Qty</Label>
                      <Input
                        type="number"
                        min="1"
                        value={line.quantity}
                        onChange={e => setLine(idx, "quantity", e.target.value)}
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Unit Price</Label>
                      <Input type="number" placeholder="0.00" value={line.unit_price} onChange={e => setLine(idx, "unit_price", e.target.value)} className="mt-1" />
                    </div>
                    <div>
                      <Label className="text-xs">Amount</Label>
                      <div className="mt-1 h-9 flex items-center px-3 rounded-md border border-input bg-muted/50 text-sm font-medium">
                        ${parseFloat(line.amount || 0).toFixed(2)}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              <div className="flex justify-end pt-2 border-t">
                <p className="text-sm font-bold">Total: ${total.toFixed(2)}</p>
              </div>
            </div>
          )}

          {/* Attachments */}
          <div>
            <Label className="flex items-center gap-1.5"><Paperclip className="w-3.5 h-3.5" />Attachments <span className="text-muted-foreground font-normal">(receipts, PDFs)</span></Label>
            <div className="mt-1 space-y-1.5">
              {attachments.map((a, i) => (
                <div key={i} className="flex items-center gap-2 text-xs bg-muted/50 rounded-md px-2 py-1.5">
                  <Paperclip className="w-3 h-3 text-muted-foreground shrink-0" />
                  {a.url ? (
                    <StorageLink value={a.url} className="flex-1 truncate text-primary hover:underline">{a.name}</StorageLink>
                  ) : (
                    <span className="flex-1 truncate text-foreground">{a.name}</span>
                  )}
                  <button onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))} className="text-muted-foreground hover:text-destructive">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
              <label className="flex items-center gap-2 cursor-pointer text-xs text-primary hover:underline w-fit">
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                {uploading ? "Uploading..." : "Add file"}
                <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" className="hidden" onChange={handleAttachmentUpload} disabled={uploading} />
              </label>
            </div>
          </div>

          {/* Delivery Email Override (new invoices only) */}
          {!editingInvoice && (
            <InvoiceDeliveryOverride
              value={deliveryEmailOverride}
              onChange={setDeliveryEmailOverride}
              resolvedDefault={
                !deliveryEmailOverride
                  ? resolveBillingRecipient(
                      profiles?.find(p => p.id === form.billing_profile_id),
                      payer_alias_id ? payerAliases?.find(a => a.id === payer_alias_id) : null,
                    ).email ||
                    (customer_id && customers?.find(c => c.id === customer_id)?.contact_email) ||
                    null
                  : null
              }
              label="Delivery Email Override"
            />
          )}

          {/* Billing Contact Preview */}
          {(() => {
            const selectedProfile = profiles?.find(p => p.id === form.billing_profile_id);
            const contactName = selectedProfile?.billing_contact_name;
            const contactEmail = selectedProfile?.billing_contact_email;
            if (!contactName) return null;
            return (
              <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                <span className="font-semibold">Billing Contact: </span>
                <span>{contactName}</span>
                {contactEmail && <span className="text-muted-foreground ml-1">— {contactEmail}</span>}
              </div>
            );
          })()}

          {/* Notes */}
          <div>
            <Label>Notes</Label>
            <textarea
              className="w-full mt-1 min-h-[60px] rounded-md border border-input bg-transparent px-3 py-2 text-sm resize-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              value={form.notes}
              onChange={e => setForm({ ...form, notes: e.target.value })}
              placeholder="Internal notes..."
            />
          </div>

          {/* Delivery Email Preview (new invoices only) — ALWAYS VISIBLE */}
          {!editingInvoice && (() => {
            const selectedProfile = profiles?.find(p => p.id === form.billing_profile_id);
            const alias = payer_alias_id ? payerAliases?.find(a => a.id === payer_alias_id) : null;
            const customer = customer_id ? customers?.find(c => c.id === customer_id) : null;
            
            // Resolve delivery email: override → resolveBillingRecipient
            // (alias.invoice_email → billing contact → payer_email) → customer
            let previewEmail = null;
            let emailSource = null;

            const recipient = resolveBillingRecipient(selectedProfile, alias);
            if (deliveryEmailOverride) {
              previewEmail = deliveryEmailOverride;
              emailSource = "override";
            } else if (recipient.email) {
              previewEmail = recipient.email;
              emailSource = recipient.source;
            } else if (customer?.contact_email) {
              previewEmail = customer.contact_email;
              emailSource = "customer";
            }
            
            if (previewEmail) {
              console.log(`[DeliveryPreview] Resolved email source: ${emailSource} → ${previewEmail}`);
            }

            // State A: No profile selected
            if (!form.billing_profile_id) {
              return (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-600">
                  <MailX className="w-4 h-4 shrink-0" />
                  <span>No billing profile selected — select a payer to determine delivery.</span>
                </div>
              );
            }

            // State B: Profile selected but no email
            if (!previewEmail) {
              console.log(`[DeliveryPreview] No email found for profile ${form.billing_profile_id}`);
              return (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                  <MailX className="w-4 h-4 shrink-0" />
                  <span><strong>No delivery email configured</strong> — this invoice will not be sent automatically.</span>
                </div>
              );
            }

            // State C: Email resolved
            return (
              <div className="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
                <Mail className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>Will send to: <strong>{previewEmail}</strong></span>
              </div>
            );
          })()}

          {/* PNI advisory — prompt, never a block. Sits directly above Save. */}
          {showPniNotice && (
            <PniCategoryNotice
              terms={pniScan.terms}
              onRecordPni={handleRecordAsPni}
              onDismiss={() => setPniNoticeDismissed(true)}
            />
          )}
          </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleDiscard} disabled={saveMutation.isPending}>
            {claimedDraft ? "Discard Draft" : "Cancel"}
          </Button>
          {editingInvoice && (
            <Button
              variant="outline"
              onClick={() => saveAndResendMutation.mutate()}
              disabled={
                !form.date ||
                !form.billing_profile_id ||
                saveAndResendMutation.isPending ||
                saveMutation.isPending ||
                claiming ||
                blockedByLlcConfirm ||
                // A non-void invoice must carry a billing period
                !periodCheck.valid ||
                // Changing to a profile without a resolvable payer alias is blocked
                (profileChanged && !payer_alias_id)
              }
              className="border-blue-300 text-blue-700 hover:bg-blue-50"
            >
              {saveAndResendMutation.isPending ? (
                <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Resending...</>
              ) : (
                <><Send className="w-3.5 h-3.5 mr-1.5" />Save & Resend</>
              )}
            </Button>
          )}
          <Button
            onClick={handleSaveClick}
            title={periodCheck.valid ? "" : periodCheck.message}
            disabled={
              !form.date ||
              !form.billing_profile_id ||
              saveMutation.isPending ||
              claiming ||
              // Block cross-LLC facility re-attribution until confirmed
              blockedByLlcConfirm ||
              // Block until the invoice carries a billing period (non-void only)
              !periodCheck.valid ||
              // Block if no payer alias resolved: on create for the chosen profile,
              // on edit only when the profile was actually changed (so date-only
              // edits of legacy invoices on payer-less profiles still save).
              (!editingInvoice && form.billing_profile_id && !payer_alias_id) ||
              (profileChanged && !payer_alias_id) ||
              // Block if no facility assignment (stale check — full validation happens in claimNumber)
              (!editingInvoice && !resident?.assigned_facility_id)
            }
          >
            {(saveMutation.isPending || claiming) ? (
              <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />{claiming ? "Reserving #..." : "Saving..."}</>
            ) : editingInvoice ? "Save Changes" : "Create Invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Kaiser LOA Override Confirmation */}
    <AlertDialog open={kaiserOverrideDialog} onOpenChange={setKaiserOverrideDialog}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-amber-700">
            <AlertTriangle className="w-5 h-5" />
            Kaiser LOA Limit Reached
          </AlertDialogTitle>
          <AlertDialogDescription className="text-foreground">
            This Kaiser profile has already reached its 2-invoice LOA limit. LOA extensions require case-by-case approval. Are you sure you want to generate an additional invoice?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-amber-600 hover:bg-amber-700 text-white"
            onClick={() => {
              setKaiserOverrideDialog(false);
              saveMutation.mutate();
            }}
          >
            Generate Anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {/* Apply-funds confirmation — replaces the old silent auto-apply */}
    <ApplyFundsConfirmDialog
      open={!!applyFundsPending}
      invoice={applyFundsPending?.invoice}
      credits={applyFundsPending?.credits || []}
      heldPayments={applyFundsPending?.heldPayments || []}
      payerAliases={payerAliases}
      applying={applyingFunds}
      onApply={handleApplyFunds}
      onSkip={handleSkipFunds}
    />
    </>
  );
}
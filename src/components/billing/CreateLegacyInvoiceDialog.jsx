import React, { useState, useMemo, useEffect, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/components/ui/use-toast";
import { format, addDays, parseISO } from "date-fns";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { CANONICAL_TO_BILLING_TYPE } from "@/lib/billingProfileDefaults";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { Paperclip, X, Plus, Trash2, AlertTriangle, FileText, Info } from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  detectPniCategory,
  validateInvoicePeriod,
  friendlyInvoiceSaveError,
  pniPurchaseHandoffUrl,
} from "@/lib/invoiceFormGuards";
import PniCategoryNotice from "@/components/billing/PniCategoryNotice";

const LINE_ITEM_TYPES = [
  { value: "room_and_board", label: "General Invoice" },
  { value: "transportation", label: "Transportation Fee" },
  { value: "prescription_copay", label: "Pharmacy / Prescription" },
  { value: "personal_incidental", label: "P&I (Personal & Incidental)", schemaType: "manual_charge" },
  { value: "staff_errand", label: "Staff Errand / Pickup", schemaType: "manual_charge" },
  { value: "medical_supplies", label: "Medical Supplies", schemaType: "manual_charge" },
  { value: "prescription_copay_alt", label: "Prescription Co-Pay", schemaType: "prescription_copay" },
  { value: "other", label: "Other Manual Charge" },
];

const LATE_FEE_TYPE = { value: "late_fee", label: "Late Fee", schemaType: "other" };

const STATUS_OPTIONS = [
  { value: "open", label: "Open" },
  { value: "paid", label: "Paid" },
  { value: "partial", label: "Partial" },
  { value: "void", label: "Void" },
  { value: "write_off", label: "Write-Off / Bad Debt" },
  { value: "credit_memo", label: "Credit Memoed" },
];

const PAYMENT_METHODS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH" },
  { value: "credit_card", label: "Credit Card" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

const WRITE_OFF_REASONS = [
  { value: "bad_debt_write_off", label: "Bad Debt" },
  { value: "billing_adjustment", label: "Billing Adjustment" },
  { value: "courtesy_credit", label: "Courtesy Credit" },
  { value: "manual_adjustment", label: "Manual Adjustment" },
  { value: "other", label: "Other" },
];

const CREDIT_MEMO_REASONS = [
  { value: "billing_adjustment", label: "Billing Adjustment" },
  { value: "courtesy_credit", label: "Courtesy Credit" },
  { value: "overpayment", label: "Overpayment" },
  { value: "manual_adjustment", label: "Manual Adjustment" },
  { value: "other", label: "Other" },
];

function emptyLine() {
  return { type: "room_and_board", description: "", amount: "" };
}

function emptyPayment() {
  return { payment_date: "", amount: "", method: "", reference_number: "", notes: "" };
}

export default function CreateLegacyInvoiceDialog({ open, onOpenChange, residentId, resident, profiles, facilityMap = {} }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef(null);

  // ── Section 1: Identification ────────────────────────────────────────────
  const [qbInvoiceNumber, setQbInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [dueDate, setDueDate] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");

  // ── Billing facility (source of truth for LLC; defaults to current, overridable) ──
  // Diane Orr root cause: facility was hardcoded to the resident's CURRENT facility
  // and llc_id was pulled independently from the resident, so moved-resident invoices
  // landed at the wrong facility/LLC. We now let the user pick the correct historical
  // facility per invoice and ALWAYS derive llc_id from that facility (never the resident).
  const [facilityId, setFacilityId] = useState("");

  // ── Section 2: Payer & Profile ───────────────────────────────────────────
  const [payerAliasId, setPayerAliasId] = useState("");
  const [profileChoice, setProfileChoice] = useState(""); // "" until alias chosen, then "existing"|"create"|"skip"
  const [existingProfileId, setExistingProfileId] = useState("");
  const [newProfileStart, setNewProfileStart] = useState("");
  const [newProfileEnd, setNewProfileEnd] = useState("");
  const [newProfileRate, setNewProfileRate] = useState("");

  // ── Section 3: Line items ────────────────────────────────────────────────
  const [lineItems, setLineItems] = useState([emptyLine()]);
  const [lateFeeApplied, setLateFeeApplied] = useState(false);

  // ── Section 4: Status & payments / write-off / credit ────────────────────
  const [status, setStatus] = useState("open");
  const [payments, setPayments] = useState([emptyPayment()]);
  const [writeOff, setWriteOff] = useState({ date: format(new Date(), "yyyy-MM-dd"), amount: "", reason: "bad_debt_write_off" });
  const [creditMemo, setCreditMemo] = useState({ date: format(new Date(), "yyyy-MM-dd"), amount: "", reason: "billing_adjustment" });

  // ── Section 5: Delivery & attachments ────────────────────────────────────
  const [emailOverride, setEmailOverride] = useState("");
  const [attachments, setAttachments] = useState([]);

  // ── Section 6: Notes ─────────────────────────────────────────────────────
  const [importNotes, setImportNotes] = useState("");

  // ── Submit state ─────────────────────────────────────────────────────────
  const [submitError, setSubmitError] = useState(null);

  // PNI advisory ("Continue as invoice") — dismissed for the rest of this dialog
  // session. Advisory only: it never gates the import.
  const [pniNoticeDismissed, setPniNoticeDismissed] = useState(false);
  // Only controls how loudly the period requirement renders (muted hint before
  // the operator touches a period field, red error after). The gate is always on.
  const [periodTouched, setPeriodTouched] = useState(false);

  // ── Data loads ───────────────────────────────────────────────────────────
  const { data: payerAliases = [] } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["accounting-customers"],
    queryFn: () => base44.entities.AccountingCustomer.list(),
  });

  const selectedAlias = payerAliases.find(a => a.id === payerAliasId) || null;

  // Facility options (all facilities, so a PRIOR facility can be chosen for a moved resident)
  const facilityOptions = useMemo(
    () => Object.values(facilityMap || {}).sort((a, b) =>
      Number(a.home_number || 0) - Number(b.home_number || 0) ||
      (a.name || "").localeCompare(b.name || "")
    ),
    [facilityMap]
  );

  // Selected facility is the SINGLE source of truth for llc_id — they can never drift apart.
  const selectedFacility = facilityId ? (facilityMap?.[facilityId] || null) : null;
  const llcId = selectedFacility?.llc_id || "";

  // Default the facility selector to the resident's current facility (overridable).
  useEffect(() => {
    if (open) setFacilityId(resident?.assigned_facility_id || "");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resident?.assigned_facility_id]);

  // Read-only: resolve the resident's active-assignment start (precise current-facility
  // move-in) so we can warn when an invoice period predates it. Same pattern as
  // InvoiceFormDialog.jsx:344. This ONLY reads — it never writes/creates assignment records.
  const { data: activeAssignmentStart = null } = useQuery({
    queryKey: ["legacy-invoice-active-assignment", residentId],
    queryFn: async () => {
      const assignments = await base44.entities.Assignment.filter({ resident_id: residentId, status: "active" });
      if (!assignments || assignments.length === 0) return null;
      // Most recent active assignment start = move into current facility.
      const sorted = [...assignments].sort((a, b) => (b.start_date || "").localeCompare(a.start_date || ""));
      return sorted[0]?.start_date || null;
    },
    enabled: open && !!residentId,
  });

  // Warn (read-only nudge) if the service period starts before the current-facility move-in.
  const periodPredatesMoveIn = useMemo(() => {
    if (!periodStart || !activeAssignmentStart) return false;
    return periodStart < activeAssignmentStart;
  }, [periodStart, activeAssignmentStart]);

  // Profiles under this resident matching the selected alias (active OR ended)
  const matchingProfiles = useMemo(() => {
    if (!selectedAlias) return [];
    return (profiles || []).filter(p => p.payer_alias_id === selectedAlias.id);
  }, [profiles, selectedAlias]);

  // When alias changes, reset profile choice & default selection
  useEffect(() => {
    if (!selectedAlias) {
      setProfileChoice("");
      setExistingProfileId("");
      return;
    }
    if (matchingProfiles.length > 0) {
      setProfileChoice("existing");
      // Prefer active, then most recent by start_date
      const active = matchingProfiles.find(p => p.status === "active");
      const pick = active || [...matchingProfiles].sort((a, b) => (b.start_date || "").localeCompare(a.start_date || ""))[0];
      setExistingProfileId(pick?.id || "");
    } else {
      setProfileChoice("create");
      setExistingProfileId("");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payerAliasId, payerAliases.length, profiles?.length]);

  // Auto-suggest due_date = invoice_date + payment_terms_days when alias picked
  useEffect(() => {
    if (!invoiceDate || !selectedAlias) return;
    const days = Number(selectedAlias.payment_terms_days);
    if (!Number.isFinite(days) || days < 0) return;
    // Only auto-set if user hasn't customized due date for this combo
    setDueDate(prev => {
      try {
        return format(addDays(parseISO(invoiceDate), days), "yyyy-MM-dd");
      } catch {
        return prev;
      }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payerAliasId, invoiceDate]);

  // Default delivery email from selected/existing billing profile
  useEffect(() => {
    if (profileChoice === "existing" && existingProfileId) {
      const p = matchingProfiles.find(p => p.id === existingProfileId);
      if (p) setEmailOverride(p.billing_contact_email || p.payer_email || "");
    }
  }, [profileChoice, existingProfileId, matchingProfiles]);

  // ── Derived totals ───────────────────────────────────────────────────────
  const subtotal = useMemo(
    () => lineItems.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0),
    [lineItems]
  );
  const total = subtotal;

  const paymentsTotal = useMemo(
    () => payments.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0),
    [payments]
  );

  // ── Validation ───────────────────────────────────────────────────────────
  const showPaymentsSection = status === "paid" || status === "partial";
  const showWriteOffSection = status === "write_off";
  const showCreditMemoSection = status === "credit_memo";

  // ── Billing period gate ──────────────────────────────────────────────────
  // Required on any non-void invoice: without a period the row cannot be
  // grouped, aged, or matched to a remittance line. The DB enforces the same on
  // insert (trigger invoice_import_integrity) — catching it here keeps the raw
  // Postgres error off the screen.
  const periodCheck = validateInvoicePeriod({
    period_start: periodStart,
    period_end: periodEnd,
    status,
  });

  // ── PNI advisory ─────────────────────────────────────────────────────────
  // ADVISORY ONLY — deliberately kept out of validationError so it can never
  // block the import.
  const pniScan = detectPniCategory({ description: importNotes, lines: lineItems });
  const showPniNotice = pniScan.matched && !pniNoticeDismissed;

  // Hand the charge off to the resident's PNI tab, prefilled.
  const handleRecordAsPni = () => {
    const url = pniPurchaseHandoffUrl(residentId, {
      amount: pniScan.amount > 0 ? pniScan.amount : total,
      date: invoiceDate,
      description: pniScan.description,
    });
    reset();
    onOpenChange(false);
    navigate(url);
  };

  const validationError = useMemo(() => {
    if (!qbInvoiceNumber.trim()) return "QB Invoice Number is required.";
    if (!invoiceDate) return "Invoice Date is required.";
    if (!dueDate) return "Due Date is required.";
    if (periodCheck.message) return periodCheck.message;
    if (!facilityId) return "Billing Facility is required.";
    if (!selectedFacility?.llc_id) return "The selected facility has no LLC assigned. Choose a facility with a valid LLC.";
    if (!payerAliasId) return "Payer Alias is required.";
    if (!profileChoice) return "Select a profile option.";
    if (profileChoice === "existing" && !existingProfileId) return "Pick a billing profile.";
    if (profileChoice === "create") {
      if (!newProfileStart) return "Historical profile start date is required.";
    }
    if (lineItems.length === 0) return "Add at least one line item.";
    if (lineItems.some(l => !l.description.trim())) return "Each line item needs a description.";
    if (lineItems.some(l => !(parseFloat(l.amount) > 0))) return "Each line item needs a positive amount.";
    if (total <= 0) return "Invoice total must be greater than 0.";

    if (status === "paid") {
      // Payments may meet OR exceed the invoice total. Any overpayment is held
      // as cash on account (an unapplied payment). Underpayment is not allowed
      // for Paid status — use Partial for a leftover balance.
      if (paymentsTotal < total - 0.005) {
        return `For Paid status, payments must total at least the invoice total ($${total.toFixed(2)}).`;
      }
      for (const p of payments) {
        if (!p.payment_date) return "Each payment needs a payment date.";
        if (!(parseFloat(p.amount) > 0)) return "Each payment needs a positive amount.";
      }
    }
    if (status === "partial") {
      if (paymentsTotal <= 0) return "Partial status requires at least one payment.";
      if (paymentsTotal >= total - 0.005) return `For Partial status, payments must be LESS than invoice total ($${total.toFixed(2)}).`;
      for (const p of payments) {
        if (!p.payment_date) return "Each payment needs a payment date.";
        if (!(parseFloat(p.amount) > 0)) return "Each payment needs a positive amount.";
      }
    }
    if (status === "write_off") {
      const wo = parseFloat(writeOff.amount) || 0;
      if (Math.abs(wo - total) > 0.005) {
        return `Write-off amount must equal invoice total ($${total.toFixed(2)}).`;
      }
      if (!writeOff.date) return "Write-off date is required.";
      if (!writeOff.reason) return "Write-off reason is required.";
    }
    if (status === "credit_memo") {
      const cm = parseFloat(creditMemo.amount) || 0;
      if (cm <= 0) return "Credit memo amount is required.";
      if (!creditMemo.date) return "Credit memo date is required.";
      if (!creditMemo.reason) return "Credit memo reason is required.";
    }
    return null;
  }, [qbInvoiceNumber, invoiceDate, dueDate, periodCheck.message, facilityId, selectedFacility, payerAliasId, profileChoice, existingProfileId,
      newProfileStart, lineItems, total, status, paymentsTotal, payments, writeOff, creditMemo]);

  // ── Helpers ──────────────────────────────────────────────────────────────
  const updateLine = (idx, patch) => setLineItems(prev => prev.map((l, i) => i === idx ? { ...l, ...patch } : l));
  const removeLine = (idx) => setLineItems(prev => prev.filter((_, i) => i !== idx));
  const addLine = () => setLineItems(prev => [...prev, emptyLine()]);
  const addLateFeeLine = () => {
    setLineItems(prev => [...prev, { type: LATE_FEE_TYPE.value, description: "Late Fee", amount: "" }]);
    setLateFeeApplied(true);
  };

  const updatePayment = (idx, patch) => setPayments(prev => prev.map((p, i) => i === idx ? { ...p, ...patch } : p));
  const removePayment = (idx) => setPayments(prev => prev.filter((_, i) => i !== idx));
  const addPayment = () => setPayments(prev => [...prev, emptyPayment()]);

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    setAttachments(prev => [...prev, ...files.map(f => ({ file: f, name: f.name, uploading: false, url: null }))]);
    e.target.value = "";
  };
  const removeAttachment = (idx) => setAttachments(prev => prev.filter((_, i) => i !== idx));

  // Upload each not-yet-uploaded attachment to the billing-documents bucket under
  // the invoice id (matches InvoiceAttachmentsButton.jsx). Requires the invoice
  // to exist first so the key can be invoice-attachments/<invoiceId>/...
  const uploadAttachments = async (invoiceId) => {
    const urls = [];
    for (let i = 0; i < attachments.length; i++) {
      const att = attachments[i];
      if (att.url) { urls.push(att.url); continue; }
      setAttachments(prev => prev.map((a, idx) => idx === i ? { ...a, uploading: true } : a));
      const ext = (att.file?.name || att.name || "file").split(".").pop();
      const path = `invoice-attachments/${invoiceId}/${Date.now()}-${i}.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, att.file, { upsert: false });
      if (error) throw new Error(error.message);
      const fileUrl = supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl;
      setAttachments(prev => prev.map((a, idx) => idx === i ? { ...a, uploading: false, url: fileUrl } : a));
      urls.push(fileUrl);
    }
    return urls;
  };

  const reset = () => {
    setQbInvoiceNumber("");
    setInvoiceDate(format(new Date(), "yyyy-MM-dd"));
    setDueDate("");
    setPeriodStart("");
    setPeriodEnd("");
    setFacilityId(resident?.assigned_facility_id || "");
    setPayerAliasId("");
    setProfileChoice("");
    setExistingProfileId("");
    setNewProfileStart("");
    setNewProfileEnd("");
    setNewProfileRate("");
    setLineItems([emptyLine()]);
    setLateFeeApplied(false);
    setStatus("open");
    setPayments([emptyPayment()]);
    setWriteOff({ date: format(new Date(), "yyyy-MM-dd"), amount: "", reason: "bad_debt_write_off" });
    setCreditMemo({ date: format(new Date(), "yyyy-MM-dd"), amount: "", reason: "billing_adjustment" });
    setEmailOverride("");
    setAttachments([]);
    setImportNotes("");
    setSubmitError(null);
    setPniNoticeDismissed(false);
    setPeriodTouched(false);
  };

  // ── Submit ───────────────────────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: async () => {
      setSubmitError(null);

      if (validationError) throw new Error(validationError);

      // 1. Uniqueness check on the QB Invoice Number
      const existing = await base44.entities.AccountingInvoice.filter({ number: qbInvoiceNumber.trim() });
      if (existing && existing.length > 0) {
        throw new Error(`Invoice number "${qbInvoiceNumber.trim()}" already exists. Choose a different number or check the existing invoice.`);
      }

      // 2. Resolve customer from PayerAlias.canonical → AccountingCustomer.canonical_key
      const customer = customers.find(c => c.canonical_key === selectedAlias.canonical);
      if (!customer?.id) {
        throw new Error(`No AccountingCustomer found for payer "${selectedAlias.alias}". The customer mapping must exist before importing.`);
      }

      // 3. Resolve LLC — ALWAYS from the SELECTED facility, never from the resident.
      //    (CLAUDE.md Rule 3 — Diane Orr root cause: facility + llc must stay in lockstep.)
      if (!facilityId) throw new Error("Select a billing facility before importing.");
      if (!llcId) throw new Error("The selected facility has no LLC assigned. Cannot import.");

      const user = await resolveCurrentActor(base44);
      const nowIso = new Date().toISOString();

      // 4. Attachments are uploaded AFTER the invoice is created (see below) so
      //    the storage key can be scoped to invoice-attachments/<invoiceId>/.

      // 5. Optionally create historical billing profile FIRST
      let billingProfileId = null;
      if (profileChoice === "existing") {
        billingProfileId = existingProfileId;
      } else if (profileChoice === "create") {
        const rateAmount = parseFloat(newProfileRate);
        const newProfile = await base44.entities.BillingProfile.create({
          resident_id: residentId,
          payer_name: selectedAlias.alias,
          payer_alias_id: selectedAlias.id,
          payer_type: "Other",
          rate_type: "monthly",
          // Derive billing_type from the payer alias canonical, same mapping every
          // other profile-creation path uses (mirrors the activate_resident SQL).
          // Omitting it let it default to NULL, which the enforce_mc_recup_billing_type
          // trigger rejects for MasterCare Recuperative and left other payers
          // semantically wrong (NULL). Fallback mirrors the SQL `else` branch.
          billing_type: CANONICAL_TO_BILLING_TYPE[selectedAlias.canonical] || "private_pay",
          rate_amount: Number.isFinite(rateAmount) && rateAmount > 0 ? rateAmount : 0,
          start_date: newProfileStart,
          end_date: newProfileEnd || undefined,
          status: "inactive",
          billing_active: false,
          recurring_enabled: false,
          is_legacy_import: true,
          legacy_imported_at: nowIso,
          legacy_imported_by: user?.id || user?.email,
          notes: `Historical billing profile created from legacy invoice ${qbInvoiceNumber.trim()}`,
        });
        billingProfileId = newProfile?.id;
      } else {
        billingProfileId = null;
      }

      // 6. Compute payments / write-off / credit-memo aggregates
      const invoiceTotal = total;
      let amountPaid = 0;
      let creditsApplied = 0;
      let writeOffsApplied = 0;
      let invoiceStatus = "open";
      let invoiceBalance = invoiceTotal;

      if (status === "open") {
        invoiceStatus = "open";
        invoiceBalance = invoiceTotal;
      } else if (status === "paid") {
        // Only the invoice total is applied to the invoice; any overpayment
        // remainder is held separately as an unapplied payment (see step 9).
        amountPaid = invoiceTotal;
        invoiceStatus = "paid";
        invoiceBalance = 0;
      } else if (status === "partial") {
        amountPaid = paymentsTotal;
        invoiceStatus = "open";
        invoiceBalance = Math.max(0, invoiceTotal - amountPaid);
      } else if (status === "void") {
        invoiceStatus = "void";
        invoiceBalance = 0;
      } else if (status === "write_off") {
        writeOffsApplied = parseFloat(writeOff.amount) || 0;
        invoiceStatus = "write_off";
        invoiceBalance = 0;
      } else if (status === "credit_memo") {
        creditsApplied = parseFloat(creditMemo.amount) || 0;
        invoiceStatus = "credit_memo";
        invoiceBalance = Math.max(0, invoiceTotal - creditsApplied);
      }

      // 7. Create AccountingInvoice directly with QB number
      const invoiceCreate = {
        llc_id: llcId,
        facility_id: facilityId,
        customer_id: customer.id,
        resident_id: residentId,
        billing_profile_id: billingProfileId || undefined,
        payer_alias_id: selectedAlias.id,
        number: qbInvoiceNumber.trim(),
        date: invoiceDate,
        due_date: dueDate,
        period_start: periodStart || undefined,
        period_end: periodEnd || undefined,
        terms: termsFromDays(selectedAlias?.payment_terms_days, invoiceDate, dueDate),
        subtotal: invoiceTotal,
        total: invoiceTotal,
        balance: invoiceBalance,
        amount_paid: amountPaid,
        credits_applied: creditsApplied,
        write_offs_applied: writeOffsApplied,
        status: invoiceStatus,
        invoice_type: "standard",
        late_fee_applied: lateFeeApplied,
        credit_reason: status === "write_off" ? writeOff.reason
                       : status === "credit_memo" ? creditMemo.reason
                       : undefined,
        delivery_status: "not_sent",
        delivery_email: emailOverride || undefined,
        notes: importNotes || undefined,
        void_reason: status === "void" ? (importNotes || "Imported from QuickBooks as void") : undefined,
        is_legacy_import: true,
        legacy_imported_at: nowIso,
        legacy_imported_by: user?.id || user?.email,
        legacy_qb_invoice_number: qbInvoiceNumber.trim(),
        legacy_import_notes: importNotes || undefined,
        created_by_email: user?.email,
      };

      const createdInvoice = await base44.entities.AccountingInvoice.create(invoiceCreate);
      const invoiceId = createdInvoice?.id;
      if (!invoiceId) throw new Error("Invoice creation failed.");

      // 7b. Now that the invoice exists, upload attachments under its id and
      //     persist the resulting public URLs onto the invoice.
      if (attachments.length > 0) {
        const attachmentUrls = await uploadAttachments(invoiceId);
        if (attachmentUrls.length > 0) {
          await base44.entities.AccountingInvoice.update(invoiceId, { attachment_urls: attachmentUrls });
        }
      }

      // 8. Create InvoiceLineItem rows
      for (const li of lineItems) {
        const amt = parseFloat(li.amount) || 0;
        const meta = LINE_ITEM_TYPES.find(t => t.value === li.type) || (li.type === LATE_FEE_TYPE.value ? LATE_FEE_TYPE : null);
        const schemaType = meta?.schemaType || meta?.value || "other";
        await base44.entities.InvoiceLineItem.create({
          invoice_id: invoiceId,
          resident_id: residentId,
          description: li.description,
          charge_type: schemaType,
          quantity: 1,
          unit_price: amt,
          amount: amt,
          period_start: periodStart || undefined,
          period_end: periodEnd || undefined,
        });
      }

      // 9. Create payment rows (Paid or Partial).
      // Apply entered payments to the invoice up to the invoice total. For Paid
      // status, payments may exceed the total — only the invoice total is applied
      // (invoice ends Paid) and the remainder is held as an UNAPPLIED PAYMENT
      // (cash on account), mirroring PostPaymentSplitDialog's held-payment branch.
      if (status === "paid" || status === "partial") {
        const cap = status === "paid" ? invoiceTotal : Infinity;
        let appliedSoFar = 0;
        for (const pay of payments) {
          const payAmt = parseFloat(pay.amount) || 0;
          if (!(payAmt > 0)) continue;
          const room = cap - appliedSoFar;
          const applyAmt = Math.min(payAmt, room > 0 ? room : 0);
          if (applyAmt <= 0.005) continue;
          await base44.entities.AccountingPayment.create({
            llc_id: llcId,
            facility_id: facilityId,
            invoice_id: invoiceId,
            customer_id: customer.id,
            resident_id: residentId,
            payer_alias_id: selectedAlias.id,
            amount: applyAmt,
            payment_date: pay.payment_date,
            method: pay.method || "other",
            reference_number: pay.reference_number || undefined,
            notes: pay.notes || undefined,
            status: "completed",
            posted_by_email: user?.email,
            is_legacy_import: true,
            legacy_imported_at: nowIso,
            legacy_imported_by: user?.id || user?.email,
          });
          appliedSoFar += applyAmt;
        }

        // Overpayment remainder → held as an unapplied payment (cash on account).
        // Same shape/stamping as the PostPaymentSplitDialog held-payment branch:
        // invoice_id null, status completed, llc_id + facility_id + resident_id +
        // customer_id + payer_alias_id stamped. Carries the overpaying (last)
        // payment's reference_number, method, and date.
        const heldRemainder = status === "paid" ? paymentsTotal - invoiceTotal : 0;
        if (heldRemainder > 0.005) {
          const last = payments[payments.length - 1] || {};
          await base44.entities.AccountingPayment.create({
            invoice_id: null,
            status: "completed",
            resident_id: residentId,
            amount: heldRemainder,
            payment_date: last.payment_date || invoiceDate,
            method: last.method || "other",
            reference_number: last.reference_number || undefined,
            notes: `Unapplied payment (cash on account) — overpayment on legacy invoice #${qbInvoiceNumber.trim()}.`,
            posted_by_email: user?.email,
            customer_id: customer.id,
            payer_alias_id: selectedAlias.id,
            llc_id: llcId,
            facility_id: facilityId,
            is_legacy_import: true,
            legacy_imported_at: nowIso,
            legacy_imported_by: user?.id || user?.email,
          });
        }
      }

      // 10. Audit trail
      await logBillingAudit({
        resident_id: residentId,
        entity_type: "Invoice",
        entity_id: invoiceId,
        action: "created",
        notes: `Legacy invoice imported from QuickBooks · #${qbInvoiceNumber.trim()} · status=${invoiceStatus} · total=$${invoiceTotal.toFixed(2)}${importNotes ? ` · note: ${importNotes}` : ""}`,
        performed_by: displayActor(user),
      });

      return { invoiceId, invoiceNumber: qbInvoiceNumber.trim() };
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      toast({ title: "Legacy invoice imported", description: `Invoice #${res.invoiceNumber} created.` });
      reset();
      onOpenChange(false);
    },
    onError: (err) => {
      setSubmitError(friendlyInvoiceSaveError(err));
    },
  });

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v); }}>
      <DialogContent
        className="max-w-3xl max-h-[92vh] overflow-y-auto"
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="w-4 h-4" />
            Create Legacy Invoice
          </DialogTitle>
          <p className="text-xs text-muted-foreground mt-1">
            Import a historical invoice from QuickBooks. This invoice will participate fully in AR aging,
            collections, and P&L reporting.
          </p>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* SECTION 1 — Identification */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Invoice Identification</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label className="text-sm">QB Invoice Number <span className="text-red-500">*</span></Label>
                <Input
                  className="mt-1"
                  value={qbInvoiceNumber}
                  onChange={e => setQbInvoiceNumber(e.target.value)}
                  placeholder="e.g. 12345"
                />
              </div>
              <div>
                <Label className="text-sm">Invoice Date <span className="text-red-500">*</span></Label>
                <Input type="date" className="mt-1" value={invoiceDate} onChange={e => setInvoiceDate(e.target.value)} />
              </div>
              <div>
                <Label className="text-sm">Due Date <span className="text-red-500">*</span></Label>
                <Input type="date" className="mt-1" value={dueDate} onChange={e => setDueDate(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-sm">
                  Service Period Start {!periodCheck.exempt && <span className="text-red-500">*</span>}
                </Label>
                <Input type="date" className="mt-1" value={periodStart} onChange={e => { setPeriodTouched(true); setPeriodStart(e.target.value); }} />
                {periodCheck.periodStartError && (
                  <p className={`text-xs mt-1 flex items-start gap-1 ${periodTouched ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
                    {periodTouched && <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                    <span>{periodCheck.periodStartError}</span>
                  </p>
                )}
              </div>
              <div>
                <Label className="text-sm">
                  Service Period End {!periodCheck.exempt && <span className="text-red-500">*</span>}
                </Label>
                <Input type="date" className="mt-1" value={periodEnd} onChange={e => { setPeriodTouched(true); setPeriodEnd(e.target.value); }} />
                {periodCheck.periodEndError && (
                  <p className={`text-xs mt-1 flex items-start gap-1 ${periodTouched ? "text-red-600 font-medium" : "text-muted-foreground"}`}>
                    {periodTouched && <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                    <span>{periodCheck.periodEndError}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Billing Facility — defaults to current, overridable. LLC auto-derives from it. */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <Label className="text-sm">Billing Facility <span className="text-red-500">*</span></Label>
                <Select value={facilityId} onValueChange={setFacilityId}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select facility…" /></SelectTrigger>
                  <SelectContent>
                    {facilityOptions.map(f => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.home_number ? `#${f.home_number} ` : ""}{f.name}
                        {f.id === resident?.assigned_facility_id ? " · current" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">
                  Defaults to the resident's current facility. For a resident who moved mid-period,
                  pick the PRIOR facility this invoice actually belongs to — the LLC follows the facility.
                </p>
              </div>
              <div>
                <Label className="text-sm">LLC (auto)</Label>
                <div className="mt-1 h-9 flex items-center px-3 rounded-md border bg-muted/40 text-sm font-mono">
                  {selectedFacility
                    ? (selectedFacility.llc_id || <span className="text-red-600 font-sans not-italic">no LLC on facility</span>)
                    : <span className="text-muted-foreground font-sans">—</span>}
                </div>
                <p className="text-xs text-muted-foreground mt-1">Derived from the selected facility.</p>
              </div>
            </div>

            {periodPredatesMoveIn && (
              <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded text-sm text-amber-800">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  This invoice's service period starts before the resident's move into their current
                  facility ({format(parseISO(activeAssignmentStart), "MMM d, yyyy")}) — it may belong to a
                  <strong> prior facility</strong>. Confirm the Billing Facility above is correct.
                </span>
              </div>
            )}
          </section>

          {/* SECTION 2 — Payer & Profile */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Payer &amp; Profile</h3>
            <div>
              <Label className="text-sm">Payer Alias <span className="text-red-500">*</span></Label>
              <Select value={payerAliasId} onValueChange={setPayerAliasId}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select payer alias…" /></SelectTrigger>
                <SelectContent>
                  {payerAliases.map(a => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.alias}{a.payment_terms_days ? ` · net ${a.payment_terms_days}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedAlias && matchingProfiles.length > 0 && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
                <div className="font-medium">Linking to existing profile</div>
                <Select value={existingProfileId} onValueChange={(v) => { setProfileChoice("existing"); setExistingProfileId(v); }}>
                  <SelectTrigger className="mt-2 bg-white"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {matchingProfiles.map(p => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.payer_name} — {p.status}{p.start_date ? ` · started ${p.start_date}` : ""}{p.end_date ? ` · ended ${p.end_date}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {selectedAlias && matchingProfiles.length === 0 && (
              <div className="space-y-2 p-3 border rounded-md bg-muted/20">
                <p className="text-xs text-muted-foreground">
                  This resident has no billing profile under <strong>{selectedAlias.alias}</strong>. Choose how to handle this:
                </p>
                <div className="flex flex-col gap-2 text-sm">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="profileChoice"
                      value="create"
                      checked={profileChoice === "create"}
                      onChange={() => setProfileChoice("create")}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">Create a historical billing profile</span>
                      <span className="text-xs text-muted-foreground ml-1">(recommended)</span>
                    </span>
                  </label>
                  {profileChoice === "create" && (
                    <div className="ml-6 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <Label className="text-xs">Profile Start Date <span className="text-red-500">*</span></Label>
                        <Input type="date" className="mt-1" value={newProfileStart} onChange={e => setNewProfileStart(e.target.value)} />
                      </div>
                      <div>
                        <Label className="text-xs">Profile End Date</Label>
                        <Input type="date" className="mt-1" value={newProfileEnd} onChange={e => setNewProfileEnd(e.target.value)} />
                      </div>
                      <div>
                        <Label className="text-xs">Monthly Rate</Label>
                        <Input type="number" min="0" step="0.01" className="mt-1" value={newProfileRate} onChange={e => setNewProfileRate(e.target.value)} placeholder="0.00" />
                      </div>
                    </div>
                  )}
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="profileChoice"
                      value="skip"
                      checked={profileChoice === "skip"}
                      onChange={() => setProfileChoice("skip")}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">Skip profile creation</span>
                      <span className="text-xs text-muted-foreground ml-1">(invoice tags payer alias directly)</span>
                    </span>
                  </label>
                </div>
              </div>
            )}
          </section>

          {/* SECTION 3 — Line items */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Line Items</h3>
            <div className="space-y-2">
              {lineItems.map((li, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-4">
                    <Label className="text-xs">Type</Label>
                    <Select value={li.type} onValueChange={(v) => updateLine(idx, { type: v })}>
                      <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {LINE_ITEM_TYPES.map(t => (
                          <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                        ))}
                        {li.type === LATE_FEE_TYPE.value && (
                          <SelectItem value={LATE_FEE_TYPE.value}>{LATE_FEE_TYPE.label}</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-span-5">
                    <Label className="text-xs">Description</Label>
                    <Input className="mt-1" value={li.description} onChange={e => updateLine(idx, { description: e.target.value })} placeholder="e.g. Board and care — January 2026" />
                  </div>
                  <div className="col-span-2">
                    <Label className="text-xs">Amount</Label>
                    <Input type="number" min="0" step="0.01" className="mt-1" value={li.amount} onChange={e => updateLine(idx, { amount: e.target.value })} placeholder="0.00" />
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => removeLine(idx)} disabled={lineItems.length === 1}>
                      <Trash2 className="w-3.5 h-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={addLine}>
                <Plus className="w-3.5 h-3.5 mr-1.5" />Add Line Item
              </Button>
              <Button variant="outline" size="sm" onClick={addLateFeeLine} className="text-amber-700 border-amber-200 hover:bg-amber-50">
                <Plus className="w-3.5 h-3.5 mr-1.5" />Add Late Fee Line Item
              </Button>
            </div>
            {lateFeeApplied && (
              <p className="text-xs text-amber-700 flex items-center gap-1">
                <Info className="w-3 h-3" />
                A late fee line was added — late_fee_applied will be set so automation will not add another.
              </p>
            )}
            <div className="flex justify-end text-sm font-semibold">Subtotal: ${subtotal.toFixed(2)}</div>
          </section>

          {/* SECTION 4 — Status & payments */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Status &amp; Payments</h3>
            <div>
              <Label className="text-sm">Status <span className="text-red-500">*</span></Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map(s => (
                    <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {showPaymentsSection && (
              <Card>
                <CardContent className="p-3 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {status === "paid" ? "Payments may exceed the invoice — any overpayment is held as cash on account." : "Enter partial payments totaling less than the invoice amount."}
                  </p>
                  {payments.map((p, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-3">
                        <Label className="text-xs">Date</Label>
                        <Input type="date" className="mt-1" value={p.payment_date} onChange={e => updatePayment(idx, { payment_date: e.target.value })} />
                      </div>
                      <div className="col-span-2">
                        <Label className="text-xs">Amount</Label>
                        <Input type="number" min="0" step="0.01" className="mt-1" value={p.amount} onChange={e => updatePayment(idx, { amount: e.target.value })} placeholder="0.00" />
                      </div>
                      <div className="col-span-2">
                        <Label className="text-xs">Method</Label>
                        <Select value={p.method} onValueChange={(v) => updatePayment(idx, { method: v })}>
                          <SelectTrigger className="mt-1"><SelectValue placeholder="—" /></SelectTrigger>
                          <SelectContent>
                            {PAYMENT_METHODS.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="col-span-2">
                        <Label className="text-xs">Reference #</Label>
                        <Input className="mt-1" value={p.reference_number} onChange={e => updatePayment(idx, { reference_number: e.target.value })} />
                      </div>
                      <div className="col-span-2">
                        <Label className="text-xs">Notes</Label>
                        <Input className="mt-1" value={p.notes} onChange={e => updatePayment(idx, { notes: e.target.value })} />
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => removePayment(idx)} disabled={payments.length === 1}>
                          <Trash2 className="w-3.5 h-3.5 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between pt-1">
                    <Button variant="outline" size="sm" onClick={addPayment}>
                      <Plus className="w-3.5 h-3.5 mr-1.5" />Add Payment
                    </Button>
                    <div className="text-sm">
                      <span className="text-muted-foreground">Payments total: </span>
                      <strong>${paymentsTotal.toFixed(2)}</strong>
                      <span className="text-muted-foreground"> / ${total.toFixed(2)}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {showWriteOffSection && (
              <Card>
                <CardContent className="p-3 space-y-2">
                  <p className="text-xs text-muted-foreground">Write-off must equal the invoice total (${total.toFixed(2)}).</p>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <Label className="text-xs">Write-Off Date</Label>
                      <Input type="date" className="mt-1" value={writeOff.date} onChange={e => setWriteOff(w => ({ ...w, date: e.target.value }))} />
                    </div>
                    <div>
                      <Label className="text-xs">Amount</Label>
                      <Input type="number" min="0" step="0.01" className="mt-1" value={writeOff.amount} onChange={e => setWriteOff(w => ({ ...w, amount: e.target.value }))} placeholder="0.00" />
                    </div>
                    <div>
                      <Label className="text-xs">Reason</Label>
                      <Select value={writeOff.reason} onValueChange={(v) => setWriteOff(w => ({ ...w, reason: v }))}>
                        <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {WRITE_OFF_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {showCreditMemoSection && (
              <Card>
                <CardContent className="p-3 space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <Label className="text-xs">Credit Memo Date</Label>
                      <Input type="date" className="mt-1" value={creditMemo.date} onChange={e => setCreditMemo(c => ({ ...c, date: e.target.value }))} />
                    </div>
                    <div>
                      <Label className="text-xs">Amount</Label>
                      <Input type="number" min="0" step="0.01" className="mt-1" value={creditMemo.amount} onChange={e => setCreditMemo(c => ({ ...c, amount: e.target.value }))} placeholder="0.00" />
                    </div>
                    <div>
                      <Label className="text-xs">Reason</Label>
                      <Select value={creditMemo.reason} onValueChange={(v) => setCreditMemo(c => ({ ...c, reason: v }))}>
                        <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {CREDIT_MEMO_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </section>

          {/* SECTION 5 — Delivery & attachments */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Delivery &amp; Attachments</h3>
            <div>
              <Label className="text-sm">Email Override</Label>
              <Input className="mt-1" value={emailOverride} onChange={e => setEmailOverride(e.target.value)} placeholder="billing@example.com" />
              <p className="text-xs text-muted-foreground mt-1">
                Legacy invoices are NOT auto-queued for delivery. To send to the payer, use the Send Now button after creation.
              </p>
            </div>
            <div>
              <Label className="text-sm">Attachments</Label>
              <div className="space-y-2 mt-1">
                {attachments.map((att, i) => (
                  <div key={i} className="flex items-center gap-2 px-2.5 py-1.5 border rounded-md bg-muted/30 text-xs">
                    <Paperclip className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                    <span className="flex-1 truncate">{att.name}</span>
                    {att.uploading && <span className="text-muted-foreground">uploading…</span>}
                    {att.url && <span className="text-emerald-600">✓</span>}
                    <button type="button" onClick={() => removeAttachment(i)} className="text-muted-foreground hover:text-destructive">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                <Button type="button" variant="outline" size="sm" className="w-full text-xs h-8 border-dashed" onClick={() => fileInputRef.current?.click()}>
                  <Paperclip className="w-3.5 h-3.5 mr-1.5" />Attach files (original QB invoice PDF, receipts, etc.)
                </Button>
                <input ref={fileInputRef} type="file" multiple className="hidden" accept="image/*,.pdf,.doc,.docx" onChange={handleFileChange} />
              </div>
            </div>
          </section>

          {/* SECTION 6 — Notes */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Import Notes</h3>
            <Textarea
              rows={3}
              value={importNotes}
              onChange={e => setImportNotes(e.target.value)}
              placeholder="e.g. Imported from QB customer #357 on 5/13/26"
            />
          </section>

          {/* Submission errors */}
          {(submitError || (validationError && saveMutation.isPending === false && false)) && (
            <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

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
          <Button variant="outline" onClick={() => { reset(); onOpenChange(false); }}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!!validationError || saveMutation.isPending}
            title={validationError || ""}
          >
            {saveMutation.isPending ? "Importing…" : "Create Legacy Invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function termsFromDays(days, invoiceDate, dueDate) {
  // Best-effort label for the terms field. If alias.payment_terms_days matches a known
  // enum, use it; otherwise default to net_30.
  const candidate = Number(days);
  const map = { 0: "due_on_receipt", 10: "net_10", 15: "net_15", 30: "net_30", 45: "net_45", 60: "net_60", 90: "net_90" };
  if (Number.isFinite(candidate) && map[candidate]) return map[candidate];
  // Fall back to net_30 if we cannot infer.
  return "net_30";
}

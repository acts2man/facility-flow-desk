import React, { useState, useEffect, useMemo, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { logBillingAudit, displayActor, resolveCurrentActor } from "@/lib/billingAudit";
import { syncCollectionBalanceFromInvoices } from "@/lib/syncCollectionBalanceFromInvoices";
import { applyDepositAcrossInvoices, markDepositReconciled } from "@/lib/applyDepositAcrossInvoices";
import {
  computeSectionSplit,
  computeCheckReconciliation,
  needsCheckGroupId,
  genCheckGroupId,
} from "@/lib/checkGroupPosting";
import { Loader2, DollarSign, AlertTriangle, CheckCircle2, Building2, Paperclip, Camera, X, FileImage, AlertCircle, Wallet, UserPlus, User, Trash2, Search } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import CameraCapture from "./CameraCapture";
import { format } from "date-fns";

const METHOD_OPTIONS = [
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / Bank Transfer" },
  { value: "wire", label: "Wire Transfer" },
  { value: "credit_card", label: "Credit Card" },
  { value: "cash", label: "Cash" },
  { value: "cash_check_undeposited", label: "Cash/Check — Undeposited" },
  { value: "other", label: "Other" },
];

const GL_CODE_SUGGESTIONS = {
  "mastercare_recuperative": "600",
  "mastercare_long_term": "610",
  "private_pay": "620",
  "alta": "630",
  "calaim": "630",
  "asc": "630",
  "ils": "640",
  "kaiser": "640",
  "sutter": "640",
};

const residentName = (r) =>
  `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || r?.full_name || "Resident";

/**
 * Resolve a resident's LLC via the SOURCE-OF-TRUTH chain
 * Assignment → Bed → Room → Facility → llc_id (CLAUDE.md §3), falling back to the
 * denormalized assigned facility and finally the resident's own llc copy. Used to
 * enforce the single-LLC invariant across resident sections; the llc actually
 * STAMPED on each written row still comes from that row's invoice (via
 * applyDepositAcrossInvoices), never from this convenience lookup.
 */
async function resolveResidentLlc(residentId, facilityMap = {}) {
  if (!residentId) return { facilityId: null, llcId: null };
  try {
    const assignments = await base44.entities.Assignment.filter({ resident_id: residentId, status: "active" });
    const bedId = assignments?.[0]?.bed_id;
    if (bedId) {
      const beds = await base44.entities.Bed.filter({ id: bedId });
      const roomId = beds?.[0]?.room_id;
      if (roomId) {
        const rooms = await base44.entities.Room.filter({ id: roomId });
        const facId = rooms?.[0]?.facility_id;
        if (facId) {
          const fromMap = facilityMap[facId]?.llc_id;
          if (fromMap) return { facilityId: facId, llcId: fromMap };
          const facs = await base44.entities.Facility.filter({ id: facId });
          if (facs?.[0]?.llc_id) return { facilityId: facId, llcId: facs[0].llc_id };
        }
      }
    }
  } catch (e) {
    console.warn("[PostPaymentSplitDialog] LLC resolve via assignment failed:", e?.message);
  }
  // Fallbacks — denormalized assigned facility, then the resident's llc copy.
  try {
    const res = await base44.entities.Resident.filter({ id: residentId }).then(r => r?.[0]);
    const fac = res?.assigned_facility_id || null;
    const llcFromFac = fac ? facilityMap[fac]?.llc_id : null;
    return { facilityId: fac, llcId: llcFromFac || res?.llc_id || null };
  } catch {
    return { facilityId: null, llcId: null };
  }
}

/**
 * PostPaymentSplitDialog — post ONE physical check that may cover MULTIPLE
 * residents (e.g. a CEPS remittance: "$1,440 Echols, $2,145 Ferguson"), each with
 * their own invoice allocations and optional carved-out PNI deposit.
 *
 * The dialog is organized around a shared check HEADER (total, date, method, GL,
 * bank account, reference, notes, proof) and 1..N RESIDENT SECTIONS. Each section
 * carries the resident's subtotal from the remittance, their open-invoice
 * allocation list, and an optional PNI portion. Reconciliation is two-level:
 *   check total  = Σ section subtotals
 *   section subtotal = allocated + PNI + remainder (remainder → this resident's
 *                       cash on account, never pooled across residents)
 *
 * INVARIANT: every section must resolve to the SAME llc_id — a multi-resident
 * check must be within one LLC. LLC is derived from the first resident section.
 *
 * One shared check_group_id links every row the check produces (payments + PNI
 * txns) when the check yields more than one row, so bank reconciliation can
 * exact-sum match the whole deposit. A lone single-invoice, no-PNI payment needs
 * no group (check_group_id stays null) — the single-resident degenerate case is
 * byte-identical to the pre-multi-resident behavior.
 *
 * The bank-deposit MATCH flow (bankTransaction prop) stays single-resident: the
 * full deposit must be accounted for and the deposit is flipped to reconciled on
 * success. That path's constraints are unchanged.
 */
export default function PostPaymentSplitDialog({ open, onOpenChange, residentId, resident, invoices = [], facilityMap = {}, payerAliases = [], bankTransaction = null, prefillInvoice = null }) {
  const isDepositMatch = !!bankTransaction;
  const qc = useQueryClient();
  const { toast } = useToast();
  // Holds the live LLC-mismatch toast so repeat rejections REPLACE it instead of
  // stacking (dismiss the previous before showing a new one).
  const llcMismatchToastRef = useRef(null);

  // Step: "entry" | "overpayment_prompt"
  const [step, setStep] = useState("entry");

  // ── Check HEADER (once per physical check) ─────────────────────────────────
  const [payerAliasId, setPayerAliasId] = useState("");
  const [paymentDate, setPaymentDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [method, setMethod] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [glCode, setGlCode] = useState("");
  const [llcId, setLlcId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");

  // ── Resident SECTIONS ──────────────────────────────────────────────────────
  // { residentId, resident, subtotal(str), allocations {invoiceId: str}, pniEnabled, pniAmount(str) }
  const [sections, setSections] = useState([]);
  const [showPaid, setShowPaid] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");

  // Attachments (shared proof of payment for the whole check)
  const fileInputRef = useRef(null);
  const [attachments, setAttachments] = useState([]);
  const [cameraOpen, setCameraOpen] = useState(false);

  // Reset on open. Seed the first section from the resident this dialog was
  // opened for; prefill the row-level "Post Payment" fast path when an invoice
  // was passed (its balance pre-allocated, payer preset, header total set so the
  // user only needs method + reference + save).
  useEffect(() => {
    if (!open) return;
    setStep("entry");
    setPaymentDate(isDepositMatch && bankTransaction.transaction_date
      ? bankTransaction.transaction_date
      : format(new Date(), "yyyy-MM-dd"));
    setMethod(isDepositMatch ? "ach" : "");
    setReferenceNumber(isDepositMatch
      ? (bankTransaction.check_number || bankTransaction.external_id || bankTransaction.description || "")
      : "");
    const prefillBal = prefillInvoice ? (prefillInvoice.balance ?? prefillInvoice.total ?? 0) : 0;
    setTotalAmount(
      isDepositMatch ? String(Math.abs(Number(bankTransaction.amount) || 0))
      : prefillInvoice ? String(prefillBal)
      : ""
    );
    setPayerAliasId(prefillInvoice?.payer_alias_id || "");
    setNotes("");
    setGlCode("");
    setLlcId("");
    setBankAccountId("");
    setShowPaid(false);
    setPickerOpen(false);
    setPickerQuery("");
    setAttachments([]);
    setSections(residentId
      ? [{
          residentId,
          resident,
          subtotal: "",
          allocations: prefillInvoice ? { [prefillInvoice.id]: String(prefillBal) } : {},
          pniEnabled: false,
          pniAmount: "",
        }]
      : []);
    // `resident` is intentionally excluded: residentId keys the section, and
    // including the prop object would reset the dialog (wiping added residents /
    // allocations) whenever the parent refetches. resident is only read for the
    // initial section's display name / assigned-facility fallback.
  }, [open, isDepositMatch, bankTransaction, residentId, prefillInvoice]);

  const sectionResidentIds = useMemo(
    () => sections.map(s => s.residentId).filter(Boolean),
    [sections]
  );

  // Open invoices for ADDED residents (the initial resident reuses the `invoices`
  // prop so its eligible set is byte-identical to the single-resident behavior).
  const addedResidentIds = useMemo(
    () => sectionResidentIds.filter(id => id !== residentId),
    [sectionResidentIds, residentId]
  );
  const { data: addedInvoicesMap = {} } = useQuery({
    queryKey: ["split-added-invoices", [...addedResidentIds].sort().join(",")],
    enabled: open && addedResidentIds.length > 0,
    queryFn: async () => {
      const map = {};
      for (const rid of addedResidentIds) {
        map[rid] = await base44.entities.AccountingInvoice.filter({ resident_id: rid }, "-date", 100);
      }
      return map;
    },
  });
  const invoicesForResident = (rid) => (rid === residentId ? invoices : (addedInvoicesMap[rid] || []));

  // Derived LLC per section resident (source-of-truth chain) — drives the
  // single-LLC invariant and the header LLC auto-population.
  const { data: sectionLlcMap = {} } = useQuery({
    queryKey: ["split-section-llcs", [...sectionResidentIds].sort().join(","), Object.keys(facilityMap).length],
    enabled: open && sectionResidentIds.length > 0,
    queryFn: async () => {
      const map = {};
      for (const rid of sectionResidentIds) {
        map[rid] = (await resolveResidentLlc(rid, facilityMap)).llcId;
      }
      return map;
    },
  });

  // LLC anchor for the whole check — derived from the FIRST resident section.
  // Every added resident must resolve to this same llc (single-LLC invariant).
  const firstSectionLlc = sectionLlcMap[sections[0]?.residentId] || null;

  // Facilities that belong to the check's LLC. The "Add Resident" picker lists
  // only residents whose active assignment is in one of these facilities, so the
  // candidate set is already LLC-correct. facilityMap carries the authoritative
  // facility → llc_id; the assignment-chain guard in handlePickResident stays as
  // a backstop for stale denormalized assigned_facility_id data.
  const llcFacilityIds = useMemo(
    () => Object.values(facilityMap)
      .filter(f => f?.id && f.llc_id && f.llc_id === firstSectionLlc)
      .map(f => f.id),
    [facilityMap, firstSectionLlc]
  );

  // Residents for the picker — fetched lazily when it opens, filtered server-side
  // to the check's LLC via the facility relationship (assigned_facility_id ∈ the
  // LLC's facilities), sorted by last name. Already-added residents are excluded
  // client-side (below). No arbitrary row cap.
  const { data: eligibleResidents = [], isFetching: pickerFetching } = useQuery({
    queryKey: ["residents", "split-picker", firstSectionLlc, llcFacilityIds.length],
    queryFn: () => base44.entities.Resident.filter(
      { assigned_facility_id: { $in: llcFacilityIds } },
      "last_name",
      1000
    ),
    enabled: open && pickerOpen && !isDepositMatch && !!firstSectionLlc && llcFacilityIds.length > 0,
    staleTime: 60000,
  });

  // Fetch ACTIVE bank accounts for the SELECTED LLC. The deposit lands in the
  // bank account of the LLC that owns the invoices being paid, which the LLC
  // selector below can point at a resident's PRIOR home — not their current one.
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", llcId, "active-only"],
    queryFn: () => llcId ? base44.entities.BankAccount.filter({ llc_id: llcId, active: true }) : Promise.resolve([]),
    enabled: !!llcId && method !== "cash_check_undeposited",
  });

  // LLC names for the selector labels ("LLC-0003 — Golden Heritage Senior Care LLC").
  const { data: llcList = [] } = useQuery({
    queryKey: ["llcs", "post-payment-labels"],
    queryFn: () => base44.entities.LLC.list("llc_id", 1000),
    enabled: open,
    staleTime: 60000,
  });
  const llcNameById = useMemo(() => {
    const m = {};
    for (const l of llcList) if (l?.llc_id) m[l.llc_id] = l.name;
    return m;
  }, [llcList]);

  // Fetch Chart of Accounts for GL Code dropdown
  const { data: coaCodes = [] } = useQuery({
    queryKey: ["chart-of-accounts", llcId],
    queryFn: () => llcId ? base44.entities.ChartOfAccounts.filter({ llc_id: llcId, active: true }) : Promise.resolve([]),
    enabled: !!llcId,
  });

  const parsedTotal = parseFloat(totalAmount) || 0;
  const singleSection = sections.length === 1;

  // In the single-section case the resident subtotal IS the header check total
  // (no separate subtotal field), keeping the single-resident experience intact.
  const subtotalOf = (sec) => (singleSection ? parsedTotal : (parseFloat(sec.subtotal) || 0));

  // Auto-populate the header LLC from the FIRST section (invariant anchor) —
  // the resident's CURRENT llc, the default on open. The user can then repoint
  // the LLC selector (and the smart default below can) at a prior home's LLC.
  useEffect(() => {
    if (!open || llcId) return;
    if (firstSectionLlc) setLlcId(firstSectionLlc);
    else if (invoices?.find(i => i.llc_id)?.llc_id) setLlcId(invoices.find(i => i.llc_id).llc_id);
  }, [open, llcId, firstSectionLlc, invoices]);

  // Re-filter the Bank Account when the selected LLC (hence the active-account
  // list) changes: exactly one active account → auto-select it; otherwise keep a
  // still-valid pick, else clear it so the user chooses.
  useEffect(() => {
    if (!llcId) { setBankAccountId(""); return; }
    if (bankAccounts.length === 1) { setBankAccountId(bankAccounts[0].id); return; }
    setBankAccountId(prev => (bankAccounts.some(ba => ba.id === prev) ? prev : ""));
  }, [llcId, bankAccounts]);

  // Auto-suggest GL Code based on selected payer alias
  useEffect(() => {
    if (payerAliasId && payerAliases.length > 0) {
      const selectedAlias = payerAliases.find(a => a.id === payerAliasId);
      if (selectedAlias?.canonical) {
        const suggested = GL_CODE_SUGGESTIONS[selectedAlias.canonical];
        if (suggested && coaCodes.some(coa => coa.code === suggested)) {
          setGlCode(suggested);
        }
      }
    }
  }, [payerAliasId, payerAliases, coaCodes]);

  // ── Per-section derived data (used by BOTH render and submit — single source) ─
  const sectionData = useMemo(() => {
    return sections.map((sec) => {
      const secInvoices = invoicesForResident(sec.residentId);
      // SELECTABLE: open/overdue with a positive balance, filtered by header payer.
      const eligible = secInvoices.filter(inv =>
        (inv.status === "open" || inv.status === "overdue") &&
        (inv.balance || 0) > 0 &&
        (!payerAliasId || inv.payer_alias_id === payerAliasId)
      ).sort((a, b) => new Date(a.date) - new Date(b.date));
      // SETTLED (paid, zero balance) — shown disabled behind "Show paid".
      const settled = secInvoices.filter(inv =>
        inv.status !== "void" &&
        inv.invoice_type !== "credit_memo" && inv.status !== "credit_memo" &&
        inv.invoice_type !== "write_off" && inv.status !== "write_off" &&
        (inv.balance || 0) <= 0 &&
        (inv.status === "paid" || inv.status === "open" || inv.status === "overdue") &&
        (!payerAliasId || inv.payer_alias_id === payerAliasId)
      ).sort((a, b) => new Date(a.date) - new Date(b.date));

      const allocated = Object.values(sec.allocations).reduce((s, v) => s + (parseFloat(v) || 0), 0);
      const pni = (sec.pniEnabled && !isDepositMatch) ? (parseFloat(sec.pniAmount) || 0) : 0;
      const subtotal = subtotalOf(sec);
      const split = computeSectionSplit({ subtotal, allocated, pniPortion: pni });

      const allocationErrors = {};
      for (const inv of eligible) {
        const val = parseFloat(sec.allocations[inv.id]) || 0;
        if (val > (inv.balance || 0)) {
          allocationErrors[inv.id] = `Exceeds balance of $${(inv.balance || 0).toFixed(2)}`;
        }
      }

      const derivedLlc = sectionLlcMap[sec.residentId] || null;
      return { sec, secInvoices, eligible, settled, allocated, pni, subtotal, split, allocationErrors, derivedLlc };
    });
  }, [sections, addedInvoicesMap, invoices, payerAliasId, isDepositMatch, parsedTotal, singleSection, sectionLlcMap]);

  // Whole-check reconciliation and cross-section guards.
  const reconciliation = computeCheckReconciliation({
    checkTotal: parsedTotal,
    sectionSplits: sectionData.map(d => d.split),
  });
  const anyRemainder = sectionData.some(d => d.split.hasRemainder);
  const anyOverAllocated = sectionData.some(d => d.split.isOverAllocated);
  const hasAllocationErrors = sectionData.some(d => Object.keys(d.allocationErrors).length > 0);
  const hasPniInvalid = sectionData.some(d => d.sec.pniEnabled && !d.split.pniValid);
  const llcConflict = useMemo(() => {
    if (!firstSectionLlc) return false;
    return sectionData.some(d => d.derivedLlc && d.derivedLlc !== firstSectionLlc);
  }, [sectionData, firstSectionLlc]);

  const totalAllocatedAll = sectionData.reduce((s, d) => s + d.allocated, 0);
  const totalPniAll = sectionData.reduce((s, d) => s + d.pni, 0);
  const totalRemainderAll = sectionData.reduce((s, d) => s + (d.split.hasRemainder ? d.split.remainder : 0), 0);

  // ── LLC selector ─────────────────────────────────────────────────────────────
  // The resident's CURRENT llc (source-of-truth chain, falling back to the
  // denormalized copy) — the default and the first-sorted option.
  const currentLlcId = firstSectionLlc || resident?.llc_id || null;

  // Options = the DISTINCT set of llc_ids across every invoice loaded into this
  // modal (a resident's invoices can span the homes they've lived in), plus the
  // resident's current llc. Current llc sorts first; the rest by llc_id.
  const llcOptions = useMemo(() => {
    const set = new Set();
    for (const d of sectionData) {
      for (const inv of d.secInvoices) if (inv?.llc_id) set.add(inv.llc_id);
    }
    if (currentLlcId) set.add(currentLlcId);
    return [...set].sort((a, b) => {
      if (a === currentLlcId) return -1;
      if (b === currentLlcId) return 1;
      return a.localeCompare(b);
    });
  }, [sectionData, currentLlcId]);

  // Smart default: the distinct set of llc_ids among invoices actually RECEIVING
  // an allocation. Serialized so the effect fires only when that set changes.
  const allocatedLlcKey = useMemo(() => {
    const set = new Set();
    for (const d of sectionData) {
      for (const [invId, val] of Object.entries(d.sec.allocations)) {
        if (parseFloat(val) > 0) {
          const inv = d.secInvoices.find(i => i.id === invId);
          if (inv?.llc_id) set.add(inv.llc_id);
        }
      }
    }
    return [...set].sort().join(",");
  }, [sectionData]);

  // When every allocated invoice belongs to a SINGLE llc, snap the LLC selector
  // to it (which re-filters the bank account via the effect above). Keyed on the
  // allocation set only, so a manual LLC override persists until allocations
  // change again; spanning >1 llc leaves the selector untouched.
  useEffect(() => {
    const llcs = allocatedLlcKey ? allocatedLlcKey.split(",") : [];
    if (llcs.length === 1) setLlcId(prev => (prev === llcs[0] ? prev : llcs[0]));
  }, [allocatedLlcKey]);

  // Facility for the SELECTED LLC context — the facility of the allocated
  // invoices belonging to that llc (single), else any facility mapped to that
  // llc. Used to stamp held cash-on-account rows under the selected llc rather
  // than the resident's current facility.
  const selectedLlcFacilityId = useMemo(() => {
    if (!llcId) return null;
    const facs = new Set();
    for (const d of sectionData) {
      for (const [invId, val] of Object.entries(d.sec.allocations)) {
        if (parseFloat(val) > 0) {
          const inv = d.secInvoices.find(i => i.id === invId);
          if (inv?.llc_id === llcId && inv.facility_id) facs.add(inv.facility_id);
        }
      }
    }
    if (facs.size === 1) return [...facs][0];
    const mapped = Object.values(facilityMap).find(f => f?.id && f.llc_id === llcId);
    return mapped?.id || null;
  }, [llcId, sectionData, facilityMap]);

  // ── Section mutators ────────────────────────────────────────────────────────
  const updateSection = (rid, patch) => {
    setSections(prev => prev.map(s => (s.residentId === rid ? { ...s, ...patch } : s)));
  };
  const setSectionAllocation = (rid, invoiceId, value) => {
    setSections(prev => prev.map(s =>
      s.residentId === rid ? { ...s, allocations: { ...s.allocations, [invoiceId]: value } } : s
    ));
  };
  const removeSection = (rid) => {
    setSections(prev => prev.filter(s => s.residentId !== rid));
  };

  const handleAutoFillSection = (rid) => {
    const d = sectionData.find(x => x.sec.residentId === rid);
    if (!d) return;
    let budget = d.split.invoiceBudget;
    if (!(budget > 0)) return;
    const newAllocations = {};
    for (const inv of d.eligible) {
      if (budget <= 0) break;
      const apply = Math.min(budget, inv.balance || 0);
      newAllocations[inv.id] = apply.toFixed(2);
      budget -= apply;
    }
    updateSection(rid, { allocations: newAllocations });
  };

  const handlePickResident = async (res) => {
    if (!res?.id) return;
    if (sections.some(s => s.residentId === res.id)) {
      toast({ title: "Already added", description: `${residentName(res)} is already on this check.` });
      return;
    }
    // Enforce the single-LLC invariant BEFORE adding.
    if (firstSectionLlc) {
      const picked = await resolveResidentLlc(res.id, facilityMap);
      if (picked.llcId && picked.llcId !== firstSectionLlc) {
        // Replace any still-visible mismatch toast so repeats don't stack.
        if (llcMismatchToastRef.current) llcMismatchToastRef.current.dismiss();
        llcMismatchToastRef.current = toast({
          title: "Different LLC",
          description: "This resident is in a different LLC — multi-resident checks must be within one LLC (ask the payer to recut the check).",
          variant: "destructive",
        });
        return;
      }
    }
    setSections(prev => [...prev, {
      residentId: res.id,
      resident: res,
      subtotal: "",
      allocations: {},
      pniEnabled: false,
      pniAmount: "",
    }]);
    setPickerOpen(false);
    setPickerQuery("");
  };

  const pickerResults = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const added = new Set(sectionResidentIds);
    // All eligible residents for the LLC (already last-name sorted server-side),
    // minus those already on the check, searched within the eligible set. No cap.
    return eligibleResidents
      .filter(r => !added.has(r.id))
      .filter(r => !q || residentName(r).toLowerCase().includes(q));
  }, [eligibleResidents, pickerQuery, sectionResidentIds]);

  // ── Attachments ─────────────────────────────────────────────────────────────
  const addFiles = (files) => {
    if (!files || files.length === 0) return;
    const newItems = Array.from(files).map(file => ({
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      url: null,
    }));
    setAttachments(prev => [...prev, ...newItems]);
  };
  const removeAttachment = (idx) => {
    setAttachments(prev => {
      const next = [...prev];
      if (next[idx].preview) URL.revokeObjectURL(next[idx].preview);
      next.splice(idx, 1);
      return next;
    });
  };
  const uploadAttachments = async () => {
    const results = [];
    for (let i = 0; i < attachments.length; i++) {
      const item = attachments[i];
      if (item.url) { results.push(item.url); continue; }
      const ext = (item.file?.name || "file").split(".").pop();
      const path = `payment-proofs/${residentId}/${Date.now()}-${i}.${ext}`;
      const { error } = await supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).upload(path, item.file, { upsert: false });
      if (error) throw new Error(error.message);
      results.push(supabase.storage.from(BUCKETS.BILLING_DOCUMENTS).getPublicUrl(path).data.publicUrl);
    }
    return results;
  };

  const canSubmit =
    parsedTotal > 0 &&
    method &&
    paymentDate &&
    sections.length > 0 &&
    !hasAllocationErrors &&
    !hasPniInvalid &&
    !llcConflict &&
    reconciliation.isBalanced;

  const handleSubmitClick = () => {
    if (!canSubmit) return;
    if (anyRemainder) {
      setStep("overpayment_prompt");
    } else {
      submitMutation.mutate({ holdRemainders: false });
    }
  };

  const facilityLabel = (facilityId) => {
    const fac = facilityMap[facilityId];
    if (!fac) return null;
    return fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name;
  };

  // Facility a section's held remainder is attributed to — the single facility
  // used across its allocations, else a facility of the SELECTED LLC (not the
  // resident's current facility, which may belong to a different, later home).
  const sectionRemainderFacilityId = (d) => {
    const ids = Object.keys(d.sec.allocations).filter(id => parseFloat(d.sec.allocations[id]) > 0);
    const facs = [...new Set(
      ids.map(id => d.secInvoices.find(i => i.id === id)?.facility_id).filter(Boolean)
    )];
    if (facs.length === 1) return facs[0];
    return selectedLlcFacilityId || null;
  };

  const submitMutation = useMutation({
    mutationFn: async ({ holdRemainders }) => {
      const user = await resolveCurrentActor(base44);
      const attachmentUrls = attachments.length > 0 ? await uploadAttachments() : [];

      const isMultiResident = sections.length > 1;

      // Build a posting plan per section from the shared sectionData.
      const plans = sectionData.map((d) => {
        const activeAllocations = d.eligible
          .filter(inv => parseFloat(d.sec.allocations[inv.id]) > 0)
          .map(inv => ({ invoice: inv, amount: parseFloat(d.sec.allocations[inv.id]) }));
        const willHold = holdRemainders && d.split.remainder > 0.005;
        return { d, activeAllocations, willHold };
      });

      // ── ONE check_group_id for the whole check ────────────────────────────────
      // Needed when the check yields more than one linked row across ALL sections:
      //   (Σ payment rows: invoice allocations + held remainders) + (Σ PNI rows).
      const totalPaymentRows = plans.reduce((n, p) => n + p.activeAllocations.length + (p.willHold ? 1 : 0), 0);
      const totalPniRows = plans.filter(p => p.d.pni > 0).length;
      const checkGroupId = needsCheckGroupId({ paymentRowCount: totalPaymentRows, pniRowCount: totalPniRows })
        ? genCheckGroupId()
        : null;

      const multiNote = isMultiResident
        ? `Part of multi-resident check ${referenceNumber ? `#${referenceNumber}` : "(no ref)"}${checkGroupId ? ` (group ${checkGroupId})` : ""}.`
        : "";

      // ── ATOMICITY ─────────────────────────────────────────────────────────────
      // No DB transaction spans these entity writes, so we track EVERY row created
      // (PNI txns, invoice payments, held remainders) and, on any failure, undo
      // them all — restoring each touched invoice's balance from its pre-write
      // snapshot and deleting the rows — so the check never lands half-posted
      // across residents. This extends the single-resident compensating-cleanup
      // pattern to every section.
      const createdPayments = []; // { id, invoice|null }
      const createdPniTxns = [];  // txn id

      const cleanup = async () => {
        for (const rec of createdPayments.slice().reverse()) {
          try {
            if (rec.invoice) {
              await base44.entities.AccountingInvoice.update(rec.invoice.id, {
                balance: rec.invoice.balance ?? 0,
                amount_paid: rec.invoice.amount_paid ?? 0,
                status: rec.invoice.status,
              });
            }
            await base44.entities.AccountingPayment.delete(rec.id);
          } catch (e) {
            console.warn("[PostPaymentSplitDialog] cleanup of payment row failed:", e?.message);
          }
        }
        for (const tid of createdPniTxns.slice().reverse()) {
          try {
            await base44.entities.PniTransaction.delete(tid);
          } catch (e) {
            console.warn("[PostPaymentSplitDialog] cleanup of PNI txn failed:", e?.message);
          }
        }
      };

      try {
        for (const plan of plans) {
          const { d } = plan;
          const rid = d.sec.residentId;

          // PNI first for this section — carved out of the resident's subtotal.
          if (d.pni > 0) {
            const payerAlias = payerAliases.find(a => a.id === payerAliasId) || null;
            const pniTxn = await base44.entities.PniTransaction.create({
              resident_id: rid,
              llc_id: null,
              txn_type: "deposit",
              amount: d.pni,
              transaction_date: paymentDate,
              description: `PNI portion of check${referenceNumber ? ` #${referenceNumber}` : ""}`,
              source_name: payerAlias?.alias || undefined,
              reference_number: referenceNumber || undefined,
              payment_method: method,
              check_group_id: checkGroupId,
              created_by_email: user?.email ?? null,
            });
            createdPniTxns.push(pniTxn.id);
          }

          const pniGroupNote = d.pni > 0
            ? `Includes $${d.pni.toFixed(2)} PNI deposit${checkGroupId ? ` (group ${checkGroupId})` : ""}.`
            : "";
          const groupAuditNote = [multiNote, pniGroupNote].filter(Boolean).join(" ");

          // Post one AccountingPayment per invoice allocation via the shared helper.
          const { payments: createdRows } = await applyDepositAcrossInvoices({
            deposit: bankTransaction,
            lines: plan.activeAllocations,
            method,
            reference: referenceNumber,
            paymentDate,
            user,
            notes,
            attachmentUrls,
            reconcileDeposit: false,
            checkGroupId,
            groupAuditNote,
          });
          for (const r of createdRows) createdPayments.push({ id: r.id, invoice: r.invoice });

          // Undeposited funds alert for cash/check undeposited payments.
          if (method === "cash_check_undeposited") {
            for (const r of createdRows) {
              try {
                await base44.functions.invoke("triggerUnpositedFundsAlert", {
                  payment_id: r.id,
                  llc_id: r.invoice.llc_id,
                  resident_id: r.resident_id,
                  amount: r.amount,
                  invoice_id: r.invoice.id,
                  facility_id: r.invoice.facility_id,
                });
              } catch (alertErr) {
                console.warn("[PostPaymentSplitDialog] Undeposited funds alert failed (non-blocking):", alertErr.message);
              }
            }
          }

          // This resident's remainder → held as THEIR cash on account (unapplied
          // AccountingPayment, invoice_id null). Never pooled across residents.
          if (plan.willHold) {
            const remainder = d.split.remainder;
            const facilityId = sectionRemainderFacilityId(d) || null;
            const firstInvoice = plan.activeAllocations[0]?.invoice;
            // Stamp the held cash-on-account row from the SELECTED LLC context,
            // falling back to the allocated invoice's llc / the facility's llc.
            const heldLlcId = llcId || firstInvoice?.llc_id || (facilityId ? facilityMap[facilityId]?.llc_id : null) || null;

            const heldPayment = await base44.entities.AccountingPayment.create({
              invoice_id: null,
              status: "completed",
              resident_id: rid,
              bank_transaction_id: bankTransaction?.id || undefined,
              check_group_id: checkGroupId || undefined,
              amount: Math.abs(remainder),
              payment_date: paymentDate,
              method,
              reference_number: referenceNumber || undefined,
              notes: `Unapplied payment (cash on account)${referenceNumber ? ` — Ref ${referenceNumber}` : ""}${
                plan.activeAllocations.length ? `. Remainder after applying $${d.allocated.toFixed(2)} to invoice(s).` : "."
              }${notes ? ` ${notes}` : ""}`,
              posted_by_email: user?.email,
              attachment_urls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
              customer_id: firstInvoice?.customer_id,
              payer_alias_id: payerAliasId || firstInvoice?.payer_alias_id,
              llc_id: heldLlcId,
              facility_id: facilityId,
            });
            createdPayments.push({ id: heldPayment.id, invoice: null });

            const heldAuditExtra = [multiNote, pniGroupNote].filter(Boolean).join(" ");
            await logBillingAudit({
              resident_id: rid,
              entity_type: "Payment",
              entity_id: heldPayment.id,
              action: "payment_unapplied",
              notes: `Unapplied payment of $${Math.abs(remainder).toFixed(2)} held as cash on account${referenceNumber ? ` (Ref: ${referenceNumber})` : ""}. Facility: ${facilityMap[facilityId]?.name || facilityId}.${heldAuditExtra ? ` ${heldAuditExtra}` : ""}`,
              performed_by: displayActor(user),
            });
          }
        }

        // Deposit match: every row is posted and stamped with bank_transaction_id —
        // flip the originating deposit to reconciled (single-resident path only).
        if (isDepositMatch) {
          await markDepositReconciled(bankTransaction.id, user);
        }
      } catch (postErr) {
        await cleanup();
        throw postErr;
      }

      // Sync each touched resident's CollectionCase balance (best-effort — a sync
      // failure never rolls back the payment). Aggregate the auto-closed count.
      const distinctResidentIds = [...new Set(sections.map(s => s.residentId))];
      let closedCount = 0;
      for (const rid of distinctResidentIds) {
        try {
          const cs = await syncCollectionBalanceFromInvoices(rid);
          closedCount += cs?.closedCount || 0;
        } catch (syncErr) {
          console.warn("[PostPaymentSplitDialog] collection balance sync failed:", syncErr?.message);
        }
      }

      return {
        holdRemainders,
        residentCount: distinctResidentIds.length,
        appliedTotal: totalAllocatedAll,
        heldTotal: holdRemainders ? totalRemainderAll : 0,
        pniTotal: totalPniAll,
        closedCount,
        allocCount: sectionData.reduce((n, d) => n + Object.values(d.sec.allocations).filter(v => parseFloat(v) > 0).length, 0),
      };
    },
    onSuccess: (res = {}) => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      if (isDepositMatch) qc.invalidateQueries({ queryKey: ["bank-transactions"] });
      qc.invalidateQueries({ queryKey: ["collection-cases"] });
      qc.invalidateQueries({ queryKey: ["all-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-ptps"] });
      qc.invalidateQueries({ queryKey: ["case-efforts"] });
      if (res.pniTotal > 0) qc.invalidateQueries({ queryKey: ["pni-transactions"] });

      const parts = [];
      if (res.allocCount > 0) parts.push(`$${res.appliedTotal.toFixed(2)} applied across ${res.allocCount} invoice(s).`);
      if (res.heldTotal > 0) parts.push(`$${res.heldTotal.toFixed(2)} held as cash on account.`);
      if (res.pniTotal > 0) parts.push(`$${res.pniTotal.toFixed(2)} to PNI deposit.`);
      if (res.residentCount > 1) parts.push(`${res.residentCount} residents.`);
      if (res.closedCount > 0) parts.push(`${res.closedCount} collection case${res.closedCount === 1 ? "" : "s"} auto-closed.`);
      toast({ title: "Payment posted", description: parts.join(" ") || "Payment recorded." });
      onOpenChange(false);
    },
    onError: (err) => {
      setStep("entry");
      toast({ title: "Error posting payment", description: err.message, variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-emerald-600" />
            {isDepositMatch ? "Match Deposit — Post Payment" : "Post Payment — Check"}
          </DialogTitle>
        </DialogHeader>

        {/* ── HOLD-REMAINDER CONFIRMATION ───────────────────────────────────── */}
        {step === "overpayment_prompt" && (
          <div className="space-y-4 py-2">
            <div className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-semibold text-amber-800">Unallocated amount will be held as cash on account</p>
                <p className="text-sm text-amber-700 mt-1">
                  Check total: <strong>${parsedTotal.toFixed(2)}</strong>{totalPniAll > 0 && <> · PNI: <strong>${totalPniAll.toFixed(2)}</strong></>} · Allocated: <strong>${totalAllocatedAll.toFixed(2)}</strong> · To hold: <strong>${totalRemainderAll.toFixed(2)}</strong>
                </p>
              </div>
            </div>

            <div className="space-y-2">
              {sectionData.filter(d => d.split.hasRemainder).map(d => {
                const facilityId = sectionRemainderFacilityId(d);
                return (
                  <div key={d.sec.residentId} className="text-sm border rounded px-3 py-2 bg-slate-50">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{residentName(d.sec.resident)}</span>
                      <span className="font-semibold text-emerald-700">${d.split.remainder.toFixed(2)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                      <Building2 className="w-3 h-3 shrink-0" />
                      {facilityId
                        ? <>Held for this resident at <strong>{facilityLabel(facilityId) || facilityId}</strong></>
                        : "Held for this resident (no facility attribution)"}
                    </p>
                  </div>
                );
              })}
            </div>

            <p className="text-xs text-muted-foreground">
              Each resident's unallocated amount is held as THAT resident's cash on account and can be applied to an invoice later. Nothing is pooled across residents.
            </p>

            <DialogFooter className="flex-col sm:flex-row gap-2 pt-2">
              <Button variant="outline" onClick={() => setStep("entry")}>← Go Back</Button>
              <Button
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={submitMutation.isPending}
                onClick={() => submitMutation.mutate({ holdRemainders: true })}
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : `Post Payment + Hold $${totalRemainderAll.toFixed(2)} as Cash`}
              </Button>
            </DialogFooter>
          </div>
        )}

        {/* ── MAIN ENTRY FORM ───────────────────────────────────────────────── */}
        {step === "entry" && (
          <div className="space-y-5">
            {/* Check header */}
            <div className="grid grid-cols-2 gap-3">
              {/* Payer */}
              <div className="col-span-2">
                <Label>Payer</Label>
                <Select value={payerAliasId} onValueChange={setPayerAliasId}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Filter by payer (optional)..." />
                  </SelectTrigger>
                  <SelectContent>
                    {payerAliases.map(a => (
                      <SelectItem key={a.id} value={a.id}>{a.alias}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Total amount */}
              <div>
                <Label>{isDepositMatch ? "Deposit Amount (locked) *" : "Total Payment Amount *"}</Label>
                <div className="flex items-center gap-2 mt-1.5">
                  <span className="text-sm text-muted-foreground">$</span>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={totalAmount}
                    onChange={e => setTotalAmount(e.target.value)}
                    placeholder="0.00"
                    readOnly={isDepositMatch}
                    className={isDepositMatch ? "bg-muted/50 cursor-not-allowed" : ""}
                  />
                </div>
                {isDepositMatch && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Matched to bank deposit — full amount must be accounted for (invoices + cash on account).
                  </p>
                )}
              </div>

              {/* Payment date */}
              <div>
                <Label>Payment Date *</Label>
                <Input type="date" value={paymentDate} onChange={e => setPaymentDate(e.target.value)} className="mt-1.5" />
              </div>

              {/* Method */}
              <div>
                <Label>Payment Method *</Label>
                <Select value={method} onValueChange={setMethod}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select method..." />
                  </SelectTrigger>
                  <SelectContent>
                    {METHOD_OPTIONS.map(m => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {method === "cash_check_undeposited" && (
                <div className="col-span-2 flex gap-2.5 p-3 bg-amber-50 border border-amber-200 rounded-md">
                  <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-amber-800">
                    This payment will not appear on bank statement. A consulting fee transaction will need to be recorded in Finance.
                  </p>
                </div>
              )}

              {/* GL Code */}
              <div>
                <Label>GL Code</Label>
                <Select value={glCode} onValueChange={setGlCode}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select GL code..." />
                  </SelectTrigger>
                  <SelectContent>
                    {coaCodes.map(coa => (
                      <SelectItem key={coa.id} value={coa.code}>{coa.code} — {coa.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* LLC — selectable across the LLCs that own this resident's
                  invoices (a payment often settles a PRIOR home's invoices). */}
              <div>
                <Label>LLC</Label>
                <Select value={llcId} onValueChange={setLlcId}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder="Select LLC..." />
                  </SelectTrigger>
                  <SelectContent>
                    {llcOptions.map(id => (
                      <SelectItem key={id} value={id}>
                        {id}{llcNameById[id] ? ` — ${llcNameById[id]}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Bank Account */}
              {method !== "cash_check_undeposited" && (
                <div>
                  <Label>Bank Account</Label>
                  <Select value={bankAccountId} onValueChange={setBankAccountId} disabled={bankAccounts.length === 0}>
                    <SelectTrigger className="mt-1.5">
                      <SelectValue placeholder={bankAccounts.length === 0 ? "No bank accounts found for this LLC" : "Select bank account..."} />
                    </SelectTrigger>
                    <SelectContent>
                      {bankAccounts.map(ba => (
                        <SelectItem key={ba.id} value={ba.id}>
                          {ba.account_name || ba.account_number || "Unknown"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Reference number */}
              <div>
                <Label>Reference / Check Number</Label>
                <Input
                  value={referenceNumber}
                  onChange={e => setReferenceNumber(e.target.value)}
                  placeholder="e.g. Check #1042..."
                  className="mt-1.5"
                />
              </div>

              {/* Notes */}
              <div className="col-span-2">
                <Label>Notes</Label>
                <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes..." className="mt-1.5 h-16" />
              </div>

              {/* Proof of Payment Attachments */}
              <div className="col-span-2">
                <Label>Proof of Payment</Label>
                <div className="flex gap-2 mt-1.5">
                  <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} className="flex-1 text-xs">
                    <Paperclip className="w-3.5 h-3.5 mr-1.5" />Attach File
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setCameraOpen(true)} className="flex-1 text-xs">
                    <Camera className="w-3.5 h-3.5 mr-1.5" />Take Photo
                  </Button>
                  <input ref={fileInputRef} type="file" accept="image/*,.pdf" multiple className="hidden" onChange={e => addFiles(e.target.files)} />
                </div>
                {attachments.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {attachments.map((item, idx) => (
                      <div key={idx} className="flex items-center gap-2 p-2 bg-muted/40 rounded-md border text-xs">
                        {item.preview
                          ? <img src={item.preview} alt="preview" className="w-8 h-8 object-cover rounded border" />
                          : <FileImage className="w-6 h-6 text-muted-foreground" />}
                        <span className="flex-1 truncate text-xs">{item.file.name}</span>
                        <Button type="button" variant="ghost" size="icon" className="h-5 w-5" onClick={() => removeAttachment(idx)}>
                          <X className="w-2.5 h-2.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* LLC conflict banner */}
            {llcConflict && (
              <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-xs text-red-700">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>One or more residents are in a different LLC — multi-resident checks must be within one LLC (ask the payer to recut the check). Remove the mismatched resident to continue.</span>
              </div>
            )}

            {/* ── Resident sections ──────────────────────────────────────────── */}
            {sectionData.map((d) => {
              const rid = d.sec.residentId;
              const sec = d.sec;
              const conflict = firstSectionLlc && d.derivedLlc && d.derivedLlc !== firstSectionLlc;
              return (
                <div key={rid} className={`rounded-lg border p-3 space-y-3 ${conflict ? "border-red-300 bg-red-50/30" : "border-slate-200"}`}>
                  {/* Section header */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <User className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="font-semibold text-sm truncate">{residentName(sec.resident)}</span>
                      {conflict && <Badge variant="outline" className="text-[10px] bg-red-100 text-red-700 border-red-200">Different LLC</Badge>}
                    </div>
                    {!isDepositMatch && sections.length > 1 && (
                      <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-destructive" onClick={() => removeSection(rid)} title="Remove resident">
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>

                  {/* Subtotal (multi-resident only — single section uses the header total) */}
                  {!singleSection && (
                    <div className="flex items-center gap-2">
                      <Label className="text-xs shrink-0">Resident subtotal (from remittance) *</Label>
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm text-muted-foreground">$</span>
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          value={sec.subtotal}
                          onChange={e => updateSection(rid, { subtotal: e.target.value })}
                          placeholder="0.00"
                          className="w-32 text-right"
                        />
                      </div>
                    </div>
                  )}

                  {/* Allocation list */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <Label className="text-xs font-semibold">Allocate to Invoices</Label>
                      <div className="flex items-center gap-2">
                        {d.settled.length > 0 && (
                          <Button type="button" variant="ghost" size="sm" className="text-xs h-7 text-muted-foreground" onClick={() => setShowPaid(v => !v)}>
                            {showPaid ? "Hide paid" : `Show paid (${d.settled.length})`}
                          </Button>
                        )}
                        {d.split.invoiceBudget > 0 && d.eligible.length > 0 && (
                          <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => handleAutoFillSection(rid)}>
                            Auto-fill (oldest first)
                          </Button>
                        )}
                      </div>
                    </div>

                    {d.eligible.length === 0 && !showPaid ? (
                      <div className="text-xs text-muted-foreground text-center py-4 border rounded-md bg-muted/20">
                        {payerAliasId ? "No open invoices for selected payer." : "No open invoices for this resident."}
                        {d.settled.length > 0 && " Use “Show paid” to view settled invoices."}
                      </div>
                    ) : (
                      <div className="border rounded-md divide-y">
                        {d.eligible.map(inv => {
                          const facLabel = facilityLabel(inv.facility_id);
                          const allocated = parseFloat(sec.allocations[inv.id]) || 0;
                          const error = d.allocationErrors[inv.id];
                          return (
                            <div key={inv.id} className={`px-3 py-2.5 ${error ? "bg-red-50" : allocated > 0 ? "bg-emerald-50/50" : ""}`}>
                              <div className="flex items-center gap-3">
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-sm font-medium">{inv.number || "—"}</span>
                                    <Badge variant="outline" className="text-xs bg-orange-50 text-orange-700 border-orange-200">
                                      ${(inv.balance || 0).toFixed(2)} due
                                    </Badge>
                                    {facLabel && (
                                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                                        <Building2 className="w-3 h-3 shrink-0" />{facLabel}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs text-muted-foreground mt-0.5">
                                    {inv.date ? format(new Date(inv.date), "MMM d, yyyy") : "—"}
                                    {inv.period_start && inv.period_end && ` · Period: ${format(new Date(inv.period_start), "MMM d")} – ${format(new Date(inv.period_end), "MMM d")}`}
                                  </p>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-sm text-muted-foreground">$</span>
                                  <Input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    max={inv.balance || 0}
                                    value={sec.allocations[inv.id] || ""}
                                    onChange={e => setSectionAllocation(rid, inv.id, e.target.value)}
                                    placeholder="0.00"
                                    className={`w-28 text-right ${error ? "border-red-400" : allocated > 0 ? "border-emerald-400" : ""}`}
                                  />
                                </div>
                              </div>
                              {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
                            </div>
                          );
                        })}

                        {showPaid && d.settled.map(inv => {
                          return (
                            <div key={inv.id} className="px-3 py-2.5 bg-muted/30 opacity-70">
                              <div className="flex items-center gap-3">
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-sm font-medium text-muted-foreground line-through">{inv.number || "—"}</span>
                                    <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">
                                      <CheckCircle2 className="w-3 h-3 mr-1" />Paid — $0 balance
                                    </Badge>
                                  </div>
                                </div>
                                <div className="shrink-0"><span className="text-xs text-muted-foreground italic">Settled</span></div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* PNI portion for this resident */}
                  {!isDepositMatch && (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
                      <label className="flex items-start gap-2.5 cursor-pointer">
                        <Checkbox
                          checked={sec.pniEnabled}
                          onCheckedChange={(v) => updateSection(rid, { pniEnabled: !!v, ...(v ? {} : { pniAmount: "" }) })}
                          className="mt-0.5"
                        />
                        <span className="text-sm">
                          <span className="font-medium flex items-center gap-1.5">
                            <Wallet className="w-3.5 h-3.5 text-indigo-600" />
                            This resident's portion includes a PNI deposit
                          </span>
                          <span className="text-xs text-muted-foreground">
                            Carve a Personal &amp; Incidental deposit out of this resident's subtotal. It posts to their PNI ledger and stays linked to the check.
                          </span>
                        </span>
                      </label>

                      {sec.pniEnabled && (
                        <div className="mt-3 space-y-2">
                          <div>
                            <Label className="text-xs">PNI portion (carved out of the subtotal) *</Label>
                            <div className="flex items-center gap-2 mt-1.5">
                              <span className="text-sm text-muted-foreground">$</span>
                              <Input
                                type="number"
                                step="0.01"
                                min="0.01"
                                value={sec.pniAmount}
                                onChange={e => updateSection(rid, { pniAmount: e.target.value })}
                                placeholder="0.00"
                                className="flex-1"
                              />
                            </div>
                          </div>
                          {d.pni > 0 && !d.split.pniValid && (
                            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                              ✗ PNI portion must be more than $0 and less than this resident's subtotal (${d.subtotal.toFixed(2)}).
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section status line: subtotal = allocated + PNI + remainder */}
                  <div className={`text-xs rounded-md px-3 py-2 border ${
                    d.split.isOverAllocated ? "bg-red-50 border-red-200 text-red-700"
                    : d.split.hasRemainder ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-emerald-50 border-emerald-200 text-emerald-700"}`}>
                    <div className="flex items-center justify-between font-medium">
                      <span>Subtotal ${d.subtotal.toFixed(2)}</span>
                      <span>
                        = ${d.allocated.toFixed(2)} allocated
                        {d.pni > 0 && <> + ${d.pni.toFixed(2)} PNI</>}
                        {" "}+ ${Math.max(0, d.split.remainder).toFixed(2)} remainder
                      </span>
                    </div>
                    {d.split.isOverAllocated && (
                      <p className="mt-1">✗ Over-allocated by ${Math.abs(d.split.remainder).toFixed(2)} — reduce allocations or PNI.</p>
                    )}
                    {!d.split.isOverAllocated && d.split.hasRemainder && (
                      <p className="mt-1 text-[11px]">Not sure of the breakdown? Leave unallocated — it will be held as this resident's cash on account.</p>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Add resident */}
            {!isDepositMatch && (
              <div>
                {!pickerOpen ? (
                  <Button type="button" variant="outline" size="sm" className="text-xs" onClick={() => setPickerOpen(true)}>
                    <UserPlus className="w-3.5 h-3.5 mr-1.5" />Add Resident
                  </Button>
                ) : (
                  <div className="border rounded-md p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <Input autoFocus value={pickerQuery} onChange={e => setPickerQuery(e.target.value)} placeholder="Search resident by name..." className="h-8 text-sm" />
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7" onClick={() => { setPickerOpen(false); setPickerQuery(""); }}>
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                    <div className="divide-y max-h-56 overflow-y-auto">
                      {pickerResults.length === 0 ? (
                        <p className="text-xs text-muted-foreground py-3 text-center">
                          {!firstSectionLlc
                            ? "Establishing the check's LLC…"
                            : pickerFetching
                              ? "Loading residents…"
                              : eligibleResidents.length === 0
                                ? "No other residents found in this LLC."
                                : "No matching residents."}
                        </p>
                      ) : pickerResults.map(r => (
                        <button
                          key={r.id}
                          type="button"
                          className="w-full text-left px-2 py-2 hover:bg-muted/50 flex items-center gap-2 text-sm"
                          onClick={() => handlePickResident(r)}
                        >
                          <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">{residentName(r)}</span>
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">All residents on one check must be in the same LLC.</p>
                  </div>
                )}
              </div>
            )}

            {/* ── Footer reconciliation ──────────────────────────────────────── */}
            {parsedTotal > 0 && (
              <div className="border rounded-md divide-y text-sm">
                <div className="flex justify-between px-3 py-2 text-muted-foreground">
                  <span>Check total</span>
                  <span className="font-medium text-foreground">${parsedTotal.toFixed(2)}</span>
                </div>
                {!singleSection && (
                  <div className="flex justify-between px-3 py-2 text-muted-foreground">
                    <span>Σ resident subtotals</span>
                    <span className={`font-medium ${reconciliation.matchesTotal ? "text-foreground" : "text-red-700"}`}>${reconciliation.sumSubtotals.toFixed(2)}</span>
                  </div>
                )}
                {totalPniAll > 0 && (
                  <div className="flex justify-between px-3 py-2 text-muted-foreground">
                    <span>PNI deposits (all residents)</span>
                    <span className="font-medium text-indigo-700">${totalPniAll.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between px-3 py-2 text-muted-foreground">
                  <span>Allocated to invoices (all residents)</span>
                  <span className={`font-medium ${totalAllocatedAll > 0 ? "text-emerald-700" : "text-foreground"}`}>${totalAllocatedAll.toFixed(2)}</span>
                </div>
                <div className={`flex justify-between px-3 py-2 font-semibold rounded-b-md
                  ${anyOverAllocated || !reconciliation.matchesTotal ? "bg-red-50 text-red-700"
                    : anyRemainder ? "bg-amber-50 text-amber-700"
                    : "bg-emerald-50 text-emerald-700"}`}>
                  <span className="flex items-center gap-1.5">
                    {reconciliation.isBalanced && !anyRemainder && <CheckCircle2 className="w-3.5 h-3.5" />}
                    {(anyOverAllocated || !reconciliation.matchesTotal) && <AlertTriangle className="w-3.5 h-3.5" />}
                    {!reconciliation.matchesTotal ? "Check total ≠ Σ subtotals"
                      : anyOverAllocated ? "A resident is over-allocated"
                      : anyRemainder ? "Held as cash on account"
                      : "Balanced"}
                  </span>
                  <span>
                    {!reconciliation.matchesTotal ? `Δ $${Math.abs(reconciliation.difference).toFixed(2)}`
                      : anyRemainder ? `$${totalRemainderAll.toFixed(2)}`
                      : "$0.00"}
                  </span>
                </div>
              </div>
            )}

            {!reconciliation.matchesTotal && parsedTotal > 0 && !singleSection && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                ✗ The check total must equal the sum of every resident's subtotal. Adjust the subtotals or the total.
              </p>
            )}

            <CameraCapture open={cameraOpen} onOpenChange={setCameraOpen} onCapture={(file) => addFiles([file])} />

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                onClick={handleSubmitClick}
                disabled={!canSubmit || submitMutation.isPending}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : anyRemainder
                    ? `Review — $${totalRemainderAll.toFixed(2)} to hold →`
                    : `Post Payment — $${parsedTotal.toFixed(2)}`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

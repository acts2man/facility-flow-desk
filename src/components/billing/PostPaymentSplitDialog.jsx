import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { uploadPaymentProofs } from "@/lib/supabaseStorageClient";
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
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { CASHED_BY_OPTIONS, cashCustodyFromChoice } from "@/lib/cashNotDeposited";
import { pniCashNeedsBank, pniCashCustodyValid, pniCashFields } from "@/lib/pniCashPosting";
import { createEnvelopePickupTasks, shouldCreatePickupTasks, writeThenPickup } from "@/lib/cashEnvelopePickup";
import { resolveResidentLlc } from "@/lib/residentLlcChain";
import { requireResidentLlcId } from "@/lib/pniResidentLlc";
import { pniPostingWarning, confirmPniPosting } from "@/lib/pniPostingCheck";
import { usePniPostingCheck } from "@/hooks/usePniPostingCheck";
import { todayLA } from "@/lib/dateLA";
import PaymentAllocationEditor from "@/components/billing/PaymentAllocationEditor";
import {
  computeSectionSplit,
  computeCheckReconciliation,
  needsCheckGroupId,
  genCheckGroupId,
} from "@/lib/checkGroupPosting";
import { Loader2, DollarSign, AlertTriangle, CheckCircle2, Building2, X, FileImage, AlertCircle, Wallet, UserPlus, User, Trash2, Search } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import AttachImageButtons from "./AttachImageButtons";
import { format } from "date-fns";
import { residentFullName } from "@/lib/residentName";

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
  residentFullName(r) || r?.full_name || "Resident";

// Short label for the bank account a section's deposit will hit, e.g.
// "Golden Heritage Senior Care LLC ••7959".
const bankAccountLabel = (ba) => {
  const name = ba?.account_name || ba?.bank_name || "Account";
  return ba?.last_four ? `${name} ••${ba.last_four}` : name;
};

/**
 * PostPaymentSplitDialog — post ONE physical check across a resident's invoices.
 *
 * TWO layouts, chosen by how the dialog was opened:
 *
 * 1. MANUAL "Post Payment — Check" (default; bankTransaction == null).
 *    Invoices are grouped BY llc_id into sections. A resident's invoices can span
 *    the homes/LLCs they have lived in, and each invoice's payment auto-routes to
 *    the LLC (and that LLC's active bank account) that OWNS the invoice — there is
 *    no manual LLC/bank picking. Each LLC section = one deposit to one bank
 *    account, with its own optional Reference / Check Number. Multi-resident
 *    checks are still supported (Add Resident); every invoice row is labelled with
 *    its resident, and each row is stamped with THAT invoice's own
 *    llc_id/facility_id/resident_id on save. Per-resident PNI carve-outs are kept.
 *
 *    CHECK AMOUNT + HELD REMAINDER (single resident only). The header carries the
 *    PHYSICAL check amount. It is seeded to Σ allocations + Σ PNI and stays glued
 *    to it until the operator types, so a check that allocates exactly behaves
 *    byte-for-byte as it always has. When a SINGLE resident is on the check the
 *    field is editable, and anything the operator enters ABOVE the allocations is
 *    held as that resident's cash on account — one AccountingPayment with
 *    invoice_id = null — exactly as the deposit-match path has always done.
 *    The field is read-only (and the amount therefore exact) whenever a hold is
 *    impossible: more than one resident on the check (a remainder has no single
 *    owner), "Cash — not deposited", or any PNI carve.
 *
 * 2. DEPOSIT MATCH (bankTransaction != null). Unchanged: a single bank deposit
 *    lands in ONE account (one LLC), so the resident's subtotal must fully
 *    reconcile (invoices + cash on account) and the deposit flips to reconciled on
 *    success. This path is single-LLC by nature and is intentionally NOT affected
 *    by the multi-LLC rebuild.
 *
 * One shared check_group_id links every row a single check produces (payments +
 * PNI txns) when the check yields more than one linked row, so bank reconciliation
 * can exact-sum match each per-account deposit. A lone single-invoice, no-PNI
 * payment needs no group (check_group_id stays null).
 */
export default function PostPaymentSplitDialog({ open, onOpenChange, residentId, resident, invoices = [], facilityMap = {}, payerAliases = [], bankTransaction = null, prefillInvoice = null, prefillInvoices = null, onPosted = null }) {
  const isDepositMatch = !!bankTransaction;
  const qc = useQueryClient();
  const { toast } = useToast();

  // Invoices to pre-allocate on open. The row-level "Post Payment" fast path
  // passes ONE (`prefillInvoice`); the deposit-matching candidate picker passes
  // the whole SET the operator selected (`prefillInvoices`). Normalized to a
  // list here so the reset effect below has a single shape to seed from — this
  // is prefill only and changes nothing about how payments are written.
  // Callers must keep the array's identity stable (memoize it); the reset effect
  // depends on it.
  const prefillList = useMemo(
    () => (Array.isArray(prefillInvoices) && prefillInvoices.length > 0
      ? prefillInvoices
      : prefillInvoice ? [prefillInvoice] : []),
    [prefillInvoices, prefillInvoice],
  );

  // Step: "entry" | "overpayment_prompt". The prompt is reached from BOTH paths —
  // deposit-match (remainder per resident section) and manual (single-resident
  // check amount above the allocations) — and renders a different body for each.
  const [step, setStep] = useState("entry");

  // ── Check HEADER (once per physical check) ─────────────────────────────────
  const [payerAliasId, setPayerAliasId] = useState("");
  const [paymentDate, setPaymentDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [method, setMethod] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [glCode, setGlCode] = useState("");
  // Deposit-match only: the matched deposit's LLC + bank account.
  const [llcId, setLlcId] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  // Manual only: per-LLC Reference / Check Number (keyed by llc_id). Empty → falls
  // back to the top-level referenceNumber on save.
  const [sectionRefs, setSectionRefs] = useState({});
  // Manual only: "Cash — not deposited" — the check was cashed and the cash kept
  // (owner draw / 1099). It still settles the invoice(s) but never hits the bank,
  // so it is excluded from deposit matching. Mutually exclusive with PNI carves.
  const [cashNotDeposited, setCashNotDeposited] = useState(false);
  const [cashedByChoice, setCashedByChoice] = useState(""); // "mark" | "javier" | "other"
  const [cashedByOther, setCashedByOther] = useState("");
  // Manual only: the PHYSICAL check amount. `manualCheckTouched` records whether
  // the operator has typed in it — until they do, the field is auto-seeded from
  // Σ allocations + Σ PNI and the math reads that sum directly, so an untouched
  // dialog behaves exactly as it did before this field existed.
  const [manualCheckInput, setManualCheckInput] = useState("");
  const [manualCheckTouched, setManualCheckTouched] = useState(false);
  // Posting error shown INLINE (in addition to the toast) so a save-blocking
  // message the operator must act on — e.g. a resident with no LLC on their
  // record, which blocks their PNI carve — does not just slide away.
  const [postError, setPostError] = useState(null);

  // ── Resident SECTIONS ──────────────────────────────────────────────────────
  // { residentId, resident, subtotal(str), allocations {invoiceId: str}, pniEnabled, pniAmount(str) }
  const [sections, setSections] = useState([]);
  const [showPaid, setShowPaid] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");

  // Attachments (shared proof of payment for the whole check). The picker (and
  // its camera input) lives in AttachImageButtons — no local refs needed here.
  const [attachments, setAttachments] = useState([]);

  // Reset on open. Seed the first section from the resident this dialog was
  // opened for; pre-allocate every invoice in `prefillList` at its balance and
  // preset the payer from the first (the row-level "Post Payment" fast path
  // passes one invoice, the deposit-match candidate picker passes the selected set).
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
    const prefillAmt = (inv) => Number(inv?.balance ?? inv?.total ?? 0) || 0;
    const prefillBal = Math.round(prefillList.reduce((s, inv) => s + prefillAmt(inv), 0) * 100) / 100;
    setTotalAmount(
      isDepositMatch ? String(Math.abs(Number(bankTransaction.amount) || 0))
      : prefillList.length > 0 ? String(prefillBal)
      : ""
    );
    setPayerAliasId(prefillList[0]?.payer_alias_id || "");
    setNotes("");
    setGlCode("");
    setLlcId("");
    setBankAccountId("");
    setSectionRefs({});
    setCashNotDeposited(false);
    setCashedByChoice("");
    setCashedByOther("");
    setManualCheckInput("");
    setManualCheckTouched(false);
    setPostError(null);
    setShowPaid(false);
    setPickerOpen(false);
    setPickerQuery("");
    setAttachments([]);
    setSections(residentId
      ? [{
          residentId,
          resident,
          subtotal: "",
          allocations: Object.fromEntries(prefillList.map(inv => [inv.id, String(prefillAmt(inv))])),
          pniEnabled: false,
          pniAmount: "",
          pniLlcId: "",
        }]
      : []);
    // `resident` is intentionally excluded: residentId keys the section, and
    // including the prop object would reset the dialog (wiping added residents /
    // allocations) whenever the parent refetches.
  }, [open, isDepositMatch, bankTransaction, residentId, prefillList]);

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

  // Derived LLC per section resident (source-of-truth chain) — the resident's
  // CURRENT llc, used to sort the current home's section first.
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

  // The opened resident's current llc (first section) — drives the deposit-match
  // LLC anchor and the manual bucket sort (current home first).
  const firstSectionLlc = sectionLlcMap[sections[0]?.residentId] || null;
  const currentLlcId = firstSectionLlc || resident?.llc_id || null;

  // Residents for the "Add Resident" picker — any resident (a single check can
  // pay invoices across LLCs, so the picker is not LLC-restricted), fetched
  // lazily when the picker opens, sorted by last name. Already-added residents
  // are excluded client-side (below).
  const { data: eligibleResidents = [], isFetching: pickerFetching } = useQuery({
    queryKey: ["residents", "split-picker-all"],
    queryFn: () => filterAll("Resident", {}, "last_name"),
    enabled: open && pickerOpen && !isDepositMatch,
    staleTime: 60000,
  });

  // Deposit-match only: ACTIVE bank accounts for the matched deposit's LLC.
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", llcId, "active-only"],
    queryFn: () => llcId ? base44.entities.BankAccount.filter({ llc_id: llcId, active: true }) : Promise.resolve([]),
    enabled: isDepositMatch && !!llcId && method !== "cash_check_undeposited",
  });

  // LLC names for the section labels ("LLC-0003 — Golden Heritage Senior Care LLC").
  const { data: llcList = [] } = useQuery({
    queryKey: ["llcs", "post-payment-labels"],
    queryFn: () => listAll("LLC", "llc_id"),
    enabled: open,
    staleTime: 60000,
  });
  const llcNameById = useMemo(() => {
    const m = {};
    for (const l of llcList) if (l?.llc_id) m[l.llc_id] = l.name;
    return m;
  }, [llcList]);

  // Fetch Chart of Accounts for GL Code dropdown (keyed on the current-home llc).
  const coaLlcId = isDepositMatch ? llcId : currentLlcId;
  const { data: coaCodes = [] } = useQuery({
    queryKey: ["chart-of-accounts", coaLlcId],
    // The chart of accounts (expense_category) is shared by every company: it has no llc_id column.
    // Filtering on llc_id made every read fail, so the GL Code list was always empty.
    queryFn: () => filterAll("ChartOfAccounts", { active: true }, "code"),
    enabled: !!coaLlcId,
  });

  const parsedTotal = parseFloat(totalAmount) || 0;
  const singleSection = sections.length === 1;

  // In the deposit-match single-section case the resident subtotal IS the header
  // deposit total (no separate subtotal field).
  const subtotalOf = (sec) => (singleSection ? parsedTotal : (parseFloat(sec.subtotal) || 0));

  // Deposit-match: auto-populate the header LLC from the resident's current llc.
  useEffect(() => {
    if (!open || !isDepositMatch || llcId) return;
    if (firstSectionLlc) setLlcId(firstSectionLlc);
    else if (invoices?.find(i => i.llc_id)?.llc_id) setLlcId(invoices.find(i => i.llc_id).llc_id);
  }, [open, isDepositMatch, llcId, firstSectionLlc, invoices]);

  // Deposit-match: auto-select the lone active bank account for the LLC.
  useEffect(() => {
    if (!isDepositMatch) return;
    if (!llcId) { setBankAccountId(""); return; }
    if (bankAccounts.length === 1) { setBankAccountId(bankAccounts[0].id); return; }
    setBankAccountId(prev => (bankAccounts.some(ba => ba.id === prev) ? prev : ""));
  }, [isDepositMatch, llcId, bankAccounts]);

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

  // ── Per-section derived data (used by the deposit-match render + submit, and
  //    as the invoice source for the manual LLC buckets) ────────────────────────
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

  // ── Deposit-match whole-check reconciliation and guards ──────────────────────
  const reconciliation = computeCheckReconciliation({
    checkTotal: parsedTotal,
    sectionSplits: sectionData.map(d => d.split),
  });
  const anyRemainder = sectionData.some(d => d.split.hasRemainder);
  const anyOverAllocated = sectionData.some(d => d.split.isOverAllocated);
  const hasAllocationErrors = sectionData.some(d => Object.keys(d.allocationErrors).length > 0);
  const hasPniInvalid = sectionData.some(d => d.sec.pniEnabled && !d.split.pniValid);

  const totalAllocatedAll = sectionData.reduce((s, d) => s + d.allocated, 0);
  const totalPniAll = sectionData.reduce((s, d) => s + d.pni, 0);
  const totalRemainderAll = sectionData.reduce((s, d) => s + (d.split.hasRemainder ? d.split.remainder : 0), 0);

  // ── Manual path: active bank accounts for every LLC that owns a loaded invoice,
  //    indexed by llc_id. Routing is per-invoice, so we need each LLC's account. ─
  const manualInvoiceLlcIds = useMemo(() => {
    if (isDepositMatch) return [];
    const s = new Set();
    for (const d of sectionData) for (const inv of d.secInvoices) if (inv?.llc_id) s.add(inv.llc_id);
    return [...s].sort();
  }, [isDepositMatch, sectionData]);

  const { data: activeBankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", "active-multi", manualInvoiceLlcIds.join(",")],
    queryFn: () => manualInvoiceLlcIds.length
      ? base44.entities.BankAccount.filter({ llc_id: { $in: manualInvoiceLlcIds }, active: true })
      : Promise.resolve([]),
    enabled: open && !isDepositMatch && manualInvoiceLlcIds.length > 0,
    staleTime: 60000,
  });
  const bankAccountsByLlc = useMemo(() => {
    const m = {};
    for (const ba of activeBankAccounts) { (m[ba.llc_id] = m[ba.llc_id] || []).push(ba); }
    return m;
  }, [activeBankAccounts]);

  // ── Manual path: the pooled invoices grouped BY llc_id ───────────────────────
  // Each bucket is one deposit to one LLC's bank account. Rows carry their owning
  // resident so a multi-resident check can label every line, and the flat
  // allocation lives in that resident's section (keyed by invoice id).
  const llcBuckets = useMemo(() => {
    if (isDepositMatch) return [];
    const byLlc = new Map();
    const addRow = (inv, rid, resObj, kind) => {
      const key = inv?.llc_id || "";
      if (!byLlc.has(key)) byLlc.set(key, { eligible: [], settled: [] });
      const sec = sections.find(s => s.residentId === rid);
      const allocStr = sec?.allocations?.[inv.id] ?? "";
      byLlc.get(key)[kind].push({ inv, rid, resident: resObj, allocStr });
    };
    for (const d of sectionData) {
      for (const inv of d.eligible) addRow(inv, d.sec.residentId, d.sec.resident, "eligible");
      for (const inv of d.settled) addRow(inv, d.sec.residentId, d.sec.resident, "settled");
    }
    const buckets = [];
    for (const [key, grp] of byLlc) {
      const bLlcId = key || null;
      const accounts = bLlcId ? (bankAccountsByLlc[bLlcId] || []) : [];
      let allocated = 0;
      const allocationErrors = {};
      for (const row of grp.eligible) {
        const val = parseFloat(row.allocStr) || 0;
        allocated += val;
        if (val > (row.inv.balance || 0)) {
          allocationErrors[row.inv.id] = `Exceeds balance of $${(row.inv.balance || 0).toFixed(2)}`;
        }
      }
      buckets.push({
        llcId: bLlcId,
        name: bLlcId ? (llcNameById[bLlcId] || null) : null,
        eligible: grp.eligible,
        settled: grp.settled,
        accounts,
        allocated,
        allocationErrors,
      });
    }
    buckets.sort((a, b) => {
      if (a.llcId === currentLlcId) return -1;
      if (b.llcId === currentLlcId) return 1;
      return (a.llcId || "￿").localeCompare(b.llcId || "￿");
    });
    return buckets;
  }, [isDepositMatch, sectionData, sections, bankAccountsByLlc, llcNameById, currentLlcId]);

  const manualAllocatedTotal = llcBuckets.reduce((s, b) => s + b.allocated, 0);
  const manualPniTotal = sectionData.reduce((s, d) => s + d.pni, 0);
  const manualGrandTotal = manualAllocatedTotal + manualPniTotal;
  const manualHasAllocErrors = llcBuckets.some(b => Object.keys(b.allocationErrors).length > 0);
  // Only banked payments need a deposit account. Retained cash never reaches
  // bank matching, but its accounting rows still retain the correct LLC.
  const manualUnroutable = !cashNotDeposited && llcBuckets.some(b => b.allocated > 0 && b.accounts.length === 0);
  const manualPniInvalid = sectionData.some(d => d.sec.pniEnabled && !(d.pni > 0.005));

  // ── PNI section resolution ───────────────────────────────────────────────────
  // A resident's PNI carve must reconcile into the SAME LLC section's deposit it
  // is carved from — i.e. the section where that resident's resident's-portion
  // invoice is being paid — so per-account bank rec stays 1:1. (pni_transaction
  // has an llc_id column but no facility_id; routing is by llc_id, one active bank
  // account per LLC, exactly like accounting_payment.)
  //
  // Per resident, which llc do we attach the carve to?
  //   • the LLC(s) where the resident has an allocation > 0 (their portion being
  //     paid); if only one → that one.
  //   • more than one → default to the resident's CURRENT-home llc when it is
  //     among them; otherwise it is ambiguous and the user must pick (we never
  //     silently grab the first section).
  //   • no allocations yet → the single llc the resident has invoices in, else
  //     the current-home llc when present, else ambiguous.
  const residentLlcInfo = useMemo(() => {
    if (isDepositMatch) return {};
    const info = {};
    const ensure = (rid) => (info[rid] = info[rid] || { withInvoices: new Set(), withAlloc: new Set() });
    for (const bucket of llcBuckets) {
      const llc = bucket.llcId;
      for (const row of [...bucket.eligible, ...bucket.settled]) ensure(row.rid).withInvoices.add(llc);
      for (const row of bucket.eligible) {
        if (parseFloat(row.allocStr) > 0) ensure(row.rid).withAlloc.add(llc);
      }
    }
    return info;
  }, [isDepositMatch, llcBuckets]);

  const pniTargets = useMemo(() => {
    const out = {};
    if (isDepositMatch) return out;
    for (const d of sectionData) {
      const rid = d.sec.residentId;
      const info = residentLlcInfo[rid] || { withInvoices: new Set(), withAlloc: new Set() };
      const allocLlcs = [...info.withAlloc];
      const invoiceLlcs = [...info.withInvoices];
      const currentLlc = sectionLlcMap[rid] || null;
      const explicit = d.sec.pniLlcId || null;
      // Where the resident's portion is being PAID; else where they have invoices.
      const candidates = allocLlcs.length ? allocLlcs : invoiceLlcs;

      let llcId = null;
      let ambiguous = false;
      if (explicit && candidates.includes(explicit)) {
        llcId = explicit;
      } else if (candidates.length === 1) {
        llcId = candidates[0];
      } else if (candidates.length > 1) {
        if (currentLlc && candidates.includes(currentLlc)) llcId = currentLlc; // default current-home
        else ambiguous = true;                                                 // must pick, never guess
      } else {
        // No invoices at all on the check for this resident — fall back to their
        // current home; if that too is unknown it is ambiguous.
        llcId = currentLlc || null;
        if (!llcId) ambiguous = true;
      }

      const hasBank = !!llcId && (bankAccountsByLlc[llcId] || []).length > 0;
      out[rid] = { llcId, ambiguous, resolved: !!llcId && !ambiguous, candidates, hasBank };
    }
    return out;
  }, [isDepositMatch, sectionData, residentLlcInfo, sectionLlcMap, bankAccountsByLlc]);

  // Cash kept outside the bank does not require an active bank account;
  // LLC ownership must still resolve and agree with the resident record.
  const manualPniUnrouted = sectionData.some(d => {
    if (!d.sec.pniEnabled || !(d.pni > 0.005)) return false;
    const t = pniTargets[d.sec.residentId];
    return !t || !t.resolved || (pniCashNeedsBank({ cashNotDeposited }) && !t.hasBank);
  });

  // ── Cash — not deposited (manual only) ──────────────────────────────────────
  // The flag applies to the WHOLE physical check, including its PNI carve.
  // Invoice and PNI portions are distinct rows sharing one check_group_id.
  const anyPniEnabled = sections.some(s => s.pniEnabled);
  const { cashTakenBy, cashDisposition } = cashCustodyFromChoice(cashNotDeposited, cashedByChoice, cashedByOther);
  // Valid when off, or when a cashed-by is chosen (and "Other" carries a name).
  const cashSelectionValid =
    !cashNotDeposited ||
    (!!cashedByChoice &&
      (cashedByChoice !== "other" || cashedByOther.trim().length > 0) &&
      !!cashTakenBy) &&
    pniCashCustodyValid({ cashNotDeposited, hasPni: anyPniEnabled, cashTakenBy, cashDisposition });

  // facility_id → clean home name, for the "Home {facility}" part of the notes
  // stamp written by applyDepositAcrossInvoices (strips the UI-only #NN prefix).
  const cashFacilityNameById = useMemo(() => {
    const m = {};
    for (const [id, f] of Object.entries(facilityMap || {})) {
      m[id] = formatFacilityDisplayName(f?.name || "") || (f?.name || id);
    }
    return m;
  }, [facilityMap]);

  // ── Manual: check amount vs allocations, and the held remainder ─────────────
  // A remainder is held as ONE resident's cash on account, so it only exists on a
  // SINGLE-resident check: with two residents on the paper there is no honest way
  // to say whose the leftover is, and splitting it is a guess. It is also
  // incompatible with "Cash — not deposited" (that cash never reaches a bank, so
  // there is nothing to sit on account) and with a PNI carve (the carve is
  // already the answer to "what is the extra for"). In every one of those cases
  // the field is read-only and pinned to Σ allocations + Σ PNI, which is exactly
  // the behaviour this dialog had before — there is no new way to get stuck.
  const manualSingleResident = !isDepositMatch && sections.length === 1;
  const manualHoldBlockedReason = isDepositMatch ? null
    : !manualSingleResident ? "Multi-resident checks must allocate exactly — a remainder has no single owner to hold it for."
    : cashNotDeposited ? "Cash — not deposited never reaches a bank, so nothing can be held on account."
    : anyPniEnabled ? "A PNI carve already accounts for the extra, so no remainder can be held."
    : null;
  const manualHoldEligible = manualSingleResident && !manualHoldBlockedReason;

  // The amount the math uses. Only an EDITED value on a hold-eligible check can
  // diverge from the computed sum; everything else reads the sum itself (not the
  // seeded string), so allocation edits are reflected with no one-render lag.
  const manualCheckAmount = (manualHoldEligible && manualCheckTouched)
    ? (parseFloat(manualCheckInput) || 0)
    : manualGrandTotal;

  // Same helper, same half-cent epsilon, as the deposit-match sections.
  const manualSplit = computeSectionSplit({
    subtotal: manualCheckAmount,
    allocated: manualAllocatedTotal,
    pniPortion: manualPniTotal,
  });
  const manualOverAllocated = !isDepositMatch && manualSplit.isOverAllocated;
  const manualWillHold = manualHoldEligible && manualSplit.hasRemainder;
  const manualRemainder = manualWillHold ? manualSplit.remainder : 0;

  // PREVIEW ONLY — what the confirmation screen tells the operator the held cash
  // will be attributed to. The authoritative derivation runs at post time in
  // runManualPost (it can also consult the assignment chain, which needs a
  // fetch); this reads the same first allocated invoice so the two agree, and
  // says nothing rather than guessing when there is no allocation to read.
  const manualHeldFacilityId = useMemo(() => {
    if (!manualWillHold) return null;
    for (const b of llcBuckets) {
      for (const row of b.eligible) {
        if (parseFloat(row.allocStr) > 0) return row.inv?.facility_id || null;
      }
    }
    return sections[0]?.resident?.assigned_facility_id || null;
  }, [manualWillHold, llcBuckets, sections]);

  // Keep the visible field seeded while it is untouched, and snap it back the
  // moment a hold stops being possible (e.g. the operator enables PNI after
  // entering an over-amount) so the displayed number can never contradict what
  // will actually be posted.
  useEffect(() => {
    if (!open || isDepositMatch) return;
    if (manualCheckTouched && manualHoldEligible) return;
    if (manualCheckTouched) setManualCheckTouched(false);
    setManualCheckInput(manualGrandTotal > 0 ? manualGrandTotal.toFixed(2) : "");
  }, [open, isDepositMatch, manualCheckTouched, manualHoldEligible, manualGrandTotal]);

  const manualCanSubmit =
    !isDepositMatch &&
    // The CHECK amount, not the allocation sum: a pure prepayment allocates
    // nothing and is entirely held, and must still be postable.
    manualCheckAmount > 0 &&
    !manualOverAllocated &&
    !!method &&
    !!paymentDate &&
    sections.length > 0 &&
    !manualHasAllocErrors &&
    !manualUnroutable &&
    !manualPniInvalid &&
    !manualPniUnrouted &&
    cashSelectionValid;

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

  // Deposit-match auto-fill (oldest first, up to the section's invoice budget).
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

  // Manual auto-fill: pay every eligible invoice in this LLC section in full.
  const handleAutoFillBucket = (bucket) => {
    const byResident = {};
    for (const row of bucket.eligible) {
      (byResident[row.rid] = byResident[row.rid] || []).push(row);
    }
    setSections(prev => prev.map(s => {
      const rows = byResident[s.residentId];
      if (!rows || rows.length === 0) return s;
      const next = { ...s.allocations };
      for (const r of rows) next[r.inv.id] = (r.inv.balance || 0).toFixed(2);
      return { ...s, allocations: next };
    }));
  };

  const handlePickResident = async (res) => {
    if (!res?.id) return;
    if (sections.some(s => s.residentId === res.id)) {
      toast({ title: "Already added", description: `${residentName(res)} is already on this check.` });
      return;
    }
    // No single-LLC restriction: a check can pay invoices across LLCs and each
    // invoice routes to its own LLC's bank account.
    setSections(prev => [...prev, {
      residentId: res.id,
      resident: res,
      subtotal: "",
      allocations: {},
      pniEnabled: false,
      pniAmount: "",
      pniLlcId: "",
    }]);
    setPickerOpen(false);
    setPickerQuery("");
  };

  const pickerResults = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const added = new Set(sectionResidentIds);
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
    // Already-uploaded items keep their URL; only fresh Files need uploading.
    // Both go through the shared uploadPaymentProofs helper (same bucket + path
    // convention the Edit Payment flow reuses).
    const results = [];
    const pending = [];
    for (const item of attachments) {
      if (item.url) results.push(item.url);
      else pending.push(item.file);
    }
    if (pending.length) {
      const uploaded = await uploadPaymentProofs(pending, residentId);
      results.push(...uploaded);
    }
    return results;
  };

  // Deposit-match submit gate (full-amount reconcile).
  const canSubmit =
    parsedTotal > 0 &&
    method &&
    paymentDate &&
    sections.length > 0 &&
    !hasAllocationErrors &&
    !hasPniInvalid &&
    reconciliation.isBalanced;

  // P&I check (2026-12-16 collections meeting): money about to be posted as P&I
  // for a resident with a payment arrangement or a past-due balance needs a
  // yes first. It is a prompt, never a block: a failed read means no prompt.
  const pniResidentIds = sectionData.filter(d => d.pni > 0.005).map(d => d.sec.residentId);
  const pniCheck = usePniPostingCheck(pniResidentIds, open);
  const pniConfirmed = () => {
    const today = todayLA();
    const warnings = sectionData.filter(d => d.pni > 0.005).map(d => {
      const info = pniCheck.data?.[d.sec.residentId];
      if (!info) return null;
      const allocations = Object.fromEntries(
        Object.entries(d.sec.allocations || {}).map(([id, v]) => [id, parseFloat(v) || 0]));
      return pniPostingWarning({ residentName: residentName(d.sec.resident), plans: info.plans,
        invoices: info.invoices, allocations, today });
    });
    return confirmPniPosting(warnings);
  };

  const handleSubmitClick = () => {
    if ((isDepositMatch ? canSubmit : manualCanSubmit) && !pniConfirmed()) return;
    if (isDepositMatch) {
      if (!canSubmit) return;
      if (anyRemainder) setStep("overpayment_prompt");
      else submitMutation.mutate({ holdRemainders: false });
      return;
    }
    if (!manualCanSubmit) return;
    // Same two-step as deposit-match: money that is about to sit unapplied gets
    // an explicit confirmation before it is written.
    if (manualWillHold) setStep("overpayment_prompt");
    else submitMutation.mutate({ holdRemainders: false });
  };

  const facilityLabel = (facilityId) => {
    const fac = facilityMap[facilityId];
    if (!fac) return null;
    return fac.home_number ? `#${fac.home_number} ${fac.name}` : fac.name;
  };

  // Facility a deposit-match section's held remainder is attributed to — the
  // single facility used across its allocations, else the resident's assigned
  // facility (deposit-match is single-LLC by nature).
  const sectionRemainderFacilityId = (d) => {
    const ids = Object.keys(d.sec.allocations).filter(id => parseFloat(d.sec.allocations[id]) > 0);
    const facs = [...new Set(
      ids.map(id => d.secInvoices.find(i => i.id === id)?.facility_id).filter(Boolean)
    )];
    if (facs.length === 1) return facs[0];
    return d.sec.resident?.assigned_facility_id || null;
  };

  // ── MANUAL posting: one accounting_payment per invoice, each stamped with the
  //    invoice's OWN llc_id/facility_id/resident_id (via applyDepositAcrossInvoices),
  //    grouped per LLC so each deposit carries its own reference / check number,
  //    all sharing one check_group_id. Per-resident PNI carves share the group. ──
  const runManualPost = async ({ user, attachmentUrls, holdRemainders }) => {
    // One posting plan per LLC bucket.
    const bucketPlans = llcBuckets.map(b => {
      const lines = b.eligible
        .filter(r => parseFloat(r.allocStr) > 0)
        .map(r => ({ invoice: r.inv, amount: parseFloat(r.allocStr) }));
      return { bucket: b, lines };
    }).filter(p => p.lines.length > 0);

    // PNI carve rows — one per resident section that enabled a PNI deposit.
    const pniSections = sectionData.filter(d => d.pni > 0);

    // Re-checked here rather than trusted from the caller: the mutation argument
    // says the operator confirmed, the eligibility says it is actually allowed.
    const willHold = !!holdRemainders && manualWillHold && manualRemainder > 0.005;

    const totalAllocationRows = bucketPlans.reduce((n, p) => n + p.lines.length, 0);
    const totalPniRows = pniSections.length;
    // The held row is a payment row too, so it counts toward "does this check
    // produce more than one linked row" — same as the deposit-match path.
    const totalPaymentRows = totalAllocationRows + (willHold ? 1 : 0);
    const checkGroupId = needsCheckGroupId({ paymentRowCount: totalPaymentRows, pniRowCount: totalPniRows })
      ? genCheckGroupId()
      : null;

    const isMultiResident = new Set(sections.map(s => s.residentId)).size > 1;
    const multiNote = isMultiResident
      ? `Part of multi-resident check ${referenceNumber ? `#${referenceNumber}` : "(no ref)"}${checkGroupId ? ` (group ${checkGroupId})` : ""}.`
      : "";

    // ── ATOMICITY ──────────────────────────────────────────────────────────────
    // No DB transaction spans these writes, so track every row created and, on any
    // failure, undo them all (restore invoice balances, delete rows) so the check
    // never lands half-posted across LLCs.
    const createdPayments = []; // { id, invoice }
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
      // PNI carves first (per resident) — carved out of that resident's portion.
      // The SECTION (pniTargets) decides which LLC's bank account the carve is
      // routed to and which check number it follows; the ROW's llc_id is stamped
      // from the RESIDENT record (resident.llc_id), the single authority for a
      // PNI transaction — never from the section's chosen LLC, a facility or the
      // page. The two must agree: if the operator routed a resident's PNI carve
      // to a different company than their record says, posting is refused
      // rather than stamping something other than what was chosen. (A NULL /
      // foreign llc_id on a PNI row is how one company's money got offered
      // against another company's bank deposit in reconciliation.)
      for (const d of pniSections) {
        const rid = d.sec.residentId;
        const target = pniTargets[rid];
        if (!target || !target.llcId) {
          throw new Error(`Cannot route ${residentName(d.sec.resident)}'s PNI deposit — no LLC section resolved. Allocate their resident's-portion invoice, or choose the LLC for the PNI deposit.`);
        }
        const residentLlc = await requireResidentLlcId(rid, d.sec.resident);
        if (residentLlc !== target.llcId) {
          throw new Error(`${residentName(d.sec.resident)}'s resident record is on ${residentLlc}, but this PNI deposit is routed to ${target.llcId}. A PNI row carries the resident's LLC only — fix the resident's LLC or the routing before posting.`);
        }
        const pniRef = (sectionRefs[target.llcId] || "").trim() || referenceNumber;
        const payerAlias = payerAliases.find(a => a.id === payerAliasId) || null;
        const pniTxn = await base44.entities.PniTransaction.create({
          resident_id: rid,
          llc_id: residentLlc,
          txn_type: "deposit",
          amount: d.pni,
          transaction_date: paymentDate,
          description: `PNI portion of check${pniRef ? ` #${pniRef}` : ""}`,
          source_name: payerAlias?.alias || undefined,
          reference_number: pniRef || undefined,
          payment_method: method,
          check_group_id: checkGroupId,
          notes: cashNotDeposited
            ? `CASH NOT DEPOSITED — cashed by ${cashTakenBy} (${cashDisposition === "owner_draw" ? "owner draw" : "1099"}); excluded from bank reconciliation.`
            : undefined,
          ...pniCashFields({ cashNotDeposited, cashTakenBy, cashDisposition }),
          created_by_email: user?.email ?? null,
        });
        createdPniTxns.push(pniTxn.id);
      }

      const pniGroupNote = totalPniRows > 0
        ? `Check includes ${totalPniRows} PNI deposit${totalPniRows === 1 ? "" : "s"}${checkGroupId ? ` (group ${checkGroupId})` : ""}.`
        : "";

      const cashAuditNote = cashNotDeposited
        ? `CASH NOT DEPOSITED — cashed by ${cashTakenBy || "unknown"} (${cashDisposition === "owner_draw" ? "owner draw" : "1099"}); excluded from bank reconciliation.`
        : "";

      // One deposit per LLC bucket → its own reference / check number.
      for (const { bucket, lines } of bucketPlans) {
        const bucketRef = (sectionRefs[bucket.llcId] || "").trim() || referenceNumber;
        const groupAuditNote = [multiNote, pniGroupNote, cashAuditNote].filter(Boolean).join(" ");

        const { payments: createdRows } = await applyDepositAcrossInvoices({
          deposit: null,
          lines,
          method,
          reference: bucketRef,
          paymentDate,
          user,
          notes,
          attachmentUrls,
          reconcileDeposit: false,
          checkGroupId,
          groupAuditNote,
          cashNotDeposited,
          cashTakenBy,
          cashDisposition,
          facilityNameById: cashFacilityNameById,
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
      }

      // ── HELD REMAINDER — cash on account (single resident) ──────────────────
      // Mirrors the deposit-match willHold block: ONE AccountingPayment with
      // invoice_id = null, which ApplyPaymentDialog later draws from.
      //
      // llc_id AND facility_id MUST both land on it, and this is not cosmetic:
      //   • ApplyPaymentDialog decides which invoices this cash may pay from the
      //     SET of llc_ids on the held rows — and reads an EMPTY set as "no
      //     restriction", so a null llc_id silently offers the money cross-LLC.
      //   • StatementsTab attributes a payment to a facility via
      //     payment.facility_id, falling back to its invoice — and a held row has
      //     no invoice, so a null facility_id drops the cash out of every
      //     facility-scoped statement and report.
      // So they are taken as a PAIR from the allocated invoice, fall back to the
      // resident's assignment chain only when nothing was allocated (a pure
      // prepayment), and if neither yields both we refuse to post rather than
      // write a half-attributed row — the throw lands in cleanup() below and the
      // whole check is rolled back.
      if (willHold) {
        const heldSec = sections[0];
        const heldResidentId = heldSec?.residentId;
        const firstInvoice = bucketPlans[0]?.lines?.[0]?.invoice || null;

        let heldLlcId = firstInvoice?.llc_id || null;
        let heldFacilityId = firstInvoice?.facility_id || null;
        if (!heldLlcId || !heldFacilityId) {
          const resolved = await resolveResidentLlc(heldResidentId, facilityMap);
          if (!heldLlcId) heldLlcId = resolved.llcId || null;
          if (!heldFacilityId && resolved.facilityId) {
            // Only accept a fallback facility that belongs to the SAME llc as the
            // row, so the pair can never straddle two entities.
            const facLlc = facilityMap[resolved.facilityId]?.llc_id || null;
            if (!heldLlcId || !facLlc || facLlc === heldLlcId) heldFacilityId = resolved.facilityId;
          }
        }
        if (!heldLlcId || !heldFacilityId) {
          throw new Error(
            `Can't hold $${manualRemainder.toFixed(2)} as cash on account for ${residentName(heldSec?.resident)} — no ${!heldLlcId ? "LLC" : "facility"} could be resolved from the allocated invoice or their active assignment. Allocate one of their invoices, or fix their placement, then post again.`
          );
        }

        // Same reference the LLC's own deposit carries, so bank reconciliation
        // still exact-sum matches that account's total.
        const heldRef = (sectionRefs[heldLlcId] || "").trim() || referenceNumber;

        const heldPayment = await base44.entities.AccountingPayment.create({
          invoice_id: null,
          status: "completed",
          resident_id: heldResidentId,
          check_group_id: checkGroupId || undefined,
          amount: Math.abs(manualRemainder),
          payment_date: paymentDate,
          method,
          reference_number: heldRef || undefined,
          notes: `Unapplied payment (cash on account)${heldRef ? ` — Ref ${heldRef}` : ""}${
            totalAllocationRows ? `. Remainder after applying $${manualAllocatedTotal.toFixed(2)} to invoice(s).` : "."
          }${notes ? ` ${notes}` : ""}`,
          posted_by_email: user?.email,
          attachment_urls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
          customer_id: firstInvoice?.customer_id,
          payer_alias_id: payerAliasId || firstInvoice?.payer_alias_id,
          llc_id: heldLlcId,
          facility_id: heldFacilityId,
        });
        createdPayments.push({ id: heldPayment.id, invoice: null });

        await logBillingAudit({
          resident_id: heldResidentId,
          entity_type: "Payment",
          entity_id: heldPayment.id,
          action: "payment_unapplied",
          notes: `Unapplied payment of $${Math.abs(manualRemainder).toFixed(2)} held as cash on account${heldRef ? ` (Ref: ${heldRef})` : ""}. Facility: ${facilityMap[heldFacilityId]?.name || heldFacilityId}. Check amount $${manualCheckAmount.toFixed(2)} less $${manualAllocatedTotal.toFixed(2)} allocated${checkGroupId ? ` (group ${checkGroupId})` : ""}.`,
          performed_by: displayActor(user),
        });
      }
    } catch (postErr) {
      await cleanup();
      throw postErr;
    }

    // Sync each touched resident's CollectionCase balance (best-effort).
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
      holdRemainders: willHold,
      residentCount: distinctResidentIds.length,
      appliedTotal: manualAllocatedTotal,
      heldTotal: willHold ? manualRemainder : 0,
      pniTotal: manualPniTotal,
      closedCount,
      // Invoice allocations only — the held row is reported by heldTotal.
      allocCount: totalAllocationRows,
      llcCount: bucketPlans.length,
      // For the envelope pickup step, which runs only after this returns.
      checkGroupId,
      paymentIds: createdPayments.map(p => p.id),
    };
  };

  const submitMutation = useMutation({
    onMutate: () => setPostError(null),
    mutationFn: async ({ holdRemainders }) => {
      const user = await resolveCurrentActor(base44);
      const attachmentUrls = attachments.length > 0 ? await uploadAttachments() : [];

      // ── MANUAL path (multi-LLC, per-invoice routing) ──────────────────────────
      // Envelope pickup tasks are raised only AFTER every payment row above is
      // written; a task failure comes back as a warning and never undoes money.
      if (!isDepositMatch) {
        return await writeThenPickup(
          () => runManualPost({ user, attachmentUrls, holdRemainders }),
          async (res) => {
            if (!shouldCreatePickupTasks(null, { cash_not_deposited: cashNotDeposited, cash_taken_by: cashTakenBy })) return;
            await createEnvelopePickupTasks(base44, {
              checkGroupId: res.checkGroupId,
              paymentId: res.paymentIds[0],
              actor: user,
            });
          },
        );
      }

      // ── DEPOSIT-MATCH path (unchanged: single-LLC, full-amount reconcile) ─────
      const isMultiResident = sections.length > 1;

      const plans = sectionData.map((d) => {
        const activeAllocations = d.eligible
          .filter(inv => parseFloat(d.sec.allocations[inv.id]) > 0)
          .map(inv => ({ invoice: inv, amount: parseFloat(d.sec.allocations[inv.id]) }));
        const willHold = holdRemainders && d.split.remainder > 0.005;
        return { d, activeAllocations, willHold };
      });

      const totalPaymentRows = plans.reduce((n, p) => n + p.activeAllocations.length + (p.willHold ? 1 : 0), 0);
      const totalPniRows = plans.filter(p => p.d.pni > 0).length;
      const checkGroupId = needsCheckGroupId({ paymentRowCount: totalPaymentRows, pniRowCount: totalPniRows })
        ? genCheckGroupId()
        : null;

      const multiNote = isMultiResident
        ? `Part of multi-resident check ${referenceNumber ? `#${referenceNumber}` : "(no ref)"}${checkGroupId ? ` (group ${checkGroupId})` : ""}.`
        : "";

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

          if (d.pni > 0) {
            // llc_id from the RESIDENT record — this path used to write NULL,
            // which is where the unattributed live rows came from. The carve is
            // being linked to THIS bank deposit, so the resident's LLC must be
            // the deposit's LLC: anything else links one company's PNI money to
            // another company's bank account, and is refused.
            const residentLlc = await requireResidentLlcId(rid, d.sec.resident);
            const depositLlc = String(bankTransaction?.llc_id || "").trim();
            if (depositLlc && residentLlc !== depositLlc) {
              throw new Error(`${residentName(d.sec.resident)}'s resident record is on ${residentLlc}, but this bank deposit belongs to ${depositLlc}. Their PNI deposit can't be posted against it.`);
            }
            const payerAlias = payerAliases.find(a => a.id === payerAliasId) || null;
            const pniTxn = await base44.entities.PniTransaction.create({
              resident_id: rid,
              llc_id: residentLlc,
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

          if (plan.willHold) {
            const remainder = d.split.remainder;
            const facilityId = sectionRemainderFacilityId(d) || null;
            const firstInvoice = plan.activeAllocations[0]?.invoice;
            const heldLlcId = firstInvoice?.llc_id || llcId || (facilityId ? facilityMap[facilityId]?.llc_id : null) || null;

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

        if (isDepositMatch) {
          await markDepositReconciled(bankTransaction.id, user);
        }
      } catch (postErr) {
        await cleanup();
        throw postErr;
      }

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
      if (res.allocCount > 0) parts.push(`$${res.appliedTotal.toFixed(2)} applied across ${res.allocCount} invoice(s)${res.llcCount > 1 ? ` in ${res.llcCount} LLCs` : ""}.`);
      if (res.heldTotal > 0) parts.push(`$${res.heldTotal.toFixed(2)} held as cash on account.`);
      if (res.pniTotal > 0) parts.push(`$${res.pniTotal.toFixed(2)} to PNI deposit.`);
      if (res.residentCount > 1) parts.push(`${res.residentCount} residents.`);
      if (res.closedCount > 0) parts.push(`${res.closedCount} collection case${res.closedCount === 1 ? "" : "s"} auto-closed.`);
      toast({ title: "Payment posted", description: parts.join(" ") || "Payment recorded." });
      if (res.pickupWarning) {
        toast({ title: "Envelope pickup task not created", description: res.pickupWarning, variant: "destructive" });
      }
      // Optional: the collections queue logs its one payment_received effort
      // from these totals. Posting itself is unchanged.
      try { onPosted?.({ ...res, method, referenceNumber, paymentDate }); } catch { /* caller's problem, payment is posted */ }
      onOpenChange(false);
    },
    onError: (err) => {
      setStep("entry");
      setPostError(err?.message || "Could not post this payment.");
      toast({ title: "Error posting payment", description: err.message, variant: "destructive" });
    },
  });

  const llcOptionLabel = (id) => `${id}${llcNameById[id] ? ` — ${llcNameById[id]}` : ""}`;

  // A resident's PNI carve control. Rendered INSIDE the LLC section it routes to
  // when the target resolves, or — when it can't (the resident is paid across
  // multiple LLCs with no current-home tiebreak) — in an attention callout with
  // an explicit LLC picker so we never silently attach it to the wrong section.
  const renderPniBlock = (d) => {
    const rid = d.sec.residentId;
    const sec = d.sec;
    const t = pniTargets[rid] || {};
    const multiResident = sections.length > 1;
    const acctLabel = t.llcId ? (bankAccountsByLlc[t.llcId] || []).map(bankAccountLabel).join(", ") : "";
    const emphasize = sec.pniEnabled && t.ambiguous;
    return (
      <div key={`pni-${rid}`} className={`rounded-lg border p-3 ${emphasize ? "border-amber-300 bg-amber-50/40" : "border-indigo-200 bg-indigo-50/40"}`}>
        <label className="flex items-start gap-2.5 cursor-pointer">
          <Checkbox
            checked={sec.pniEnabled}
            onCheckedChange={(v) => updateSection(rid, { pniEnabled: !!v, ...(v ? {} : { pniAmount: "" }) })}
            className="mt-0.5"
          />
          <span className="text-sm">
            <span className="font-medium flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5 text-indigo-600" />
              {multiResident ? `${residentName(sec.resident)} — ` : ""}PNI deposit
            </span>
            <span className="text-xs text-muted-foreground">
              Carve a Personal &amp; Incidental deposit for this resident. {cashNotDeposited ? "The cash is kept outside the bank and recorded on the PNI ledger." : "It deposits into this LLC’s bank account and posts to the PNI ledger."} Both portions remain linked to this check.
            </span>
          </span>
        </label>

        {sec.pniEnabled && (
          <div className="mt-3 space-y-2">
            <div>
              <Label className="text-xs">PNI deposit amount *</Label>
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
              {!(d.pni > 0.005) && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5 mt-2">
                  ✗ PNI deposit must be more than $0.
                </p>
              )}
            </div>

            {t.ambiguous ? (
              <div>
                <Label className="text-xs">Deposit to LLC *</Label>
                {t.candidates && t.candidates.length > 0 ? (
                  <Select value={sec.pniLlcId || ""} onValueChange={v => updateSection(rid, { pniLlcId: v })}>
                    <SelectTrigger className="mt-1.5 h-8 text-sm">
                      <SelectValue placeholder="Choose the LLC for this PNI deposit…" />
                    </SelectTrigger>
                    <SelectContent>
                      {t.candidates.map(id => (
                        <SelectItem key={id} value={id}>{llcOptionLabel(id)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-xs text-amber-700 mt-1.5">
                    This resident has no invoice on this check to anchor the PNI deposit. Allocate one of their invoices so the PNI can route to that LLC's account.
                  </p>
                )}
                <p className="text-[11px] text-amber-700 mt-1">
                  This resident's portion is being paid across multiple LLCs — choose which LLC's account this PNI deposit belongs to.
                </p>
              </div>
            ) : (
              <p className="text-xs mt-1">
                {cashNotDeposited
                  ? <span className="text-muted-foreground">PNI cash retained outside the bank · {t.llcId ? llcOptionLabel(t.llcId) : "LLC not selected"}</span>
                  : t.hasBank
                  ? <span className="text-muted-foreground">→ Deposits to {t.llcId ? llcOptionLabel(t.llcId) : ""}{acctLabel ? ` · ${acctLabel}` : ""}</span>
                  : <span className="text-amber-700">No active bank account for {t.llcId} — this PNI deposit can't be routed.</span>}
              </p>
            )}
          </div>
        )}

        {multiResident && (
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="ghost" size="sm" className="h-6 text-xs text-muted-foreground hover:text-destructive" onClick={() => removeSection(rid)}>
              <Trash2 className="w-3.5 h-3.5 mr-1" />Remove {residentName(sec.resident)}
            </Button>
          </div>
        )}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-emerald-600" />
            {isDepositMatch ? "Match Deposit — Post Payment" : "Post Payment — Check"}
          </DialogTitle>
        </DialogHeader>

        {/* ── HOLD-REMAINDER CONFIRMATION — MANUAL (single resident) ──────────── */}
        {step === "overpayment_prompt" && !isDepositMatch && (
          <div className="space-y-4 py-2">
            <div className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-semibold text-amber-800">Unallocated amount will be held as cash on account</p>
                <p className="text-sm text-amber-700 mt-1">
                  Check amount: <strong>${manualCheckAmount.toFixed(2)}</strong> · Allocated: <strong>${manualAllocatedTotal.toFixed(2)}</strong> · To hold: <strong>${manualRemainder.toFixed(2)}</strong>
                </p>
              </div>
            </div>

            <div className="text-sm border rounded px-3 py-2 bg-slate-50">
              <div className="flex items-center justify-between">
                <span className="font-medium">{residentName(sections[0]?.resident)}</span>
                <span className="font-semibold text-emerald-700">${manualRemainder.toFixed(2)}</span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                <Building2 className="w-3 h-3 shrink-0" />
                {manualHeldFacilityId
                  ? <>Held for this resident at <strong>{facilityLabel(manualHeldFacilityId) || manualHeldFacilityId}</strong></>
                  : "Facility and LLC are resolved from the allocated invoice when you post"}
              </p>
            </div>

            <p className="text-xs text-muted-foreground">
              The unallocated amount is held as this resident&apos;s cash on account and can be applied to a later invoice from their Billing tab. It is stamped with the LLC and home the check was paid into, so it stays on that home&apos;s statements.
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
                  : `Post Payment + Hold $${manualRemainder.toFixed(2)} as Cash`}
              </Button>
            </DialogFooter>
          </div>
        )}

        {/* ── HOLD-REMAINDER CONFIRMATION (deposit-match) ───────────────────────── */}
        {step === "overpayment_prompt" && isDepositMatch && (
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
              {isDepositMatch ? (
                <div>
                  <Label>Deposit Amount (locked) *</Label>
                  <div className="flex items-center gap-2 mt-1.5">
                    <span className="text-sm text-muted-foreground">$</span>
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={totalAmount}
                      onChange={e => setTotalAmount(e.target.value)}
                      placeholder="0.00"
                      readOnly
                      className="bg-muted/50 cursor-not-allowed"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Matched to bank deposit — full amount must be accounted for (invoices + cash on account).
                  </p>
                </div>
              ) : (
                <div>
                  <Label>Check Amount{manualHoldEligible ? " *" : " (computed)"}</Label>
                  <div className="flex items-center gap-2 mt-1.5">
                    <span className="text-sm text-muted-foreground">$</span>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={manualHoldEligible ? manualCheckInput : manualGrandTotal.toFixed(2)}
                      onChange={e => { setManualCheckTouched(true); setManualCheckInput(e.target.value); }}
                      readOnly={!manualHoldEligible}
                      placeholder="0.00"
                      className={manualHoldEligible ? "font-semibold" : "bg-muted/50 cursor-not-allowed font-semibold"}
                    />
                  </div>
                  {/* Running subtotals stay visible under the field so the
                      operator can always see what the check is being split into. */}
                  <p className="text-xs text-muted-foreground mt-1">
                    Allocated <span className="font-medium text-emerald-700">${manualAllocatedTotal.toFixed(2)}</span>
                    {manualPniTotal > 0 && <> · PNI <span className="font-medium text-indigo-700">${manualPniTotal.toFixed(2)}</span></>}
                    {manualHoldBlockedReason
                      ? <> · Sum of all allocations{manualPniTotal > 0 ? " + PNI" : ""} across the LLC deposits below.</>
                      : manualWillHold
                        ? <> · <span className="font-medium text-amber-700">${manualRemainder.toFixed(2)}</span> will be held as cash on account.</>
                        : <> · matches the check exactly — nothing held.</>}
                  </p>
                  {manualHoldBlockedReason && (
                    <p className="text-[11px] text-muted-foreground mt-1">{manualHoldBlockedReason}</p>
                  )}
                </div>
              )}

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

              {/* Deposit-match only: LLC + Bank Account (the matched deposit's account) */}
              {isDepositMatch && (
                <>
                  <div>
                    <Label>LLC</Label>
                    <Input
                      value={llcId ? `${llcId}${llcNameById[llcId] ? ` — ${llcNameById[llcId]}` : ""}` : ""}
                      readOnly
                      placeholder="From the matched deposit…"
                      className="mt-1.5 bg-muted/50 cursor-not-allowed"
                    />
                  </div>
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
                              {bankAccountLabel(ba)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </>
              )}

              {/* Reference number (top-level default for each LLC section) */}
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

              {/* Cash — not deposited (manual only). Mirrors the PNI checkbox
                  block for UX consistency; applies to the PNI portion too. */}
              {!isDepositMatch && (
                <div className="col-span-2">
                  <div className={`rounded-lg border p-3 ${cashNotDeposited ? "border-rose-300 bg-rose-50/50" : "border-slate-200 bg-slate-50/40"}`}>
                    <label className={`flex items-start gap-2.5 cursor-pointer`}>
                      <Checkbox
                        checked={cashNotDeposited}
                        onCheckedChange={(v) => {
                          setCashNotDeposited(!!v);
                          if (v) {
                            // Keep method = cash for a cashed check unless the
                            // user already chose one (spec: "keep method = cash").
                            if (!method) setMethod("cash");
                          } else {
                            setCashedByChoice("");
                            setCashedByOther("");
                          }
                        }}
                        className="mt-0.5"
                      />
                      <span className="text-sm">
                        <span className="font-medium flex items-center gap-1.5">
                          <Wallet className="w-3.5 h-3.5 text-rose-600" />
                          Cash — not deposited
                        </span>
                        <span className="text-xs text-muted-foreground">
                          The check was cashed and the cash kept — invoice and PNI portions are excluded from deposit matching and tracked for owner-draw vs 1099.
                        </span>
                      </span>
                    </label>

                    {anyPniEnabled && (
                      <p className="text-[11px] text-slate-600 mt-2">
                        The cash status applies to both invoice payments and the PNI portion of this check.
                      </p>
                    )}

                    {cashNotDeposited && (
                      <div className="mt-3 space-y-2">
                        <div>
                          <Label className="text-xs">Cash taken by *</Label>
                          <Select value={cashedByChoice} onValueChange={setCashedByChoice}>
                            <SelectTrigger className="mt-1.5 h-8 text-sm">
                              <SelectValue placeholder="Who took the cash…" />
                            </SelectTrigger>
                            <SelectContent>
                              {CASHED_BY_OPTIONS.map(o => (
                                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <p className="text-[11px] text-muted-foreground mt-1">
                            Custody only — who physically took the cash. Who it is split to is the Allocation below.
                          </p>
                        </div>
                        {cashedByChoice === "other" && (
                          <div>
                            <Label className="text-xs">Name *</Label>
                            <Input
                              value={cashedByOther}
                              onChange={e => setCashedByOther(e.target.value)}
                              placeholder="Who physically took the cash…"
                              className="mt-1.5 h-8 text-sm"
                            />
                          </div>
                        )}
                        {cashDisposition && (
                          <p className="text-[11px] text-muted-foreground">
                            Disposition: <span className="font-medium">{cashDisposition === "owner_draw" ? "Owner Draw" : "1099"}</span>
                            {" · "}Excluded from bank reconciliation; still counts as income on the home's P&amp;L.
                          </p>
                        )}
                        {cashNotDeposited && anyPniEnabled && cashedByChoice === "envelope" && (
                          <p className="text-xs text-amber-700">
                            For a check with PNI, select the person who took the cash. Envelope pickup is available for invoice-only payments.
                          </p>
                        )}
                        {!cashSelectionValid && (
                          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                            ✗ Choose who took the cash{cashedByChoice === "other" ? " and enter their name" : ""}.
                          </p>
                        )}

                        {/* Allocation PREVIEW. This dialog posts one payment row
                            per invoice, and the split is written per row by the
                            accounting_payment trigger AFTER insert — there is no
                            payment id to edit against yet. The preview shows the
                            split of the whole cashed check; editing lives in Edit
                            Payment, where the rows actually exist. */}
                        <PaymentAllocationEditor amount={manualGrandTotal} paymentId={null} readOnly />
                        <p className="text-[11px] text-muted-foreground">
                          The same percentage split is applied to each invoice&apos;s payment row on save.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Proof of Payment Attachments */}
              <div className="col-span-2">
                <Label>Proof of Payment</Label>
                {/* Same control as the Add PNI Deposit dialog — Take Photo goes
                    straight to the rear camera on mobile via capture="environment". */}
                <AttachImageButtons
                  className="mt-1.5"
                  multiple
                  onFiles={addFiles}
                  takePhotoLabel="Take Photo"
                  chooseFileLabel="Choose File"
                />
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

            {/* ══════════════════ DEPOSIT-MATCH LAYOUT (per resident) ══════════════════ */}
            {isDepositMatch && sectionData.map((d) => {
              const rid = d.sec.residentId;
              const sec = d.sec;
              return (
                <div key={rid} className="rounded-lg border border-slate-200 p-3 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <User className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="font-semibold text-sm truncate">{residentName(sec.resident)}</span>
                    </div>
                  </div>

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

                        {showPaid && d.settled.map(inv => (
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
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Section status line: subtotal = allocated + PNI + remainder */}
                  <div className={`text-xs rounded-md px-3 py-2 border ${
                    d.split.isOverAllocated ? "bg-red-50 border-red-200 text-red-700"
                    : d.split.hasRemainder ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-emerald-50 border-emerald-200 text-emerald-700"}`}>
                    <div className="flex items-center justify-between font-medium">
                      <span>Subtotal ${d.subtotal.toFixed(2)}</span>
                      <span>
                        = ${d.allocated.toFixed(2)} allocated
                        {" "}+ ${Math.max(0, d.split.remainder).toFixed(2)} remainder
                      </span>
                    </div>
                    {d.split.isOverAllocated && (
                      <p className="mt-1">✗ Over-allocated by ${Math.abs(d.split.remainder).toFixed(2)} — reduce allocations.</p>
                    )}
                    {!d.split.isOverAllocated && d.split.hasRemainder && (
                      <p className="mt-1 text-[11px]">Not sure of the breakdown? Leave unallocated — it will be held as this resident's cash on account.</p>
                    )}
                  </div>
                </div>
              );
            })}

            {/* ══════════════════ MANUAL LAYOUT (grouped by LLC) ══════════════════ */}
            {!isDepositMatch && (
              <>
                {llcBuckets.length === 0 ? (
                  <div className="text-xs text-muted-foreground text-center py-6 border rounded-md bg-muted/20">
                    No invoices found for this resident.
                  </div>
                ) : llcBuckets.map((bucket) => {
                  const noBank = bucket.accounts.length === 0;
                  const acctLabel = bucket.accounts.map(bankAccountLabel).join(", ");
                  const multiResident = sections.length > 1;
                  return (
                    <div
                      key={bucket.llcId || "__none__"}
                      className={`rounded-lg border p-3 space-y-3 ${noBank ? "border-amber-300 bg-amber-50/30" : "border-slate-200"}`}
                    >
                      {/* Section header: LLC + deposit account + running subtotal */}
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="min-w-0">
                          <div className="font-semibold text-sm flex items-center gap-1.5">
                            <Building2 className="w-4 h-4 text-slate-500 shrink-0" />
                            {bucket.llcId
                              ? `${bucket.llcId}${bucket.name ? ` — ${bucket.name}` : ""}`
                              : "No LLC on these invoices"}
                          </div>
                          <p className="text-xs mt-0.5">
                            {noBank
                              ? <span className="text-amber-700">No active bank account on file for {bucket.llcId || "this LLC"} — payment can't be routed.</span>
                              : <span className="text-muted-foreground">→ {acctLabel}</span>}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[11px] text-muted-foreground">Deposit to this account</div>
                          <div className="font-semibold text-emerald-700">${bucket.allocated.toFixed(2)}</div>
                        </div>
                      </div>

                      {/* Per-section Reference / Check Number (defaults to top-level) */}
                      <div className="flex items-center gap-2">
                        <Label className="text-xs shrink-0">Reference / Check #</Label>
                        <Input
                          value={sectionRefs[bucket.llcId] ?? ""}
                          onChange={e => setSectionRefs(prev => ({ ...prev, [bucket.llcId]: e.target.value }))}
                          placeholder={referenceNumber || "e.g. Check #1042"}
                          disabled={noBank}
                          className="h-8 text-sm"
                        />
                      </div>

                      {/* Allocation list */}
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <Label className="text-xs font-semibold">Allocate to Invoices</Label>
                          <div className="flex items-center gap-2">
                            {bucket.settled.length > 0 && (
                              <Button type="button" variant="ghost" size="sm" className="text-xs h-7 text-muted-foreground" onClick={() => setShowPaid(v => !v)}>
                                {showPaid ? "Hide paid" : `Show paid (${bucket.settled.length})`}
                              </Button>
                            )}
                            {!noBank && bucket.eligible.length > 0 && (
                              <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => handleAutoFillBucket(bucket)}>
                                Auto-fill (full balance)
                              </Button>
                            )}
                          </div>
                        </div>

                        {bucket.eligible.length === 0 && !showPaid ? (
                          <div className="text-xs text-muted-foreground text-center py-4 border rounded-md bg-muted/20">
                            {payerAliasId ? "No open invoices for selected payer." : "No open invoices in this LLC."}
                            {bucket.settled.length > 0 && " Use “Show paid” to view settled invoices."}
                          </div>
                        ) : (
                          <div className="border rounded-md divide-y">
                            {bucket.eligible.map(row => {
                              const inv = row.inv;
                              const facLabel = facilityLabel(inv.facility_id);
                              const allocated = parseFloat(row.allocStr) || 0;
                              const error = bucket.allocationErrors[inv.id];
                              return (
                                <div key={inv.id} className={`px-3 py-2.5 ${error ? "bg-red-50" : allocated > 0 ? "bg-emerald-50/50" : ""}`}>
                                  <div className="flex items-center gap-3">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-sm font-medium">{inv.number || "—"}</span>
                                        <Badge variant="outline" className="text-xs bg-orange-50 text-orange-700 border-orange-200">
                                          ${(inv.balance || 0).toFixed(2)} due
                                        </Badge>
                                        {multiResident && (
                                          <span className="inline-flex items-center gap-1 text-xs text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded">
                                            <User className="w-3 h-3 shrink-0" />{residentName(row.resident)}
                                          </span>
                                        )}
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
                                        value={row.allocStr || ""}
                                        onChange={e => setSectionAllocation(row.rid, inv.id, e.target.value)}
                                        placeholder="0.00"
                                        disabled={noBank}
                                        className={`w-28 text-right ${error ? "border-red-400" : allocated > 0 ? "border-emerald-400" : ""}`}
                                      />
                                    </div>
                                  </div>
                                  {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
                                </div>
                              );
                            })}

                            {showPaid && bucket.settled.map(row => {
                              const inv = row.inv;
                              return (
                                <div key={inv.id} className="px-3 py-2.5 bg-muted/30 opacity-70">
                                  <div className="flex items-center gap-3">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-sm font-medium text-muted-foreground line-through">{inv.number || "—"}</span>
                                        <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">
                                          <CheckCircle2 className="w-3 h-3 mr-1" />Paid — $0 balance
                                        </Badge>
                                        {multiResident && (
                                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                            <User className="w-3 h-3 shrink-0" />{residentName(row.resident)}
                                          </span>
                                        )}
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

                      {/* PNI carve(s) whose resolved section is THIS LLC — they
                          deposit into this same account, linked by check_group_id. */}
                      {sectionData
                        .filter(d => {
                          const t = pniTargets[d.sec.residentId];
                          return t && t.resolved && t.llcId === bucket.llcId;
                        })
                        .map(d => renderPniBlock(d))}
                    </div>
                  );
                })}

                {/* PNI carves whose LLC section could NOT be auto-resolved
                    (resident paid across multiple LLCs with no current-home
                    tiebreak, or no invoice on this check to anchor them). Shown
                    here with an explicit LLC picker so we never silently attach
                    the carve to the wrong section. Resolved carves render inside
                    their LLC section above. */}
                {(() => {
                  const bucketLlcSet = new Set(llcBuckets.map(b => b.llcId));
                  const unplaced = sectionData.filter(d => {
                    const t = pniTargets[d.sec.residentId];
                    return !t || !t.resolved || !bucketLlcSet.has(t.llcId);
                  });
                  if (unplaced.length === 0) return null;
                  return (
                    <div className="space-y-2">
                      {unplaced.map(d => renderPniBlock(d))}
                    </div>
                  );
                })()}

                {/* Add resident (multi-resident check) */}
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
                            {pickerFetching
                              ? "Loading residents…"
                              : pickerQuery
                                ? "No matching residents."
                                : "Type to search residents."}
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
                      <p className="text-[11px] text-muted-foreground">Each invoice routes to its own LLC's bank account — residents on one check may span LLCs.</p>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* ── Footer reconciliation ──────────────────────────────────────── */}
            {isDepositMatch ? (
              parsedTotal > 0 && (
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
              )
            ) : (
              (manualGrandTotal > 0 || manualWillHold) && (
                <div className="border rounded-md divide-y text-sm">
                  {llcBuckets.filter(b => b.allocated > 0).map(b => (
                    <div key={`sum-${b.llcId || "__none__"}`} className="flex justify-between px-3 py-2 text-muted-foreground">
                      <span>{b.llcId ? `${b.llcId}${b.name ? ` — ${b.name}` : ""}` : "No LLC"}</span>
                      <span className="font-medium text-emerald-700">${b.allocated.toFixed(2)}</span>
                    </div>
                  ))}
                  {manualPniTotal > 0 && (
                    <div className="flex justify-between px-3 py-2 text-muted-foreground">
                      <span>PNI deposit{sectionData.filter(d => d.pni > 0).length > 1 ? "s" : ""}</span>
                      <span className="font-medium text-indigo-700">${manualPniTotal.toFixed(2)}</span>
                    </div>
                  )}
                  <div className={`flex justify-between px-3 py-2 font-semibold bg-emerald-50 text-emerald-700 ${manualWillHold ? "" : "rounded-b-md"}`}>
                    <span className="flex items-center gap-1.5"><DollarSign className="w-3.5 h-3.5" />{manualWillHold ? "Applied to invoices" : "Grand total"}</span>
                    <span>${manualGrandTotal.toFixed(2)}</span>
                  </div>
                  {manualWillHold && (
                    <>
                      <div className="flex justify-between px-3 py-2 bg-amber-50 text-amber-700 font-semibold">
                        <span className="flex items-center gap-1.5"><Wallet className="w-3.5 h-3.5" />Held as cash on account</span>
                        <span>${manualRemainder.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between px-3 py-2 font-semibold rounded-b-md">
                        <span>Check amount</span>
                        <span>${manualCheckAmount.toFixed(2)}</span>
                      </div>
                    </>
                  )}
                </div>
              )
            )}

            {manualOverAllocated && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                ✗ Allocations{manualPniTotal > 0 ? " + PNI" : ""} exceed the check amount by ${Math.abs(manualSplit.remainder).toFixed(2)}. Lower an allocation or raise the check amount.
              </p>
            )}

            {!isDepositMatch && manualUnroutable && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-1.5">
                ✗ An allocation is in an LLC with no active bank account — clear it or add a bank account for that LLC before posting.
              </p>
            )}

            {isDepositMatch && !reconciliation.matchesTotal && parsedTotal > 0 && !singleSection && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                ✗ The check total must equal the sum of every resident's subtotal. Adjust the subtotals or the total.
              </p>
            )}

            {/* The last post attempt's error, kept on screen until the next
                attempt. Names the resident when their record has no LLC and so
                blocks their PNI carve. */}
            {postError && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-3 py-1.5">
                ✗ {postError}
              </p>
            )}

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                onClick={handleSubmitClick}
                disabled={(isDepositMatch ? !canSubmit : !manualCanSubmit) || submitMutation.isPending}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {submitMutation.isPending
                  ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Processing...</>
                  : isDepositMatch
                    ? (anyRemainder
                        ? `Review — $${totalRemainderAll.toFixed(2)} to hold →`
                        : `Post Payment — $${parsedTotal.toFixed(2)}`)
                    : (manualWillHold
                        ? `Review — $${manualRemainder.toFixed(2)} to hold →`
                        : `Post Payment — $${manualGrandTotal.toFixed(2)}`)}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

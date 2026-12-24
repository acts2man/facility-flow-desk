import { filterAll } from "@/lib/paginatedFetch";
import React, { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { ArrowLeft, Building2, MapPin, Phone, User, Mail, FileText, BadgeCheck, Users, Receipt, DollarSign, ChevronDown, ChevronRight, Download, Printer, Repeat, UserPlus, StopCircle, Pencil } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { mcInvoiceFilter, liveMcInvoices, sumMc, mcByMonth, mcByResidentMonth, matchedMargin } from "@/lib/bedLeaseMastercare";
import { ledgerToCsv, ledgerFilename, ledgerPrintHtml } from "@/lib/bedLeaseLedger";
import { buildUserNameById, recordedByLabel } from "@/lib/userDisplay";
import RecordPayoutModal from "@/components/bedlease/RecordPayoutModal";
import WrapResidentModal from "@/components/bedlease/WrapResidentModal";
import PlacementModal from "@/components/bedlease/PlacementModal";
import StopPayoutModal from "@/components/bedlease/StopPayoutModal";
import EditHomeDialog from "@/components/bedlease/EditHomeDialog";
import SbaCoverSheetButton from "@/components/bedlease/SbaCoverSheetButton";
import ResidentNameLabel from "@/components/bedlease/ResidentNameLabel";
import { PayoutRowActions, PayoutNotesBody, CancelledPayoutsSection } from "@/components/bedlease/PayoutAdjustControls";
import { useResidentNames } from "@/hooks/useResidentNames";
import { splitCancelled, UNKNOWN_RESIDENT } from "@/lib/bedLeasePayoutActions";

// Mirror the outreach_status badge colors used on the Bed Lease list page.
const STATUS_COLORS = {
  not_contacted:             "bg-gray-100 text-gray-600",
  attempted:                 "bg-yellow-100 text-yellow-700",
  in_discussion:             "bg-blue-100 text-blue-700",
  meeting_scheduled:         "bg-purple-100 text-purple-700",
  site_assessment_scheduled: "bg-indigo-100 text-indigo-700",
  site_assessment_completed: "bg-cyan-100 text-cyan-700",
  vendor_meeting_scheduled:  "bg-teal-100 text-teal-700",
  agreement_reached:         "bg-green-100 text-green-700",
  active_lease:              "bg-green-600 text-white",
  declined:                  "bg-red-100 text-red-700",
  rejected:                  "bg-red-200 text-red-800",
  on_hold:                   "bg-orange-100 text-orange-700",
};

const titleCase = (s) => (s ? s.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()) : "");

// Resident statuses that mean "no longer a current resident" — excluded from the
// home's Residents list.
const EXCLUDED_RESIDENT_STATUSES = ["discharged", "deceased", "voluntary_left", "evicted", "archived"];

// USD formatter for payout amounts (negatives render with a leading minus).
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Month helpers for the payout schedule. monthIndex collapses a date to a
// year*12+month integer (parsed from the YYYY-MM prefix to avoid timezone
// drift); formatMonth renders it like "Jun 2026".
function monthIndex(val) {
  const s = String(val ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return Number(m[1]) * 12 + (Number(m[2]) - 1);
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear() * 12 + d.getMonth();
}
function formatMonth(idx) {
  if (idx == null) return "—";
  return new Date(Math.floor(idx / 12), idx % 12, 1)
    .toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

// Payout rate model → readable label.
const PAYOUT_MODEL_LABEL = {
  flat_recup: "Recup flat",
  wrapped_loa: "Wrapped (LOA)",
  wrapped_no_loa: "Wrapped",
  room_board: "Room & Board",
};

// Payment status → badge color.
const PAYMENT_STATUS_BADGE = {
  paid: "bg-emerald-50 text-emerald-700 border-emerald-200",
  refund: "bg-amber-50 text-amber-700 border-amber-200",
  canceled: "bg-gray-100 text-gray-600 border-gray-200",
};

function DetailRow({ icon: Icon, label, children }) {
  return (
    <div className="flex items-start gap-3">
      <Icon className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-sm font-medium break-words">{children || "—"}</p>
      </div>
    </div>
  );
}

export default function BedLeaseDetail() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const id = searchParams.get("id");

  const { data: facility, isLoading } = useQuery({
    queryKey: ["bed-lease", id],
    queryFn: () => base44.entities.BedLeaseFacility.filter({ id }).then(r => r[0]),
    enabled: !!id,
  });

  // Residents are placed at a `facility` row (facility_type='bed_lease') via
  // resident.assigned_facility_id = facility.id. PRIMARY link: the explicit
  // `facility_id` column on the bed_lease_facility record. Only fall back to a
  // name match when facility_id is null (so the extra Facility.list() is skipped
  // whenever the link column is populated).
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: !!facility && !facility.facility_id,
  });
  const residentFacilityId = useMemo(() => {
    if (!facility) return null;
    if (facility.facility_id) return facility.facility_id;
    const byName = facilities.find(f => f.facility_type === "bed_lease" && f.name === facility.name);
    return byName?.id || null;
  }, [facilities, facility]);

  const { data: residentsRaw = [], isLoading: loadingResidents } = useQuery({
    queryKey: ["bed-lease-residents", residentFacilityId],
    queryFn: () => base44.entities.Resident.filter({ assigned_facility_id: residentFacilityId }),
    enabled: !!residentFacilityId,
  });
  // Current residents only — discharged/deceased/etc. are not shown.
  const residents = useMemo(
    () => residentsRaw.filter(r => !EXCLUDED_RESIDENT_STATUSES.includes(r.status)),
    [residentsRaw],
  );
  const residentIds = useMemo(() => residents.map(r => r.id), [residents]);

  // Primary billing profile (is_primary=true) per resident → payer + rate.
  const { data: primaryProfiles = [] } = useQuery({
    queryKey: ["bed-lease-primary-profiles", residentIds],
    queryFn: async () => {
      const lists = await Promise.all(
        residentIds.map(rid => base44.entities.BillingProfile.filter({ resident_id: rid, is_primary: true })),
      );
      return lists.flat();
    },
    enabled: residentIds.length > 0,
  });
  const primaryByResident = useMemo(() => {
    const m = {};
    for (const p of primaryProfiles) {
      if (p.is_primary && !m[p.resident_id]) m[p.resident_id] = p;
    }
    return m;
  }, [primaryProfiles]);

  // Payouts: rates we owe this leased home + payments made to it. Guarded on
  // residentFacilityId, mirroring the residents query above.
  const { data: payoutRates = [] } = useQuery({
    queryKey: ["bed-lease-payout-rates", residentFacilityId],
    queryFn: () => base44.entities.BedLeasePayoutRate.filter({ facility_id: residentFacilityId }),
    enabled: !!residentFacilityId,
  });
  const { data: payoutPayments = [] } = useQuery({
    queryKey: ["bed-lease-payout-payments", residentFacilityId],
    queryFn: () => base44.entities.BedLeasePayoutPayment.filter({ facility_id: residentFacilityId }),
    enabled: !!residentFacilityId,
  });

  // Attribution: who recorded each payout / rate. A BARE .list() is required —
  // user_profile rejects the "-created_date" sort (see userDisplay.js).
  const { data: users = [] } = useQuery({
    queryKey: ["users", "bed-lease-attribution"],
    queryFn: () => base44.entities.User.list(),
    staleTime: 60000,
  });
  const userNameById = useMemo(() => buildUserNameById(users), [users]);

  const activeRates = useMemo(() => payoutRates.filter(r => r.status === "active"), [payoutRates]);
  // Residents whose CURRENT bed-lease arrangement is recup and who have NOT yet
  // been wrapped — drives the per-resident "Mark as Wrapped" button. Recup rates
  // are capped at their 90-day expiry and stored as 'ended' (or 'superseded'),
  // rarely 'active', so keying off status hides the button for everyone actually
  // in recup. Instead: show it when the resident's MOST-RECENT rate is
  // flat_recup (any status), and hide it once an active (open-ended) wrapped rate
  // exists — which also fixes the button lingering on already-wrapped residents.
  const recupResidentIds = useMemo(() => {
    const WRAPPED_MODELS = new Set(["wrapped_loa", "wrapped_no_loa"]);
    const byResident = new Map();
    for (const r of payoutRates) {
      if (!r.resident_id) continue;
      const list = byResident.get(r.resident_id);
      if (list) list.push(r);
      else byResident.set(r.resident_id, [r]);
    }
    const s = new Set();
    for (const [rid, list] of byResident) {
      // Most-recent rate: latest effective_start, tie-broken by created_at.
      const mostRecent = [...list].sort((a, b) =>
        (b.effective_start || "").localeCompare(a.effective_start || "") ||
        (b.created_at || "").localeCompare(a.created_at || ""),
      )[0];
      const hasActiveWrapped = list.some(
        r => WRAPPED_MODELS.has(r.payout_model) && !r.effective_end,
      );
      if (mostRecent?.payout_model === "flat_recup" && !hasActiveWrapped) {
        s.add(rid);
      }
    }
    return s;
  }, [payoutRates]);
  // Resident ids that already carry an active bed-lease payout rate — excluded
  // from the "Add Resident" placement dropdown so we never double-place.
  const activeRateResidentIds = useMemo(
    () => new Set(activeRates.map(r => r.resident_id)),
    [activeRates],
  );
  // Residents with an active payout rate we can stop (move-out). Matches the
  // stop_bed_lease_payouts RPC's guard exactly (status='active' AND no
  // effective_end) so the button never shows for a rate the RPC would reject.
  // First active rate per resident drives the per-resident "Stop Payouts" button.
  const activeRateByResident = useMemo(() => {
    const m = {};
    for (const r of payoutRates) {
      if (r.status === "active" && !r.effective_end && !m[r.resident_id]) m[r.resident_id] = r;
    }
    return m;
  }, [payoutRates]);
  // Residents already on a wrapped payout — they get the "Generate SBA Cover
  // Sheet" button. Matches pickActiveWrappedRate's filter (status='active' +
  // a wrapped model) so the button never appears for a rate the generator
  // would then refuse to build a sheet from.
  const wrappedResidentIds = useMemo(() => {
    const WRAPPED_MODELS = new Set(["wrapped_loa", "wrapped_no_loa"]);
    return new Set(
      payoutRates
        .filter(r => r.status === "active" && WRAPPED_MODELS.has(r.payout_model))
        .map(r => r.resident_id),
    );
  }, [payoutRates]);
  const monthlyOwed = useMemo(
    () => activeRates.reduce((s, r) => s + (Number(r.monthly_payout) || 0), 0),
    [activeRates],
  );
  // Refunds are stored as negative amounts and net in automatically.
  const paidToDate = useMemo(
    () => payoutPayments.filter(p => p.counts === true).reduce((s, p) => s + (Number(p.amount) || 0), 0),
    [payoutPayments],
  );
  const residentsById = useMemo(() => {
    const m = {};
    for (const r of residents) m[r.id] = `${r.first_name || ""} ${r.last_name || ""}`.trim();
    return m;
  }, [residents]);
  // send_date descending; null/blank dates sort to the end.
  const sortedPayments = useMemo(() => {
    return [...payoutPayments].sort((a, b) => {
      if (!a.send_date && !b.send_date) return 0;
      if (!a.send_date) return 1;
      if (!b.send_date) return -1;
      return b.send_date.localeCompare(a.send_date);
    });
  }, [payoutPayments]);

  // Read-only per-month owed view. Guarded on residentFacilityId like the others.
  const { data: monthlyOwedRows = [] } = useQuery({
    queryKey: ["bed-lease-monthly-owed", residentFacilityId],
    queryFn: () => base44.entities.BedLeaseMonthlyOwed.filter({ facility_id: residentFacilityId }),
    enabled: !!residentFacilityId,
  });
  const currentMonthIdx = new Date().getFullYear() * 12 + new Date().getMonth();
  // Window: current month ±2, sorted ascending by month.
  const schedule = useMemo(() => {
    return monthlyOwedRows
      .map(r => ({ ...r, _idx: monthIndex(r.month) }))
      .filter(r => r._idx != null && Math.abs(r._idx - currentMonthIdx) <= 2)
      .sort((a, b) => a._idx - b._idx);
  }, [monthlyOwedRows, currentMonthIdx]);

  // Read-only per-resident monthly payout obligations for this home. Guarded on
  // residentFacilityId like the other payout queries.
  const { data: allObligations = [] } = useQuery({
    queryKey: ["bed-lease-obligations", residentFacilityId],
    queryFn: () => base44.entities.BedLeasePayoutObligation.filter({ facility_id: residentFacilityId }),
    enabled: !!residentFacilityId,
  });
  // Cancelled rows are kept on record but excluded from every total and ledger.
  const { active: obligations, cancelled: cancelledObligations } = useMemo(
    () => splitCancelled(allObligations),
    [allObligations],
  );
  const [notesOpen, setNotesOpen] = useState({});
  // Group by status; rows sorted by service_month descending (nulls last); each
  // group carries its count and summed amount_owed.
  const obligationGroups = useMemo(() => {
    const byStatus = { payable: [], pending_mc: [], paid: [] };
    for (const o of obligations) {
      if (byStatus[o.status]) byStatus[o.status].push(o);
    }
    const summarize = (arr) => ({
      rows: [...arr].sort((a, b) => (monthIndex(b.service_month) ?? -Infinity) - (monthIndex(a.service_month) ?? -Infinity)),
      count: arr.length,
      total: arr.reduce((s, o) => s + (Number(o.amount_owed) || 0), 0),
    });
    return {
      payable: summarize(byStatus.payable),
      pending_mc: summarize(byStatus.pending_mc),
      paid: summarize(byStatus.paid),
    };
  }, [obligations]);
  const [paidOpen, setPaidOpen] = useState(false);

  // Real bed-lease MasterCare invoices for THIS home (read-only): the LLC-0013 +
  // MC-payer-alias subset, scoped to this facility_id. Soft-deleted rows dropped
  // in JS so NULL is_soft_deleted stays included (see bedLeaseMastercare.js).
  const { data: mcInvoicesRaw = [] } = useQuery({
    queryKey: ["bed-lease-mc-invoices", residentFacilityId],
    queryFn: () =>
      filterAll("AccountingInvoice", mcInvoiceFilter({ facility_id: residentFacilityId }), "-period_start"),
    enabled: !!residentFacilityId,
  });
  const mcInvoices = useMemo(() => liveMcInvoices(mcInvoicesRaw), [mcInvoicesRaw]);
  const mcTotals = useMemo(() => sumMc(mcInvoices), [mcInvoices]);

  // This home's matched MasterCare margin: INNER-join this home's MC invoices and
  // payout obligations on (resident_id, month) so only months billed to MasterCare
  // AND carrying a payout count. Excludes R&B/PP residents and not-yet-invoiced
  // payout months, same as the dashboard's top-level card.
  const homeMatched = useMemo(
    () => matchedMargin(mcInvoices, obligations),
    [mcInvoices, obligations],
  );

  // MC bucketed by month of period_start, so it sits alongside the per-month
  // payout schedule. Descending (newest month first).
  const mcMonthlyRows = useMemo(() => {
    const buckets = mcByMonth(mcInvoices, monthIndex);
    return [...buckets.entries()]
      .map(([idx, v]) => ({ idx, ...v }))
      .sort((a, b) => b.idx - a.idx);
  }, [mcInvoices]);

  // ── Ledger export ─────────────────────────────────────────────────────────
  // Obligations can reference residents who have since moved out (their
  // assigned_facility_id no longer points here), so the current-resident list
  // won't name them. Load every resident referenced by this home's obligations
  // so the ledger never prints a raw id like "Resident 5a1f95e3".
  const obligationResidentIds = useMemo(
    () => [...new Set(allObligations.map(o => o.resident_id).filter(Boolean))],
    [allObligations],
  );
  const { nameById: ledgerResidentsById } = useResidentNames(obligationResidentIds);

  // Resolve any obligation resident id (incl. moved-out) to a real name — used
  // by the ledger and the Record Payout modal's resident dropdown.
  const residentDisplayName = useCallback(
    (rid) => ledgerResidentsById[rid] || residentsById[rid] || UNKNOWN_RESIDENT,
    [ledgerResidentsById, residentsById],
  );

  const [recordOpen, setRecordOpen] = useState(false);
  const [placementOpen, setPlacementOpen] = useState(false);
  // Edit dialog for this home's contact info + payout notes.
  const [editOpen, setEditOpen] = useState(false);
  // Resident being wrapped ({ id, name }), or null when the modal is closed.
  const [wrapResident, setWrapResident] = useState(null);
  // Resident whose payouts are being stopped ({ id, name, rate }), or null.
  const [stopResident, setStopResident] = useState(null);

  // Current residents at this home without an active bed-lease rate — the
  // eligible placements for the "Add Resident" modal, named and sorted.
  const placementResidentOptions = useMemo(
    () =>
      residents
        .filter(r => !activeRateResidentIds.has(r.id))
        .map(r => ({ id: r.id, name: `${r.first_name || ""} ${r.last_name || ""}`.trim() || UNKNOWN_RESIDENT }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [residents, activeRateResidentIds],
  );

  // Payment lookup (obligation.payout_payment_id → payment) and per-resident-month
  // MC billed/paid, so each ledger row can carry its linked check + MC figures.
  const paymentsById = useMemo(() => {
    const m = new Map();
    for (const p of payoutPayments) m.set(p.id, p);
    return m;
  }, [payoutPayments]);
  const mcByResMonth = useMemo(() => mcByResidentMonth(mcInvoices, monthIndex), [mcInvoices]);

  // Clean facility name for external docs (strip the UI-only "#NN " prefix).
  const cleanHomeName = (facility?.name || "").replace(/^#\d+\s*/, "").trim();

  // One row per resident-month, sorted by resident then month. Footer totals use
  // the true cash paid to the home (counts===true payments) so "Balance owed" is
  // the honest owed − paid for a dispute — not a sum of per-row (shared) checks.
  const ledger = useMemo(() => {
    const nameFor = (rid) =>
      ledgerResidentsById[rid] || residentsById[rid] || UNKNOWN_RESIDENT;

    const rows = obligations.map(o => {
      const idx = monthIndex(o.service_month);
      const pay = o.payout_payment_id ? paymentsById.get(o.payout_payment_id) : null;
      const mc = mcByResMonth.get(`${o.resident_id}|${idx}`) || { billed: 0, paid: 0 };
      const resident = nameFor(o.resident_id);
      return {
        home: cleanHomeName,
        resident,
        serviceMonth: formatMonth(idx),
        payoutOwed: Number(o.amount_owed) || 0,
        status: o.status === "paid" ? "Paid" : "Pending",
        paidDate: o.paid_date || pay?.send_date || "",
        paymentAmount: pay ? (Number(pay.amount) || 0) : null,
        paymentReference: (pay?.memo || pay?.notes || "").trim(),
        mcBilled: Number(mc.billed) || 0,
        mcPaidUs: Number(mc.paid) || 0,
        _sortName: resident.toLowerCase(),
        _sortIdx: idx ?? -Infinity,
      };
    }).sort((a, b) => a._sortName.localeCompare(b._sortName) || a._sortIdx - b._sortIdx);

    const totalOwed = rows.reduce((s, r) => s + r.payoutOwed, 0);
    const totalPaid = paidToDate;
    return { rows, totals: { totalOwed, totalPaid, balance: totalOwed - totalPaid } };
  }, [obligations, paymentsById, mcByResMonth, ledgerResidentsById, residentsById, cleanHomeName, paidToDate]);

  const todayStr = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  const handleDownloadLedger = () => {
    const csv = ledgerToCsv(ledger.rows, ledger.totals);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ledgerFilename(cleanHomeName, todayStr());
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrintLedger = () => {
    const html = ledgerPrintHtml(ledger.rows, ledger.totals, cleanHomeName, todayStr());
    const w = window.open("", "_blank");
    if (!w) return; // popup blocked — nothing to clean up
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.focus();
    // Let the fresh document lay out before invoking the print dialog.
    setTimeout(() => { try { w.print(); } catch { /* user closed window */ } }, 300);
  };

  const backButton = (
    <Button size="sm" variant="outline" onClick={() => navigate("/bed-lease")}>
      <ArrowLeft className="w-3.5 h-3.5 mr-1" /> Back to Bed Lease
    </Button>
  );

  // Loading — spinner matching the app's convention.
  if (id && isLoading) {
    return (
      <div className="flex justify-center items-center py-24">
        <div className="w-7 h-7 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // No id, or record not found — tidy card, never a 404.
  if (!id || !facility) {
    return (
      <div className="text-center py-24">
        <Building2 className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
        <p className="text-muted-foreground mb-4">Facility not found.</p>
        {backButton}
      </div>
    );
  }

  const cityLine = [facility.city, facility.state].filter(Boolean).join(", ");
  const addressLine = [facility.address, [cityLine, facility.zip].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");

  return (
    <div>
      {/* Header */}
      <div className="mb-6">
        <button
          onClick={() => navigate("/bed-lease")}
          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4 transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Bed Lease
        </button>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="h-14 w-14 rounded-xl border border-dashed bg-muted/40 flex items-center justify-center text-muted-foreground shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold text-foreground tracking-tight">{facility.name}</h1>
              {cityLine && <p className="text-sm text-muted-foreground mt-0.5">{cityLine}</p>}
            </div>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-2 flex-wrap justify-end">
              {facility.outreach_status && (
                <Badge className={`text-xs ${STATUS_COLORS[facility.outreach_status] || ""}`}>
                  {titleCase(facility.outreach_status)}
                </Badge>
              )}
              {facility.arrangement_type && (
                <Badge variant="outline" className="text-xs">{titleCase(facility.arrangement_type)}</Badge>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditOpen(true)}
                title="Edit this home's contact info and payout notes"
              >
                <Pencil className="w-3.5 h-3.5 mr-1" /> Edit
              </Button>
              <Button
                size="sm"
                onClick={() => setPlacementOpen(true)}
                disabled={!residentFacilityId}
                title="Place a resident at this home with a bed-lease rate"
              >
                <UserPlus className="w-3.5 h-3.5 mr-1" /> Add Resident
              </Button>
              <Button
                size="sm"
                onClick={() => setRecordOpen(true)}
                disabled={!residentFacilityId}
                title="Record a payout to this home"
              >
                <DollarSign className="w-3.5 h-3.5 mr-1" /> Record Payout
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleDownloadLedger}
                disabled={ledger.rows.length === 0}
                title="Download this home's full payout record as a CSV"
              >
                <Download className="w-3.5 h-3.5 mr-1" /> Download ledger
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handlePrintLedger}
                disabled={ledger.rows.length === 0}
                title="Open a clean printable payout ledger"
              >
                <Printer className="w-3.5 h-3.5 mr-1" /> Print
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Details */}
      <Card>
        <CardContent className="p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5">
            <DetailRow icon={MapPin} label="Address">{addressLine}</DetailRow>
            <DetailRow icon={BadgeCheck} label="License #">{facility.facility_number}</DetailRow>
            <DetailRow icon={Phone} label="Phone">{facility.phone}</DetailRow>
            <DetailRow icon={User} label="Owner">{facility.licensee_name}</DetailRow>
            <DetailRow icon={User} label="Point of Contact">{facility.contact_person}</DetailRow>
            <DetailRow icon={Mail} label="Contact Email">
              {facility.contact_email ? (
                <a href={`mailto:${facility.contact_email}`} className="text-primary hover:underline">
                  {facility.contact_email}
                </a>
              ) : "—"}
            </DetailRow>
          </div>
        </CardContent>
      </Card>

      {/* Residents placed at this home */}
      <Card className="mt-4">
        <CardContent className="p-6">
          <div className="flex items-center gap-2 mb-3">
            <Users className="w-4 h-4 text-muted-foreground" />
            <p className="text-sm font-semibold">Residents ({residents.length})</p>
          </div>
          {loadingResidents ? (
            <div className="flex justify-center py-6">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
          ) : residents.length === 0 ? (
            <p className="text-sm text-muted-foreground">No current residents placed at this home.</p>
          ) : (
            <div className="divide-y">
              {residents.map(r => {
                const p = primaryByResident[r.id];
                const residentActive = (r.status || "active") === "active";
                const isRecup = p?.billing_type === "recuperative";
                const isLongTerm = p?.billing_type === "long_term";
                const rate = Number(p?.rate_amount);
                const amountLabel = !p || Number.isNaN(rate)
                  ? "—"
                  : isRecup
                    ? `$${rate.toFixed(2)}/day`
                    : isLongTerm
                      ? `$${rate.toLocaleString(undefined, { minimumFractionDigits: 0 })}/mo`
                      : `$${rate.toLocaleString()}`;
                const recupExpired = isRecup && (p?.status === "inactive" || p?.status === "ended");
                return (
                  <div key={r.id} className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link to={`/residents/${r.id}`} className="text-sm font-medium text-primary hover:underline">
                          {r.first_name} {r.last_name}
                        </Link>
                        <Badge variant={residentActive ? "default" : "outline"} className="text-xs">
                          {residentActive ? "Active" : "Inactive"}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {p?.payer_name || "No primary payer set"}
                      </p>
                    </div>
                    <div className="flex items-center gap-4 shrink-0">
                      <div className="flex items-center gap-1.5 justify-end">
                        <span className="text-sm font-medium">{amountLabel}</span>
                        {recupExpired && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">Expired</span>
                        )}
                      </div>
                      {recupResidentIds.has(r.id) && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => setWrapResident({ id: r.id, name: `${r.first_name || ""} ${r.last_name || ""}`.trim() })}
                          title="Convert this recup resident to a wrapped payout"
                        >
                          <Repeat className="w-3.5 h-3.5 mr-1" /> Mark as Wrapped
                        </Button>
                      )}
                      {wrappedResidentIds.has(r.id) && (
                        <SbaCoverSheetButton
                          residentId={r.id}
                          facilityId={residentFacilityId}
                          homeName={cleanHomeName}
                          className="h-7 text-xs"
                          label="Generate SBA Cover Sheet"
                        />
                      )}
                      {activeRateByResident[r.id] && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs text-red-600 hover:text-red-700"
                          onClick={() => setStopResident({
                            id: r.id,
                            name: `${r.first_name || ""} ${r.last_name || ""}`.trim(),
                            rate: activeRateByResident[r.id],
                          })}
                          title="Stop payouts for this resident (move-out)"
                        >
                          <StopCircle className="w-3.5 h-3.5 mr-1" /> Stop Payouts
                        </Button>
                      )}
                      <Link
                        to={`/residents/${r.id}`}
                        className="text-xs text-primary hover:underline flex items-center gap-1 whitespace-nowrap"
                      >
                        <Receipt className="w-3.5 h-3.5" /> View billing profile
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Payouts to this home */}
      <Card className="mt-4">
        <CardContent className="p-6">
          <div className="flex items-center gap-2 mb-4">
            <DollarSign className="w-4 h-4 text-muted-foreground" />
            <p className="text-sm font-semibold">Payouts to this home</p>
          </div>

          {/* Summary stats */}
          <div className="grid grid-cols-2 gap-4 mb-5">
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Monthly owed (current)</p>
              <p className="text-lg font-semibold">{usd.format(monthlyOwed)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Paid to date</p>
              <p className="text-lg font-semibold">{usd.format(paidToDate)}</p>
            </div>
          </div>

          {/* Monthly schedule */}
          <div className="mb-5">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Monthly schedule</p>
            {schedule.length === 0 ? (
              <p className="text-sm text-muted-foreground">No schedule yet.</p>
            ) : (
              <div className="divide-y">
                {schedule.map(row => {
                  const isCurrent = row._idx === currentMonthIdx;
                  return (
                    <div key={row._idx} className={`flex items-center justify-between gap-4 py-2 ${isCurrent ? "font-semibold" : ""}`}>
                      <span className="text-sm">{formatMonth(row._idx)}{isCurrent ? " (current)" : ""}</span>
                      <span className="text-sm shrink-0">{usd.format(Number(row.owed) || 0)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Monthly rates */}
          <div className="mb-5">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Monthly rates</p>
            {activeRates.length === 0 ? (
              <p className="text-sm text-muted-foreground">No active payout rates.</p>
            ) : (
              <div className="divide-y">
                {activeRates.map(rate => (
                  <div key={rate.id} className="flex items-start justify-between gap-4 py-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium">{residentsById[rate.resident_id] || "—"}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {PAYOUT_MODEL_LABEL[rate.payout_model] || rate.payout_model || "—"}
                        </Badge>
                        {rate.loa === true && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700">LOA</span>
                        )}
                      </div>
                      {/* Attribution only — never a permission signal. Rates written
                          before the attribution columns existed render nothing. */}
                      {recordedByLabel({ actorId: rate.created_by, at: rate.created_at, nameFor: userNameById }) && (
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {recordedByLabel({ actorId: rate.created_by, at: rate.created_at, nameFor: userNameById })}
                        </p>
                      )}
                    </div>
                    <span className="text-sm font-medium shrink-0">{usd.format(Number(rate.monthly_payout) || 0)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Monthly payout status (read-only) */}
          <div className="mb-5">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Monthly payout status</p>

            {/* Payable now */}
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 mb-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-amber-900">Payable now ({obligationGroups.payable.count})</span>
                <span className="text-sm font-semibold text-amber-900">{usd.format(obligationGroups.payable.total)}</span>
              </div>
              {obligationGroups.payable.count > 0 && (
                <div className="divide-y divide-amber-200/60 mt-2">
                  {obligationGroups.payable.rows.map(o => (
                    <div key={o.id} className="py-1.5 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate"><ResidentNameLabel id={o.resident_id} name={residentDisplayName(o.resident_id)} /></span>
                        <span className="text-xs text-muted-foreground shrink-0">{formatMonth(monthIndex(o.service_month))}</span>
                        <span className="font-medium shrink-0">{usd.format(Number(o.amount_owed) || 0)}</span>
                        <PayoutRowActions
                          obligation={o}
                          label={`${residentDisplayName(o.resident_id)} — ${formatMonth(monthIndex(o.service_month))}`}
                          notesOpen={!!notesOpen[o.id]}
                          onToggleNotes={() => setNotesOpen(p => ({ ...p, [o.id]: !p[o.id] }))}
                        />
                      </div>
                      {notesOpen[o.id] && <PayoutNotesBody notes={o.notes} />}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Pending MasterCare */}
            <div className="rounded-lg border p-3 mb-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">Pending MasterCare ({obligationGroups.pending_mc.count})</span>
                <span className="text-sm font-semibold">{usd.format(obligationGroups.pending_mc.total)}</span>
              </div>
              {obligationGroups.pending_mc.count > 0 && (
                <div className="divide-y mt-2">
                  {obligationGroups.pending_mc.rows.map(o => (
                    <div key={o.id} className="py-1.5 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate"><ResidentNameLabel id={o.resident_id} name={residentDisplayName(o.resident_id)} /></span>
                        <span className="text-xs text-muted-foreground shrink-0">{formatMonth(monthIndex(o.service_month))}</span>
                        <span className="font-medium shrink-0">{usd.format(Number(o.amount_owed) || 0)}</span>
                        <PayoutRowActions
                          obligation={o}
                          label={`${residentDisplayName(o.resident_id)} — ${formatMonth(monthIndex(o.service_month))}`}
                          notesOpen={!!notesOpen[o.id]}
                          onToggleNotes={() => setNotesOpen(p => ({ ...p, [o.id]: !p[o.id] }))}
                        />
                      </div>
                      {notesOpen[o.id] && <PayoutNotesBody notes={o.notes} />}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Paid — collapsed by default */}
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <div
                className="flex items-center justify-between cursor-pointer select-none"
                onClick={() => setPaidOpen(v => !v)}
              >
                <span className="text-sm font-semibold text-emerald-800 flex items-center gap-1">
                  {paidOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  Paid ({obligationGroups.paid.count})
                </span>
                <span className="text-sm font-semibold text-emerald-800">{usd.format(obligationGroups.paid.total)}</span>
              </div>
              {paidOpen && obligationGroups.paid.count > 0 && (
                <div className="divide-y divide-emerald-200/60 mt-2">
                  {obligationGroups.paid.rows.map(o => (
                    <div key={o.id} className="py-1.5 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate"><ResidentNameLabel id={o.resident_id} name={residentDisplayName(o.resident_id)} /></span>
                        <span className="text-xs text-muted-foreground shrink-0">{formatMonth(monthIndex(o.service_month))}</span>
                        <span className="font-medium shrink-0">{usd.format(Number(o.amount_owed) || 0)}</span>
                        <PayoutRowActions
                          obligation={o}
                          label={`${residentDisplayName(o.resident_id)} — ${formatMonth(monthIndex(o.service_month))}`}
                          notesOpen={!!notesOpen[o.id]}
                          onToggleNotes={() => setNotesOpen(p => ({ ...p, [o.id]: !p[o.id] }))}
                        />
                      </div>
                      {notesOpen[o.id] && <PayoutNotesBody notes={o.notes} />}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="mt-2">
            <CancelledPayoutsSection obligations={cancelledObligations} residentNameFor={residentDisplayName} />
          </div>

          {/* Payment history */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Payment history</p>
            {sortedPayments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No payments recorded.</p>
            ) : (
              <div className="divide-y">
                {sortedPayments.map(p => {
                  const muted = p.counts === false;
                  return (
                    <div key={p.id} className={`flex items-start justify-between gap-4 py-2 ${muted ? "opacity-50" : ""}`}>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs text-muted-foreground font-mono">{p.send_date || "—"}</span>
                          <span className="text-sm">{p.memo || "—"}</span>
                          <Badge variant="outline" className={`text-[10px] ${PAYMENT_STATUS_BADGE[p.status] || ""}`}>
                            {p.status || "—"}
                          </Badge>
                        </div>
                        {p.notes && <p className="text-xs text-muted-foreground mt-0.5">{p.notes}</p>}
                        {/* Attribution only. Payments recorded before the
                            attribution columns existed render nothing. */}
                        {recordedByLabel({ actorId: p.created_by, at: p.created_at, nameFor: userNameById }) && (
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {recordedByLabel({ actorId: p.created_by, at: p.created_at, nameFor: userNameById })}
                          </p>
                        )}
                      </div>
                      <span className="text-sm font-medium shrink-0">{usd.format(Number(p.amount) || 0)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* MasterCare — real accounting_invoice data for this home (read-only) */}
      <Card className="mt-4">
        <CardContent className="p-6">
          <div className="flex items-center gap-2 mb-4">
            <Receipt className="w-4 h-4 text-muted-foreground" />
            <p className="text-sm font-semibold">MasterCare</p>
          </div>

          {/* Summary stats */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">MC billed</p>
              <p className="text-lg font-semibold text-blue-600">{usd.format(mcTotals.billed)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">MC paid us</p>
              <p className="text-lg font-semibold text-emerald-600">{usd.format(mcTotals.paid)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">MC owes us</p>
              <p className="text-lg font-semibold text-red-600">{usd.format(mcTotals.owes)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Margin (matched)</p>
              <p className={`text-lg font-semibold ${homeMatched.margin >= 0 ? "text-blue-600" : "text-red-600"}`}>
                {usd.format(homeMatched.margin)}
              </p>
              <p className="text-[10px] text-muted-foreground mt-0.5">
                {homeMatched.marginPct.toFixed(1)}% · {homeMatched.matchedMonths} matched months
              </p>
            </div>
          </div>

          {/* MC by month (bucketed by period_start) */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">MasterCare by month</p>
            {mcMonthlyRows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No MasterCare invoices for this home.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-xs text-muted-foreground">
                      <th className="text-left font-medium py-1.5">Month</th>
                      <th className="text-right font-medium py-1.5">Billed</th>
                      <th className="text-right font-medium py-1.5">Paid us</th>
                      <th className="text-right font-medium py-1.5">Owes us</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {mcMonthlyRows.map(row => (
                      <tr key={row.idx}>
                        <td className="py-1.5">{formatMonth(row.idx)}</td>
                        <td className="py-1.5 text-right">{usd.format(row.billed)}</td>
                        <td className="py-1.5 text-right text-emerald-700">{usd.format(row.paid)}</td>
                        <td className="py-1.5 text-right text-red-600">{usd.format(row.owes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Payout notes — only when present. Edited via the header's Edit button. */}
      {facility.notes && (
        <Card className="mt-4">
          <CardContent className="p-6">
            <div className="flex items-center gap-2 mb-2">
              <FileText className="w-4 h-4 text-muted-foreground" />
              <p className="text-sm font-semibold">Payout notes</p>
            </div>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{facility.notes}</p>
          </CardContent>
        </Card>
      )}

      {editOpen && (
        <EditHomeDialog
          facility={facility}
          onClose={() => setEditOpen(false)}
        />
      )}

      {recordOpen && (
        <RecordPayoutModal
          facilityId={residentFacilityId}
          homeName={cleanHomeName}
          obligations={obligations}
          residentNameFor={residentDisplayName}
          onClose={() => setRecordOpen(false)}
        />
      )}

      {placementOpen && (
        <PlacementModal
          facilityId={residentFacilityId}
          homeName={cleanHomeName}
          residents={placementResidentOptions}
          onClose={() => setPlacementOpen(false)}
        />
      )}

      {wrapResident && (
        <WrapResidentModal
          facilityId={residentFacilityId}
          homeName={cleanHomeName}
          resident={wrapResident}
          onClose={() => setWrapResident(null)}
        />
      )}

      {stopResident && (
        <StopPayoutModal
          homeName={cleanHomeName}
          resident={{ id: stopResident.id, name: stopResident.name }}
          rate={stopResident.rate}
          onClose={() => setStopResident(null)}
        />
      )}
    </div>
  );
}

import { filterAll } from "@/lib/paginatedFetch";
import React, { useState, useRef, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import SignedImage from "@/components/ui/SignedImage";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { canAccessPayroll, canAccess } from "@/lib/permissions";
import { provisionVendorFromStaff } from "@/lib/provisionVendorFromStaff";
import { STAFF_ROLE_COLORS, normalizeStaffRole, staffRoleLabel } from "@/lib/staffRoles";
import { useToast } from "@/components/ui/use-toast";
import { ArrowLeft, Clock, Camera, Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDateOnly, formatDateTimePT, formatHHMM } from "@/lib/timezone";
import StaffFormDialog from "@/components/workforce/StaffFormDialog";
import { DoNotRehireBanner, DoNotRehireControl } from "@/components/workforce/DoNotRehireControls";
import EmailBouncingBanner from "@/components/workforce/EmailBouncingBanner";
import ClockInOutButton from "@/components/workforce/ClockInOutButton";
import ShiftFormDialog from "@/components/workforce/ShiftFormDialog";
import StaffDocumentsTab from "@/components/workforce/StaffDocumentsTab";
import StaffOnboardingCard from "@/components/workforce/StaffOnboardingCard";
import StaffLinkedDocuments from "@/components/workforce/StaffLinkedDocuments";
import MissingDocumentsList from "@/components/documents/MissingDocumentsList";
import StaffAdminCertCard from "@/components/admincerts/StaffAdminCertCard";
import StaffApprovalsCard from "@/components/tasks/StaffApprovalsCard";
import StaffPayoutRunsCard from "@/components/payroll/StaffPayoutRunsCard";
import StaffLoansCard from "@/components/payments/StaffLoansCard";
import StaffAchPayeeCard from "@/components/payments/StaffAchPayeeCard";
import RecordPaymentDialog from "@/components/payments/RecordPaymentDialog";
import { payoutKeys } from "@/lib/payoutQueries";
import TimecardDetailModal from "@/components/timesheets/TimecardDetailModal";
import { akaList } from "@/lib/staffAka";
import { loadStaffTimecards } from "@/lib/timesheetsData";
import { showStaffRowPay, homeRateLabel, formatRate } from "@/lib/staffPayDisplay";

// How many timecards to list inline on the profile before linking through to
// the full, pre-filtered Timesheets page.
const TIMECARD_PREVIEW_LIMIT = 25;

const TIMECARD_STATUS_COLORS = {
  approved: "bg-emerald-100 text-emerald-700",
  submitted: "bg-blue-100 text-blue-700",
  admin_manual: "bg-indigo-100 text-indigo-700",
  rejected: "bg-red-100 text-red-600",
  not_submitted: "bg-gray-100 text-gray-500",
};

const SHIFT_COLORS = {
  scheduled: "bg-blue-100 text-blue-700",
  completed: "bg-emerald-100 text-emerald-700",
  missed:    "bg-red-100 text-red-600",
};

// Worker payment method (staff.payment_method). Values are the stored codes;
// labels stay human-readable in the UI.
const PAYMENT_METHODS = [
  { value: "direct_deposit", label: "Direct Deposit" },
  { value: "live_check", label: "Live Check" },
];

// Humanize a contractor_payment.payment_type code (e.g. "rate_correction").
const paymentTypeLabel = (t) => (t ? String(t).replace(/_/g, " ") : "—");

// Humanize a contractor_payment.method code. "other" is a real value in the
// ledger, not a placeholder — see PAYOUT_BACKFILL_NOTE.
const METHOD_LABELS = { ach: "ACH", check: "Check", zelle: "Zelle", cash: "Cash", other: "Other" };
const methodLabel = (m) => METHOD_LABELS[m] || (m ? String(m).replace(/_/g, " ") : "—");

// Rows backfilled from the old disbursement batches have no payment method:
// those batches recorded what was earned, never how the money moved.
const PAYOUT_BACKFILL_NOTE = "Paid before payment tracking existed — method not recorded.";

export default function StaffDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, functionalRole } = useAuth();
  const showPayroll = canAccessPayroll(functionalRole);
  const canManageVendors = canAccess(functionalRole, user?.role, "/vendors");
  const [editOpen, setEditOpen] = useState(false);
  // ?edit=pay (the payout screens' "Set rate" button) opens the edit form.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get("edit") === "pay") {
      setEditOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete("edit");
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [timecardRow, setTimecardRow] = useState(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [creatingVendor, setCreatingVendor] = useState(false);
  const [existingVendor, setExistingVendor] = useState(null);
  const [savingPaymentMethod, setSavingPaymentMethod] = useState(false);
  const photoInputRef = useRef();

  const { data: staff, isLoading } = useQuery({
    // showPayroll is in the key because the data layer strips pay_rate for
    // viewers without canViewPayRates (payRateVisibility.js). Without it, rows
    // fetched while stripped (e.g. during "View As" a lower role) stay cached
    // under the same key and are served after the role changes back.
    queryKey: ["staff", id, { payRates: showPayroll }],
    queryFn: () => base44.entities.Staff.filter({ id }).then(r => r[0]),
    enabled: !!id,
  });

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: shifts = [] } = useQuery({
    queryKey: ["shifts", id],
    queryFn: () => base44.entities.Shift.filter({ staff_id: id }),
    enabled: !!id,
  });
  const { data: timeLogs = [] } = useQuery({
    queryKey: ["timelogs", id],
    queryFn: () => base44.entities.TimeLog.filter({ staff_id: id }),
    enabled: !!id,
  });
  // Scheduled shifts = schedule_assignment rows (the live scheduling source of
  // truth). The old Summary card counted the legacy Shift entity, which is empty
  // for staff scheduled through the current system — hence "Total Shifts: 0".
  const { data: scheduleAssignments = [] } = useQuery({
    queryKey: ["schedule-assignments", id],
    queryFn: () => filterAll("ScheduleAssignment", { staff_id: id }, "-service_date"),
    enabled: !!id,
  });
  // This caregiver's own timecards, newest first, shaped for the shared viewer.
  const { data: timecardData = { rows: [], total: 0 } } = useQuery({
    queryKey: payoutKeys.staffTimecards(id),
    queryFn: () => loadStaffTimecards(id, TIMECARD_PREVIEW_LIMIT),
    enabled: !!id,
  });
  const { data: roleAssignments = [] } = useQuery({
    queryKey: ["staff-role-assignments", id, { payRates: showPayroll }],
    queryFn: () => base44.entities.StaffRoleAssignment.filter({ staff_id: id }),
    enabled: !!id,
  });

  // Payout history — payroll-restricted, read-only. Sourced from the contractor
  // payment ledger (contractor_payment) via get_staff_payment_history, which is
  // SECURITY DEFINER and scoped to this one staff member. The ledger is the
  // single record of money actually paid: it carries the pre-July history
  // backfilled from disbursement_entry AND everything cut through the check
  // register since, which the old disbursement-only source could never show.
  const { data: paymentRows = [] } = useQuery({
    queryKey: payoutKeys.staffHistory(id),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_staff_payment_history", { p_staff_id: id });
      if (error) throw error;
      return data || [];
    },
    enabled: !!id && showPayroll,
  });
  // Per-year TAXABLE totals — what would actually land on a 1099. Repayable
  // worker advances (taxable_1099 = false) and voided rows are excluded by the
  // function, so these chips are deliberately not the sum of the table below.
  const { data: taxableTotals = [] } = useQuery({
    queryKey: payoutKeys.staff1099(id),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_staff_1099_totals", { p_staff_id: id });
      if (error) throw error;
      return data || [];
    },
    enabled: !!id && showPayroll,
  });

  const facility = facilities.find(f => f.id === staff?.assigned_facility_id);

  // Shape the ledger rows for the table. The function already returns them
  // newest-first (pay_date DESC, created_at DESC) with llc_name and
  // facility_name resolved, so there is no client-side join or re-sort.
  const payoutHistory = React.useMemo(() => {
    const rows = paymentRows.map(r => ({
      id: r.id,
      payDate: r.pay_date || null,
      periodStart: r.period_start || null,
      periodEnd: r.period_end || null,
      facilityName: r.facility_name || r.llc_name || "—",
      // net_amount is what actually left the bank. (The 1099 totals add back
      // any loan installment: get_staff_1099_totals, 20261222123700.)
      // gross is null on rows backfilled from the check register, which never
      // recorded an earnings breakdown — so net is the only column populated
      // for every row.
      amount: Number(r.net_amount) || 0,
      method: r.method || null,
      reference: r.reference || null,
      paymentType: r.payment_type || null,
      source: r.source || null,
      // The adjustments this payment applied, each with the day it is for.
      // "Adjustments −$26.96" on a ledger row explains nothing; the ride and
      // its date do.
      adjustmentLines: Array.isArray(r.adjustment_lines) ? r.adjustment_lines : [],
    }));
    // Per-year TAXABLE totals, summed across LLCs (the function returns one row
    // per year per LLC).
    const byYear = {};
    for (const t of taxableTotals) {
      const year = String(t.tax_year ?? "");
      if (!year) continue;
      byYear[year] = (byYear[year] || 0) + (Number(t.total) || 0);
    }
    const yearTotals = Object.entries(byYear)
      .map(([year, total]) => ({ year, total }))
      .sort((a, b) => b.year.localeCompare(a.year));
    return { rows, yearTotals };
  }, [paymentRows, taxableTotals]);
  const fmtUSD = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const handleSetPaymentMethod = async (value) => {
    if (!staff || savingPaymentMethod || staff.payment_method === value) return;
    setSavingPaymentMethod(true);
    try {
      await base44.entities.Staff.update(staff.id, { payment_method: value });
      await qc.invalidateQueries({ queryKey: ["staff", id] });
      toast({ title: "Payment method updated" });
    } catch (err) {
      toast({ title: "Update failed", description: err.message, variant: "destructive" });
    } finally {
      setSavingPaymentMethod(false);
    }
  };

  // Check whether a Vendor record already exists for this staff member.
  React.useEffect(() => {
    let cancelled = false;
    if (!staff?.id || !canManageVendors) { setExistingVendor(null); return; }
    (async () => {
      try {
        const found = await base44.entities.Vendor?.filter({ staff_id: staff.id }, "", 1) ?? [];
        if (!cancelled) setExistingVendor(found[0] || null);
      } catch (err) {
        if (!cancelled) setExistingVendor(null);
      }
    })();
    return () => { cancelled = true; };
  }, [staff?.id, canManageVendors]);

  const handleCreateVendorFromStaff = async () => {
    if (!staff) return;
    setCreatingVendor(true);
    try {
      const { vendor, created } = await provisionVendorFromStaff(staff);
      setExistingVendor(vendor);
      toast({ title: created ? "Vendor created" : "Vendor already linked" });
    } catch (err) {
      toast({ title: "Create failed", description: err.message, variant: "destructive" });
    } finally {
      setCreatingVendor(false);
    }
  };

  async function handlePhotoUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !staff) return;
    setUploadingPhoto(true);
    try {
      // Straight to Supabase Storage: the staff's own folder in the private
      // care-home-files bucket (the staff-files lock covers it). The old
      // base44.functions.invoke("uploadStaffPhoto") path had no route and threw.
      const result = await uploadFileToSupabase(file, "uploadStaffDocument", { staffId: staff.id });
      if (!result.success) throw new Error(result.error || "Upload failed");
      await base44.entities.Staff.update(staff.id, { profile_image_url: result.publicUrl });
      qc.invalidateQueries(["staff", id]);
      qc.invalidateQueries(["all-staff"]);
      toast({ title: "Photo saved" });
    } catch (err) {
      toast({ title: "Could not save the photo", description: err.message, variant: "destructive" });
    } finally {
      setUploadingPhoto(false);
    }
  }
  const recentShifts = [...shifts].sort((a, b) => b.shift_date.localeCompare(a.shift_date)).slice(0, 10);
  const recentLogs = [...timeLogs].sort((a, b) => new Date(b.clock_in_time) - new Date(a.clock_in_time)).slice(0, 10);
  const akaNames = akaList(staff);
  const caregiverFullName = `${staff?.first_name || ""} ${staff?.last_name || ""}`.trim();
  // "Record payment" from the profile opens the SAME dialog the Payments
  // screen uses. It arrives with the worker locked and everything else blank —
  // there is no row behind it, so the company, period and gross are chosen in
  // the dialog rather than prefilled from a payout that may not exist.
  const [recordingPayment, setRecordingPayment] = useState(false);

  const hoursWorked = (log) => {
    if (!log.clock_out_time) return "—";
    const diff = (new Date(log.clock_out_time) - new Date(log.clock_in_time)) / 3600000;
    return `${diff.toFixed(1)}h`;
  };

  if (isLoading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (!staff) return <div className="text-center py-16 text-muted-foreground">Staff member not found.</div>;

  return (
    <div>
      <Link to="/staff" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4">
        <ArrowLeft className="w-4 h-4" /> Back to Staff
      </Link>

      <DoNotRehireBanner staff={staff} />
      {/* Renders only when this caregiver's address is known-bouncing. Placed
          above the header so it is the first thing read on the profile — the
          reason they look unresponsive is the address, not the person. */}
      <EmailBouncingBanner staff={staff} />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="flex items-center gap-4">
          {/* Profile Photo */}
          <div className="relative group shrink-0">
            {staff.profile_image_url ? (
              <SignedImage
                src={staff.profile_image_url}
                alt={staff.full_name}
                className="w-16 h-16 rounded-full object-cover border-2 border-border"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center text-xl font-bold text-muted-foreground border-2 border-border">
                {(staff.full_name || staff.first_name || "?")?.[0]?.toUpperCase()}
              </div>
            )}
            <button
              onClick={() => photoInputRef.current?.click()}
              className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            >
              {uploadingPhoto
                ? <Loader2 className="w-5 h-5 text-white animate-spin" />
                : <Camera className="w-5 h-5 text-white" />}
            </button>
            <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />
          </div>

          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-semibold text-foreground">{staff.first_name} {staff.last_name}</h1>
              <Badge variant="outline" className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(staff.role)] || ""}`}>{staffRoleLabel(staff.role)}</Badge>
              <Badge variant="outline" className={staff.status === "active" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500"}>{staff.status}</Badge>
            </div>
            {akaNames.length > 0 && (
              <p className="text-sm text-muted-foreground mt-1">
                <span className="font-medium">Also known as:</span> {akaNames.join(", ")}
              </p>
            )}
            {facility && <p className="text-sm text-muted-foreground mt-1">{facility.name}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ClockInOutButton staffId={staff.id} facilityId={staff.assigned_facility_id} />
          <Button variant="outline" size="sm" onClick={() => setShiftOpen(true)}>+ Shift</Button>
          {canManageVendors && (
            existingVendor ? (
              <Button variant="outline" size="sm" onClick={() => navigate("/vendors")} className="gap-1.5">
                <UserPlus className="w-3.5 h-3.5" /> View Vendor
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={handleCreateVendorFromStaff} disabled={creatingVendor} className="gap-1.5">
                <UserPlus className="w-3.5 h-3.5" /> {creatingVendor ? "Creating…" : "Create Vendor"}
              </Button>
            )
          )}
          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>Edit</Button>
          <DoNotRehireControl staff={staff} onChanged={() => qc.invalidateQueries({ queryKey: ["staff", id] })} />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Contact</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <Row label="Email" value={staff.contact_email || "—"} />
            <Row label="Phone" value={staff.contact_phone || "—"} />
            <Row label="Facility" value={facility?.name || "—"} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Summary</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {/* Counts the live schedule_assignment rows, not the legacy Shift
                entity (which was empty, so this read 0 for scheduled staff). */}
            <Row label="Scheduled Shifts" value={scheduleAssignments.length} />
            <Row label="Timecards" value={timecardData.total} />
            <Row label="Time Logs" value={timeLogs.length} />
          </CardContent>
        </Card>
      </div>

      {roleAssignments.length > 0 && (
        <Card className="mb-4">
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Roles & Pay</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {roleAssignments.map(ra => {
              const fac = facilities.find(f => f.id === ra.facility_id);
              return (
                <div key={ra.id} className="flex items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className={`text-xs ${STAFF_ROLE_COLORS[normalizeStaffRole(ra.staff_role)] || ""}`}>
                      {staffRoleLabel(ra.staff_role)}
                    </Badge>
                    {ra.is_primary && <span className="text-xs text-primary font-medium">(primary)</span>}
                    {ra.status === "inactive" && <span className="text-xs text-muted-foreground">(inactive)</span>}
                    <span className="text-muted-foreground">@ {fac?.name || ra.facility_id}</span>
                  </div>
                  {/* Every home row says its own rate, "Uses default rate" or
                      "No pay rate" (homeRateLabel), payroll viewers only. */}
                  {showPayroll && (() => {
                    const lbl = homeRateLabel(ra, staff);
                    return (
                      <span className={`whitespace-nowrap max-md:whitespace-normal ${lbl.kind === "override" ? "text-foreground" : lbl.kind === "missing" ? "text-red-700" : "text-muted-foreground"}`}>
                        {lbl.text}
                        {ra.pay_frequency && <span className="text-muted-foreground"> · {ra.pay_frequency.replace(/_/g, " ")}</span>}
                      </span>
                    );
                  })()}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Tax ID and the DEFAULT pay rate live on the staff row. The default
          applies at every home; a home row above shows its own rate only when
          it differs ("Different rate here"). See staffPayDisplay.js. */}
      {showPayroll && (
        staff.tax_id_last4 ||
        (showStaffRowPay(roleAssignments) && (staff.pay_rate || staff.pay_frequency))
      ) && (
        <Card className="mb-4">
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Tax & Pay</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {staff.tax_id_last4 && <Row label="Tax ID" value={`···-··-${staff.tax_id_last4} (${staff.tax_id_type?.toUpperCase() || "—"})`} />}
            {showStaffRowPay(roleAssignments) && staff.pay_rate && <Row label="Default Pay Rate (all homes)" value={formatRate(staff.pay_rate, staff.pay_rate_type)} />}
            {showStaffRowPay(roleAssignments) && staff.pay_frequency && <Row label="Frequency" value={staff.pay_frequency.replace(/_/g, " ")} />}
            {showStaffRowPay(roleAssignments) && staff.pay_cycle_start_date && <Row label="Cycle Start" value={staff.pay_cycle_start_date} />}
          </CardContent>
        </Card>
      )}

      {/* Payment Method — payroll-restricted, editable */}
      {showPayroll && (
        <Card className="mb-4">
          <CardHeader className="pb-3"><CardTitle className="text-sm text-muted-foreground">Payment Method</CardTitle></CardHeader>
          <CardContent>
            <div className="inline-flex rounded-md border border-border p-0.5">
              {PAYMENT_METHODS.map(opt => {
                const selected = staff.payment_method === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={savingPaymentMethod}
                    onClick={() => handleSetPaymentMethod(opt.value)}
                    className={`px-3 py-1.5 text-sm rounded transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              {!staff.payment_method && <span>No payment method selected yet.</span>}
              {savingPaymentMethod && (
                <span className="inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Saving…</span>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ACH Payees — payroll-restricted. One row per company the worker is
          set up at; the payee name as the bank shows it is editable on active
          rows, so the blanks get filled in as they come up. */}
      {showPayroll && (
        <StaffAchPayeeCard staffId={id} staffName={caregiverFullName} akaNames={akaNames} />
      )}

      {/* Payout History — payroll-restricted, read-only; sourced from the
          contractor payment ledger (contractor_payment) via
          get_staff_payment_history. */}
      {showPayroll && (
        <Card className="mb-4">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <CardTitle className="text-sm text-muted-foreground">Payout History</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setRecordingPayment(true)}>
              Record payment
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {/* Read-only list. To change how a payout was paid (ACH -> check,
                check number, date, bank) the edit lives on Payments -> History. */}
            <p
              className="mx-4 mb-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900"
              data-testid="payout-history-edit-note"
            >
              This list is read-only. To edit a payout (for example ACH to check, the
              check number, date or bank), go to{" "}
              <Link to="/payments?tab=history" className="font-medium underline">
                Payments &rarr; History
              </Link>{" "}
              and use Edit on that row.
            </p>
            {payoutHistory.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">No payouts recorded.</p>
            ) : (
              <>
                {/* Per-year TAXABLE totals — 1099-reportable money only, grouped
                    by the year of the pay date. Repayable advances and voided
                    rows are excluded, so these do not equal the column below. */}
                <div className="flex flex-wrap gap-2 px-4 pb-3">
                  {payoutHistory.yearTotals.map(y => (
                    <div key={y.year} className="flex items-baseline gap-1.5 rounded-md border border-border px-2.5 py-1">
                      <span className="text-xs text-muted-foreground">{y.year} Taxable</span>
                      <span className="text-sm font-semibold tabular-nums">{fmtUSD(y.total)}</span>
                    </div>
                  ))}
                </div>
                <div className="max-h-80 overflow-y-auto border-t border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Period</TableHead>
                        <TableHead>Facility</TableHead>
                        <TableHead>Method</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {payoutHistory.rows.map(r => (
                        <TableRow key={r.id}>
                          <TableCell className="text-sm whitespace-nowrap">
                            {r.periodStart || r.periodEnd ? (
                              `${formatDateOnly(r.periodStart)} – ${formatDateOnly(r.periodEnd)}`
                            ) : (
                              /* Check-register rows carry no earnings period —
                                 show the pay date rather than an empty cell. */
                              <span className="text-muted-foreground">
                                Paid {r.payDate ? formatDateOnly(r.payDate) : "—"}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-sm">{r.facilityName}</TableCell>
                          <TableCell className="text-sm">
                            {r.source === "disbursement_backfill" ? (
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span className="text-muted-foreground cursor-help">—</span>
                                  </TooltipTrigger>
                                  <TooltipContent>{PAYOUT_BACKFILL_NOTE}</TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            ) : (
                              <span className="whitespace-nowrap">
                                {methodLabel(r.method)}
                                {r.reference && (
                                  <span className="text-muted-foreground"> · {r.reference}</span>
                                )}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground capitalize">
                            {paymentTypeLabel(r.paymentType)}
                            {r.adjustmentLines.length > 0 && (
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span className="ml-1 cursor-help underline decoration-dotted underline-offset-2">
                                      +{r.adjustmentLines.length} adj
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent className="max-w-sm">
                                    <ul className="space-y-0.5">
                                      {r.adjustmentLines.map(a => (
                                        <li key={a.id} className="flex gap-1.5">
                                          <span className="tabular-nums font-medium">
                                            {Number(a.amount) < 0 ? "−" : "+"}{fmtUSD(Math.abs(Number(a.amount) || 0))}
                                          </span>
                                          {a.service_date && (
                                            <span className="tabular-nums">{formatDateOnly(a.service_date)}</span>
                                          )}
                                          <span>{a.description}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            )}
                          </TableCell>
                          <TableCell className="text-sm text-right tabular-nums">{fmtUSD(r.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* Loans — repayable advances and the installments already taken against
          them. Payroll-restricted, beside Payout History because the two are
          read together: what went out, and what is still owed back. */}
      {showPayroll && <StaffLoansCard staffId={id} staffName={caregiverFullName} />}

      {showPayroll && recordingPayment && (
        <RecordPaymentDialog
          staffId={id}
          staffName={caregiverFullName}
          // Payout History, the 1099 chips, the Loans card, the timesheet
          // table and the Outstanding tab are all keyed under the shared
          // payout root, which the record mutation's onSuccess refetches
          // (src/hooks/usePayoutMutations.js). Nothing to invalidate here.
          onClose={() => setRecordingPayment(false)}
        />
      )}

      {/* Contractor Payment Statement — payroll-restricted, read-only. One row
          per payout-run line (disbursement_entry) for this worker: the period,
          the company by name, days, gross, adjustments, net, and how the money
          moved. Each row links to the payout run it belongs to; nothing is
          editable from the profile. */}
      {showPayroll && <StaffPayoutRunsCard staffId={id} staff={staff} />}

      {/* Timesheet History — this caregiver's own timecards, newest first.
          "View" opens the exact same drawer used on the Timesheets page
          (TimecardDetailModal). Shows no pay — work date, home, status, signed. */}
      <Card className="mb-4">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
            <Clock className="w-4 h-4" /> Timesheet History
          </CardTitle>
          {timecardData.total > 0 && (
            <Link
              to={`/timesheets?caregiver=${encodeURIComponent(caregiverFullName)}`}
              className="text-xs text-primary hover:underline"
            >
              View all in Timesheets →
            </Link>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {timecardData.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No timecards yet.</p>
          ) : (
            <>
              <div className="max-h-96 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Work Date</TableHead>
                      <TableHead>Home</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Signed</TableHead>
                      <TableHead className="text-right">View</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {timecardData.rows.map(r => (
                      <TableRow key={r.tc.id}>
                        <TableCell className="text-sm whitespace-nowrap">{formatDateOnly(r.workDate)}</TableCell>
                        <TableCell className="text-sm">{r.homeName}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className={`text-xs capitalize ${TIMECARD_STATUS_COLORS[r.statusKey] || ""}`}>
                            {r.statusLabel}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                          {r.signedAt ? formatDateTimePT(r.signedAt) : "—"}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button size="sm" variant="ghost" onClick={() => setTimecardRow(r)}>View</Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {timecardData.total > timecardData.rows.length && (
                <div className="px-4 py-3 text-xs text-muted-foreground border-t border-border">
                  Showing {timecardData.rows.length} of {timecardData.total}.{" "}
                  <Link
                    to={`/timesheets?caregiver=${encodeURIComponent(caregiverFullName)}`}
                    className="text-primary hover:underline"
                  >
                    View all in Timesheets →
                  </Link>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Shifts */}
      <Card className="mb-4">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-sm text-muted-foreground">Recent Shifts</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {recentShifts.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No shifts yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentShifts.map(s => (
                  <TableRow key={s.id}>
                    <TableCell className="text-sm">{formatDateOnly(s.shift_date)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatHHMM(s.start_time)} – {formatHHMM(s.end_time)}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`text-xs capitalize ${SHIFT_COLORS[s.status] || ""}`}>{s.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Time Logs */}
      <Card className="mb-4">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
            <Clock className="w-4 h-4" /> Recent Time Logs
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {recentLogs.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No time logs yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Clock In</TableHead>
                  <TableHead>Clock Out</TableHead>
                  <TableHead>Hours</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentLogs.map(l => (
                  <TableRow key={l.id}>
                    <TableCell className="text-sm">{formatDateTimePT(l.clock_in_time)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {l.clock_out_time ? formatDateTimePT(l.clock_out_time) : <span className="text-amber-600 font-medium">Active</span>}
                    </TableCell>
                    <TableCell className="text-sm">{hoursWorked(l)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Administrator certificate: read-only, only when a certificate person is linked to this staff row and the viewer is one of the five seats. */}
      <StaffAdminCertCard staffId={staff.id} />

      {/* Approval requests about this person (holiday pay, bonuses, rate changes). Read follows task row security. */}
      <StaffApprovalsCard staffId={staff.id} />

      {/* Onboarding and training (renders nothing when the seat cannot see it) */}
      <StaffOnboardingCard staffId={staff.id} staffName={staff.full_name || `${staff.first_name || ""} ${staff.last_name || ""}`.trim()} />

      {/* Documents */}
      <MissingDocumentsList kind="staff" id={staff.id} />
      <StaffDocumentsTab
        staffId={staff.id}
        staffName={staff.full_name || `${staff.first_name || ""} ${staff.last_name || ""}`.trim()}
        careHomeSlug="abounding-peace-elderly-care"
      />
      <StaffLinkedDocuments staffId={staff.id} />

      <StaffFormDialog open={editOpen} onOpenChange={setEditOpen} staff={staff} />
      <ShiftFormDialog open={shiftOpen} onOpenChange={setShiftOpen} preselectedStaffId={staff.id} />
      {timecardRow && (
        <TimecardDetailModal
          row={timecardRow}
          onClose={() => setTimecardRow(null)}
          onSaved={() => { setTimecardRow(null); qc.invalidateQueries({ queryKey: payoutKeys.staffTimecards(id) }); }}
        />
      )}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-foreground text-right min-w-0 [overflow-wrap:anywhere]">{value}</span>
    </div>
  );
}
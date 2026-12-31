import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useResidentRecordViewAudit } from "@/lib/residentViewAudit";
import { base44 } from "@/api/base44Client";
import { canSeeResidentBillingTab, canTransferOrDischargeResident, canViewIncidentReports } from "@/lib/permissions";
import ResidentIncidentsTab from "@/components/residents/ResidentIncidentsTab";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, Link, useNavigate, useSearchParams } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { ArrowLeft, Pencil, ArrowRightLeft, CalendarOff, Trash2, PauseCircle, LogOut, StickyNote, Upload, RotateCcw, RefreshCw, FileText } from "lucide-react";
import { format, parseISO } from "date-fns";
import HoldEventDialog from "@/components/billing/HoldEventDialog.jsx";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import TransferDialog from "@/components/residents/TransferDialog";
import AssignmentHistory from "@/components/residents/AssignmentHistory";
import ResidentBillingTab from "@/components/billing/ResidentBillingTab";
import IncomeTab from "@/components/resident/IncomeTab";
import ResidentOverviewCard from "@/components/residents/ResidentOverviewCard";
import ResidentContactsSection from "@/components/residents/ResidentContactsSection";
import ResidentEditDialog from "@/components/residents/ResidentEditDialog";
import ResidentStickyHeader from "@/components/residents/ResidentStickyHeader";
import { useScrolledPast } from "@/hooks/useScrolledPast";
import { logActivity } from "@/lib/activityLog";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { supabase } from "@/lib/supabaseClient";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ResidentNotesTab from "@/components/notes/ResidentNotesTab";
import { useAuth } from "@/lib/AuthContext";
import MARTab from "@/components/care/MARTab";
import AssessmentsTab from "@/components/care/AssessmentsTab";
import FirstWeekCheckCard from "@/components/placement/FirstWeekCheckCard";
import ComplianceTab from "@/components/compliance/ComplianceTab";
import ResidentDocumentsTab from "@/components/residents/ResidentDocumentsTab";
import MissingDocumentsList from "@/components/documents/MissingDocumentsList";
import InsuranceTab from "@/components/residents/InsuranceTab";
import TransportationTab from "@/components/residents/TransportationTab";
import ResidentAlertsTab from "@/components/residents/ResidentAlertsTab";
import ResidentTasksTab from "@/components/residents/ResidentTasksTab";
import ResidentBillingAlertBanner from "@/components/residents/ResidentBillingAlertBanner";
import DischargedResidentBanner from "@/components/residents/DischargedResidentBanner";
import BedLeasePayoutActiveBadge from "@/components/residents/BedLeasePayoutActiveBadge";
import DoNotReadmitBanner from "@/components/residents/DoNotReadmitBanner";
import CustomRateBanner from "@/components/residents/CustomRateBanner";
import ActiveHoldBanner from "@/components/billing/ActiveHoldBanner";
import HoldHistory from "@/components/billing/HoldHistory";
import BedLeasePrivatePayBanner from "@/components/billing/BedLeasePrivatePayBanner";
import ResidentCommunicationsTab from "@/components/residents/ResidentCommunicationsTab";
import StayHistorySection from "@/components/residents/StayHistorySection";
import ReactivateResidentDialog from "@/components/residents/ReactivateResidentDialog";
import { isInactiveResident } from "@/lib/residentStatus";
import LimitedResidentView from "@/components/residents/LimitedResidentView";
import { isLimitedResidentViewer } from "@/lib/limitedResidentView";
import OverseerResidentView from "@/components/residents/OverseerResidentView";
import { isOverseerResidentViewer } from "@/lib/overseerResident";
import { DISCHARGE_TYPES, statusForDischargeType } from "@/lib/dischargeTypes";
import { todayLA } from "@/lib/dateLA";
import { canReactivateResident } from "@/lib/permissions";
import { fetchProfilesForDischargeAudit, logDischargeAudit } from "@/lib/dischargeAudit";
import { displayActor } from "@/lib/billingAudit";
import { useMobileTitle } from "@/contexts/MobileTitleContext";

// Blank on purpose — discharge_date and discharge_type are REQUIRED. No
// silently-defaulted "today", no defaulted type: a wrong discharge date
// misprices the final invoice and a wrong type mislabels the record.
const EMPTY_DISCHARGE_FORM = { date: "", type: "", reason: "" };

function FullResidentDetail() {
  const { id } = useParams();
  useResidentRecordViewAudit(id, "resident_detail");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();

  const { backPath: returnPath, getBackLabel } = useReturnTo();
  const backPath = returnPath || "/residents";
  const backLabel = getBackLabel("Back to Residents");

  const [transferOpen, setTransferOpen] = useState(false);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [dischargeForm, setDischargeForm] = useState(EMPTY_DISCHARGE_FORM);
  const [vacatingOpen, setVacatingOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [reactivateOpen, setReactivateOpen] = useState(false);
  const [holdDialogOpen, setHoldDialogOpen] = useState(false);
  const [holdDialogMode, setHoldDialogMode] = useState("place"); // "place" | "return"
  const [vacateDate, setVacateDate] = useState("");
  const [vacateNotes, setVacateNotes] = useState("");
  const [noteForm, setNoteForm] = useState({ note_type: "care", note_text: "" });
  const [searchParams] = useSearchParams();
  const { actualFunctionalRole, actualUser } = useAuth();
  const canReactivate = canReactivateResident(actualFunctionalRole, actualUser?.role, actualUser);
  const focusNoteId = searchParams.get("note") || null;
  // The Billing tab is this resident's FINANCE workspace: billing profiles,
  // invoices, payments, collections, PNI and the intercompany transfer. It
  // carried no role gate, and a placement agent's route list includes
  // /residents/:id, so that seat could adjust an invoice, raise a credit memo,
  // split a payment, apply a deposit or post a transfer (owner decision
  // 2026-11-23: it should not).
  //
  // The tab is hidden when the PRIMARY functional role is placement_agent, and for
  // nobody else (canSeeResidentBillingTab). It is a deny-list of one, NOT the
  // list of billing-write roles: other seats reach this page without being in
  // that list (a platform admin with no functional role, someone who arrives
  // through an additional role or a tab grant), and they see the tab today and
  // must keep it. Its own billing need -- whether activation/billing setup is
  // finished -- is on the pipeline board, which reads billing_setup_complete and
  // is untouched.
  //
  // The database refuses a placement agent's writes regardless
  // (can_write_billing_data()); this only stops the UI offering an action the
  // server will reject.
  // actualFunctionalRole, not the effective one: AuthContext is explicit that
  // a permission gate reads the REAL identity ("NEVER use effectiveUser to
  // decide what the impersonator is allowed to do"), and the adjacent
  // canReactivate check above does the same. The server agrees -- its gate
  // reads the real auth.uid() too -- so an impersonating executive keeps the
  // tab, which is the documented intent.
  const canSeeBilling = canSeeResidentBillingTab(actualFunctionalRole);
  // Incident reports: same seats the database lets read incident_report (canViewIncidentReports).
  const canSeeIncidents = canViewIncidentReports(actualFunctionalRole);

  // Placement agents do not transfer or discharge residents (owner decision 2026-11-28). transfer_resident and
  // discharge_resident run as the caller, and with placement_agent out of can_write_billing_data() a transfer would
  // finish with no final invoice and a private-pay discharge would leave the billing profile active. False for
  // placement_agent only; true for every other role, so nothing changes for them. UI control only: the RPCs
  // themselves are not gated in the database.
  const canTransferDischarge = canTransferOrDischargeResident(actualFunctionalRole);

  const [activeTab, setActiveTab] = useState(() => {
    const requested = searchParams.get("tab") || "notes";
    // Hold History used to be a Billing sub-tab (?tab=billing&sub=holds); old links land on its own tab now.
    if (requested === "billing" && searchParams.get("sub") === "holds") return "holds";
    return requested === "billing" && !canSeeBilling ? "notes" : requested;
  });
  // Keep the visible outer tab in sync with ?tab so deep-links / assistant
  // co-navigation select the right tab even when this page is ALREADY mounted
  // (the useState initializer above only runs on first mount). Display-only:
  // no data or billing logic is touched. When ?tab is absent we keep whatever
  // tab is currently active (preserves the default and any manual selection).
  const tabParam = searchParams.get("tab");
  useEffect(() => {
    if (!tabParam) return;
    // A deep link to ?tab=billing from a seat without billing access would
    // otherwise select a trigger that is not rendered, leaving a blank page.
    if (tabParam === "billing" && !canSeeBilling) return;
    setActiveTab(tabParam);
  }, [tabParam, canSeeBilling]);
  const [uploading, setUploading] = useState(false);
  // Drives the Billing tab's inner sub-tab focus. Carries a nonce so repeated
  // "View hold history" clicks re-fire the effect in ResidentBillingTab even
  // after the user has navigated to another billing sub-tab.
  const [billingFocus, setBillingFocus] = useState(null);

  const { data: resident, isLoading } = useQuery({
    queryKey: ["residents", "by-id", id],
    queryFn: () => base44.entities.Resident.filter({ id }).then(r => r[0]),
    enabled: !!id,
    staleTime: 30000,
  });

  const { data: allAssignments = [] } = useQuery({
    queryKey: ["resident-assignments", id],
    queryFn: () => base44.entities.Assignment.filter({ resident_id: id }),
    enabled: !!id,
    staleTime: 30000,
  });

  const { data: billingProfiles = [] } = useQuery({
    queryKey: ["billing-profiles", id],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: id }),
    enabled: !!id,
    staleTime: 30000,
  });

  const { data: beds = [] }       = useQuery({ queryKey: ["all-beds"],   queryFn: () => base44.entities.Bed.list(),      staleTime: 60000 });
  const { data: rooms = [] }      = useQuery({ queryKey: ["all-rooms"],  queryFn: () => base44.entities.Room.list(),     staleTime: 60000 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list(), staleTime: 60000 });

  const bedMap      = useMemo(() => Object.fromEntries(beds.map(b => [b.id, b])),      [beds]);
  const roomMap     = useMemo(() => Object.fromEntries(rooms.map(r => [r.id, r])),     [rooms]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);

  const activeAssignment  = useMemo(() => allAssignments.find(a => a.status === "active"), [allAssignments]);
  const activeBed         = activeAssignment ? bedMap[activeAssignment.bed_id] : null;
  const activeRoom        = activeBed ? roomMap[activeBed.room_id] : null;
  const activeFacility    = activeRoom ? facilityMap[activeRoom.facility_id] : null;
  const activeBillingProfile = billingProfiles.find(p => p.status === "active" && p.is_primary)
    || billingProfiles.find(p => p.status === "active");

  const { data: holdEvents = [] } = useQuery({
    queryKey: ["hold-events", id],
    queryFn: () => base44.entities.ResidentHoldEvent.filter({ resident_id: id }, "-hold_start", 20),
    enabled: !!id,
    staleTime: 30000,
  });

  const activeHoldEvent = holdEvents.find(e => e.status === "active");

  // Open backfill plan(s) naming this resident as the one moving out. Display only.
  const { data: movingOutPlans = [] } = useQuery({
    queryKey: ["resident-backfill-plans", id],
    queryFn: () => base44.entities.BackfillPlan.filter({ outgoing_resident_id: id }, "-created_date", 20),
    enabled: !!id,
    staleTime: 30000,
  });
  const movingOutPlan = movingOutPlans
    .filter(p => (p.status === "planned" || p.status === "pending") && p.expected_vacancy_date)
    .sort((a, b) => String(a.expected_vacancy_date).localeCompare(String(b.expected_vacancy_date)))[0];

  // Condensed sticky identity bar. An IntersectionObserver (NOT a scroll
  // listener) watches a zero-height sentinel that ResidentOverviewCard renders
  // at the bottom edge of its IDENTITY ROW — see useScrolledPast.
  //
  // The sentinel is why this is not simply a ref on the card wrapper: the card
  // also carries Health Summary, Health Flags and Responsible Party, so on a
  // resident with a long health summary it filled most of the viewport and the
  // bar did not appear until the user had scrolled nearly to the bottom. Keying
  // off the identity row makes the trigger point independent of card height.
  // Observing only starts once the resident has loaded and the card is mounted.
  const identityEndRef = useRef(null);
  const headerScrolledPast = useScrolledPast(identityEndRef, !!resident);

  // Shared by the quick-actions bar and the sticky bar so both open the face
  // sheet identically.
  const openFaceSheet = useCallback(() => {
    if (!id) return;
    window.open(`/residents/${id}/face-sheet`, "_blank", "noopener,noreferrer");
  }, [id]);

  // Discharge resident — ONE atomic Supabase RPC. discharge_resident sets the
  // status and discharge fields, nulls the bed/room pointers, closes the stay
  // and the active assignment, releases the bed, deactivates recurring billing
  // profiles, closes open holds, resolves alerts, and writes the
  // resident_status_history row — all in a single transaction, all or nothing.
  // The UI does NONE of that itself.
  //
  // Billing IS part of it and is NOT optional: the function always runs the
  // final-invoice loop (calling generate_discharge_final_invoice per billing
  // profile), billing through p_bill_through, which coalesces to the discharge
  // date. The bed is released unconditionally. There is no way to discharge
  // without generating final invoices.
  const dischargeMutation = useMutation({
    mutationFn: async () => {
      const { date, type, reason } = dischargeForm;
      if (!canTransferDischarge) throw new Error("Discharging a resident is not available for your role.");
      // Belt-and-braces — the confirm button is already disabled without these,
      // and the RPC raises on them too.
      if (!date) throw new Error("Discharge date is required.");
      if (!type) throw new Error("Discharge type is required.");

      // Snapshot the profiles this discharge is about to close, BEFORE it runs.
      // The RPC returns only a count, and afterwards every one of them reads
      // back inactive — this is the only way the audit trail can name which
      // payers were stopped. Never throws; [] just means those rows are skipped.
      const previousStatus = resident?.status || null;
      const profilesBefore = await fetchProfilesForDischargeAudit(id);

      const { data, error } = await supabase.rpc('discharge_resident', {
        p_resident_id: id,
        p_discharge_date: date,
        p_discharge_type: type,
        p_bill_through: date,
        p_reason: reason || null,
      });

      // Validation failures RAISE inside the function, so they arrive here as
      // `error` with the Postgres message (future date, unknown type, already
      // discharged, …) and nothing was written.
      if (error) throw new Error(error.message);
      if (!data?.success) throw new Error(data?.reason || "Discharge failed.");

      // Billing audit trail. Additive and best-effort: the RPC has already
      // committed by the time this runs and every write inside is individually
      // wrapped, so a logging failure cannot fail or roll back the discharge.
      await logDischargeAudit({
        residentId: id,
        dischargeDate: date,
        dischargeType: type,
        reason: reason || null,
        previousStatus,
        result: data,
        profilesBefore,
        performedBy: actualUser ? displayActor(actualUser) : undefined,
      });

      return data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["resident-assignments", id] });
      qc.invalidateQueries({ queryKey: ["all-beds"] });
      qc.invalidateQueries({ queryKey: ["billing-profiles", id] });
      qc.invalidateQueries({ queryKey: ["resident-stays", id] });
      qc.invalidateQueries({ queryKey: ["resident-invoices", id] });
      setDischargeOpen(false);
      setDischargeForm(EMPTY_DISCHARGE_FORM);

      const bits = [`status: ${data.status_set}`];
      if (data.assignments_closed) bits.push(`${data.assignments_closed} assignment(s) closed`);
      if (data.beds_freed) bits.push(`${data.beds_freed} bed(s) freed`);
      if (data.profiles_deactivated) bits.push(`${data.profiles_deactivated} recurring profile(s) deactivated`);
      if (data.holds_closed) bits.push(`${data.holds_closed} hold(s) closed`);
      if (data.alerts_resolved) bits.push(`${data.alerts_resolved} alert(s) resolved`);
      toast({ title: "Resident discharged", description: bits.join(" · ") });

      // Billing always runs inside the RPC — report what it produced.
      const invoices = data.invoices || [];
      const skipped = data.skipped || [];
      toast({
        title: invoices.length
          ? `Final invoice: ${invoices.length} generated`
          : "Final invoice: nothing to bill",
        description: skipped.map(s => `${s.payer}: ${s.reason}`).join(" · ") || undefined,
      });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Add note → ResidentNote entity (quick action). Legacy "communication" type
  // maps to "internal" in the new model.
  const noteMutation = useMutation({
    mutationFn: () => base44.entities.ResidentNote.create({
      resident_id: id,
      note_type: noteForm.note_type === "communication" ? "internal" : noteForm.note_type,
      body: noteForm.note_text,
      author_user_id: actualUser?.id,
      author_role: actualFunctionalRole || null,
      pinned: false,
      attachments: [],
      thread: [],
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", id] });
      setNoteForm({ note_type: "care", note_text: "" });
      setNoteOpen(false);
      setActiveTab("notes");
      toast({ title: "Note added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const backfillMutation = useMutation({
    mutationFn: () => {
      if (!activeBed || !vacateDate) throw new Error("Missing bed or date.");
      return base44.entities.BackfillPlan.create({
        bed_id: activeBed.id,
        outgoing_resident_id: id,
        expected_vacancy_date: vacateDate,
        status: "planned",
        notes: vacateNotes || undefined,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-backfill-plans", id] });
      qc.invalidateQueries({ queryKey: ["backfill-plans"] });
      toast({ title: "Backfill plan created" });
      setVacatingOpen(false); setVacateDate(""); setVacateNotes("");
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => base44.entities.Resident.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["residents"] }); navigate("/residents"); },
  });

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    try {
      // Upload straight to Supabase Storage (resident-photos bucket) via the
      // client-side helper. The base64 + base44.functions.invoke path is dead
      // off-platform (uploadResidentPhotoToSupabase is unrouted and throws).
      const result = await uploadFileToSupabase(file, 'uploadResidentPhotoToSupabase', { resident_id: id });
      if (!result.success) throw new Error(result.error || "Upload failed");
      // Save URL directly to resident record
      await base44.entities.Resident.update(id, { profile_image_url: result.publicUrl });
      qc.invalidateQueries({ queryKey: ["residents"] });
      toast({ title: "Photo uploaded" });
    } catch (err) {
      console.error("Upload error:", err);
      toast({ title: "Error uploading photo", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  // Phone top bar shows the resident's name (no-op on desktop).
  useMobileTitle(
    resident
      ? (resident.full_name || `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Resident")
      : "Resident",
  );

  if (isLoading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (!resident) {
    return <div className="text-center py-16 text-muted-foreground">Resident not found.</div>;
  }

  const isOnHold = !!activeHoldEvent || activeBillingProfile?.hold_services;

  return (
    <div>
      {/* Condensed identity bar — pins once the full overview card scrolls off.
          Rendered first so its sticky origin is the top of the page; it is
          zero-height at rest and never shifts the layout below it. */}
      <ResidentStickyHeader
        visible={headerScrolledPast}
        resident={resident}
        assignments={allAssignments}
        activeFacility={activeFacility}
        activeRoom={activeRoom}
        activeBed={activeBed}
        activeBillingProfile={activeBillingProfile}
        onEdit={() => setEditOpen(true)}
        onTransfer={() => setTransferOpen(true)}
        onFaceSheet={openFaceSheet}
        canTransfer={canTransferDischarge && !!activeAssignment && !isInactiveResident(resident.status)}
      />

      <button onClick={() => navigate(backPath)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4 max-md:hidden">
        <ArrowLeft className="w-4 h-4" /> {backLabel}
      </button>

      <DoNotReadmitBanner resident={resident} />

      <DischargedResidentBanner resident={resident} />

      <BedLeasePrivatePayBanner resident={resident} />

      <div className="mb-4 empty:mb-0">
        <BedLeasePayoutActiveBadge resident={resident} />
      </div>

      {/* Informational (violet) — an active billing profile bills at an
          approved exception to the standard rate. Renders nothing when no
          active profile is flagged. */}
      <CustomRateBanner residentId={resident?.id} />

      <ActiveHoldBanner
        holdEvent={activeHoldEvent}
        onViewHistory={() => setActiveTab("holds")}
      />

      {movingOutPlan && (
        <Link
          to={`/backfill/${movingOutPlan.id}`}
          className="mb-4 inline-flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-800 hover:bg-amber-100"
        >
          <CalendarOff className="w-4 h-4" />
          Moving out {format(parseISO(movingOutPlan.expected_vacancy_date), "MMM d, yyyy")}
        </Link>
      )}

      {/* Quick Actions Bar. On phones it is a grid of small tiles, four
          across (phone-action-grid in mobile.css), so every action shows. */}
      <div className="flex flex-wrap items-center gap-2 mb-5 phone-action-grid">
        <Button size="sm" variant="outline" onClick={() => document.getElementById("photo-input")?.click()} disabled={uploading}>
          <Upload className="w-3.5 h-3.5 mr-1.5" />{uploading ? "Uploading..." : "Change Photo"}
        </Button>
        <input
          id="photo-input"
          type="file"
          accept="image/*"
          onChange={handlePhotoUpload}
          className="hidden"
        />
        <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
          <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit
        </Button>
        {/* Printable one-page PHI summary. Opens in a new tab so the profile
            (and any in-progress dialog state) is left untouched. */}
        <Button size="sm" variant="outline" onClick={openFaceSheet}>
          <FileText className="w-3.5 h-3.5 mr-1.5" />Face Sheet
        </Button>
        {canTransferDischarge && activeAssignment && !isInactiveResident(resident.status) && (
          <Button size="sm" variant="outline" onClick={() => setTransferOpen(true)}>
            <ArrowRightLeft className="w-3.5 h-3.5 mr-1.5" />Transfer
          </Button>
        )}
        {activeHoldEvent ? (
          <>
            <Button size="sm" variant="outline"
              className="border-amber-400 text-amber-700 hover:bg-amber-50"
              onClick={() => { setHoldDialogMode("update"); setHoldDialogOpen(true); }}>
              <Pencil className="w-3.5 h-3.5 mr-1.5" />Update Hold
            </Button>
            <Button size="sm" variant="outline"
              className="border-emerald-400 text-emerald-700 hover:bg-emerald-50"
              onClick={() => { setHoldDialogMode("return"); setHoldDialogOpen(true); }}>
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />Mark Returned
            </Button>
          </>
        ) : (
          !isInactiveResident(resident.status) && (
            <Button size="sm" variant="outline"
              className={isOnHold ? "border-amber-400 text-amber-700 hover:bg-amber-50" : ""}
              onClick={() => { setHoldDialogMode("place"); setHoldDialogOpen(true); }}>
              <PauseCircle className="w-3.5 h-3.5 mr-1.5" />Place on Hold
            </Button>
          )
        )}
        {activeAssignment && !isInactiveResident(resident.status) && (
          <Button size="sm" variant="outline" onClick={() => setVacatingOpen(true)}>
            <CalendarOff className="w-3.5 h-3.5 mr-1.5" />Mark Vacating
          </Button>
        )}
        {canTransferDischarge && !isInactiveResident(resident.status) && (
          <Button size="sm" variant="outline" className="border-orange-300 text-orange-700 hover:bg-orange-50" onClick={() => setDischargeOpen(true)}>
            <LogOut className="w-3.5 h-3.5 mr-1.5" />Discharge
          </Button>
        )}
        {/* Reactivation entry point — only for a resident who is no longer
            active (discharged / deceased / evicted / archived), and only for
            roles the reactivate_resident RPC will actually accept. */}
        {isInactiveResident(resident.status) && canReactivate && (
          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => setReactivateOpen(true)}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />Reactivate Resident
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => setNoteOpen(true)}>
          <StickyNote className="w-3.5 h-3.5 mr-1.5" />Add Note
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive ml-auto" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="w-3.5 h-3.5" />
        </Button>
      </div>

      <ResidentBillingAlertBanner residentId={resident?.id} />

      {/* Overview Command Card. The sticky bar is triggered by the sentinel the
          card renders after its identity row (identityEndRef) — NOT by the card
          as a whole, whose height varies with the health summary. */}
      <div className="mb-5">
        <ResidentOverviewCard
          resident={resident}
          activeFacility={activeFacility}
          activeRoom={activeRoom}
          activeBed={activeBed}
          activeAssignment={activeAssignment}
          activeBillingProfile={activeBillingProfile}
          identityEndRef={identityEndRef}
        />
      </div>

      {/* Tabbed sections */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="mb-4">
        <TabsList className="mb-4">
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="mar">MAR</TabsTrigger>
          <TabsTrigger value="assessments">Assessments</TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
          {canSeeBilling && <TabsTrigger value="billing">Billing</TabsTrigger>}
          <TabsTrigger value="income">Income</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="contacts">Contacts</TabsTrigger>
          <TabsTrigger value="communications">Communications</TabsTrigger>
          <TabsTrigger value="alerts">Alerts</TabsTrigger>
          <TabsTrigger value="tasks">Tasks</TabsTrigger>
          <TabsTrigger value="insurance">Insurance</TabsTrigger>
          <TabsTrigger value="transportation">PCP & Transportation</TabsTrigger>
          {canSeeIncidents && <TabsTrigger value="incidents">Incidents</TabsTrigger>}
          <TabsTrigger value="holds">Hold History</TabsTrigger>
          <TabsTrigger value="history">Assignment History</TabsTrigger>
        </TabsList>

        <TabsContent value="notes">
          <ResidentNotesTab residentId={id} focusNoteId={focusNoteId} />
        </TabsContent>

        <TabsContent value="mar">
          <MARTab residentId={id} />
        </TabsContent>

        <TabsContent value="assessments">
          <div className="mb-4"><FirstWeekCheckCard residentId={id} /></div>
          <AssessmentsTab residentId={id} />
        </TabsContent>

        <TabsContent value="compliance">
          <ComplianceTab residentId={id} onNavigateTab={setActiveTab} />
        </TabsContent>

        {canSeeBilling && (
          <TabsContent value="billing">
            <ResidentBillingTab
              resident={resident}
              focusSubTab={billingFocus}
              onFocusSubTabHandled={() => setBillingFocus(null)}
            />
          </TabsContent>
        )}

        <TabsContent value="income">
          <IncomeTab residentId={id} resident={resident} />
        </TabsContent>

        <TabsContent value="documents">
          <MissingDocumentsList kind="resident" id={id} />
          <ResidentDocumentsTab residentId={id} />
        </TabsContent>

        <TabsContent value="contacts">
          <ResidentContactsSection residentId={id} />
        </TabsContent>

        <TabsContent value="communications">
          <ResidentCommunicationsTab residentId={id} />
        </TabsContent>

        <TabsContent value="alerts">
          <ResidentAlertsTab residentId={id} residentName={`${resident.first_name} ${resident.last_name}`} />
        </TabsContent>

        <TabsContent value="tasks">
          <ResidentTasksTab residentId={id} />
        </TabsContent>

        <TabsContent value="insurance">
          <InsuranceTab residentId={id} resident={resident} />
        </TabsContent>

        <TabsContent value="transportation">
          <TransportationTab residentId={id} resident={resident} />
        </TabsContent>

        {canSeeIncidents && (
          <TabsContent value="incidents">
            <ResidentIncidentsTab residentId={id} />
          </TabsContent>
        )}

        <TabsContent value="holds">
          <HoldHistory residentId={id} resident={resident} billingProfiles={billingProfiles} />
        </TabsContent>

        <TabsContent value="history">
          <div className="space-y-4">
            <StayHistorySection residentId={id} />
            <AssignmentHistory
              assignments={allAssignments}
              bedMap={bedMap}
              roomMap={roomMap}
              facilityMap={facilityMap}
            />
          </div>
        </TabsContent>
      </Tabs>

      {/* Dialogs */}
      <ResidentEditDialog open={editOpen} onOpenChange={setEditOpen} resident={resident} />

      <ReactivateResidentDialog
        open={reactivateOpen}
        onOpenChange={setReactivateOpen}
        resident={resident}
        onReactivated={() => {
          qc.invalidateQueries({ queryKey: ["residents", "by-id", id] });
          qc.invalidateQueries({ queryKey: ["resident-stays", id] });
          navigate(`/residents/${id}`);
        }}
      />

      <HoldEventDialog
        open={holdDialogOpen}
        onOpenChange={setHoldDialogOpen}
        mode={holdDialogMode}
        resident={resident}
        activeHoldEvent={activeHoldEvent}
        billingProfiles={billingProfiles}
      />

      <TransferDialog
        open={canTransferDischarge && transferOpen}
        onOpenChange={setTransferOpen}
        resident={resident}
        activeAssignment={activeAssignment}
        activeBed={activeBed}
        activeRoom={activeRoom}
        activeFacility={activeFacility}
      />

      <Dialog open={vacatingOpen} onOpenChange={setVacatingOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Mark as Vacating</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Creates a backfill plan for{" "}
              <span className="font-medium text-foreground">{activeFacility?.name} — Bed {activeBed?.bed_label}</span>.
            </p>
            <div><Label>Expected Move-Out Date *</Label><Input type="date" value={vacateDate} onChange={e => setVacateDate(e.target.value)} /></div>
            <div><Label>Notes</Label><Input value={vacateNotes} onChange={e => setVacateNotes(e.target.value)} placeholder="Optional notes" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVacatingOpen(false)}>Cancel</Button>
            <Button onClick={() => backfillMutation.mutate()} disabled={!vacateDate || backfillMutation.isPending}>
              {backfillMutation.isPending ? "Saving..." : "Create Plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={noteOpen} onOpenChange={(v) => { setNoteOpen(v); if (!v) setNoteForm({ note_type: "care", note_text: "" }); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Care Note</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Type</Label>
              <Select value={noteForm.note_type} onValueChange={v => setNoteForm({ ...noteForm, note_type: v })}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="care">Care</SelectItem>
                  <SelectItem value="communication">Communication</SelectItem>
                  <SelectItem value="internal">Internal</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Note *</Label>
              <Textarea
                value={noteForm.note_text}
                onChange={e => setNoteForm({ ...noteForm, note_text: e.target.value })}
                placeholder="Enter note..."
                className="min-h-[100px] mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNoteOpen(false)}>Cancel</Button>
            <Button onClick={() => noteMutation.mutate()} disabled={!noteForm.note_text.trim() || noteMutation.isPending}>
              {noteMutation.isPending ? "Saving..." : "Save Note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={canTransferDischarge && dischargeOpen} onOpenChange={(v) => { setDischargeOpen(v); if (!v) setDischargeForm(EMPTY_DISCHARGE_FORM); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Discharge {resident.first_name} {resident.last_name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Closes their stay and active assignment, releases the bed, deactivates recurring billing,
              and generates final invoice(s) through the discharge date — in one step, all or nothing.
              Final invoicing always runs; it cannot be skipped. This action is difficult to undo.
            </p>
            <div>
              <Label>Discharge Date *</Label>
              <Input
                type="date"
                className="mt-1"
                max={todayLA()}
                value={dischargeForm.date}
                onChange={e => setDischargeForm(f => ({ ...f, date: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground mt-1">Required — the day they actually left. Cannot be in the future.</p>
            </div>
            <div>
              <Label>Discharge Type *</Label>
              <Select value={dischargeForm.type} onValueChange={v => setDischargeForm(f => ({ ...f, type: v }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select a discharge type" /></SelectTrigger>
                <SelectContent>
                  {DISCHARGE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
              {dischargeForm.type && (
                <p className="text-xs text-muted-foreground mt-1">
                  Status will be set to <span className="font-medium">{statusForDischargeType(dischargeForm.type)}</span>.
                </p>
              )}
            </div>
            <div>
              <Label>Reason / Notes</Label>
              <Textarea
                className="mt-1 min-h-[72px]"
                placeholder="Optional — reason for discharge, destination, notes..."
                value={dischargeForm.reason}
                onChange={e => setDischargeForm(f => ({ ...f, reason: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDischargeOpen(false)}>Cancel</Button>
            <Button
              className="bg-orange-600 text-white hover:bg-orange-700"
              onClick={() => dischargeMutation.mutate()}
              disabled={dischargeMutation.isPending || !dischargeForm.date || !dischargeForm.type}
            >
              {dischargeMutation.isPending ? "Discharging..." : "Confirm Discharge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Resident?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete this resident record.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteMutation.mutate()} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
// Care-home seats (caregiver, care-home staff / admin, home admin) get the limited care view instead of the full profile.
// Hooks run in the same order on every render; only the component rendered below differs.
export default function ResidentDetail() {
  const { functionalRole, user, additionalRoles = [], tabAccess = [] } = useAuth();
  // Administrator Overseer: her own resident page (own homes only, no billing / income / communications).
  if (isOverseerResidentViewer(functionalRole)) return <OverseerResidentView />;
  if (isLimitedResidentViewer(functionalRole, user?.role, additionalRoles, tabAccess)) return <LimitedResidentView />;
  return <FullResidentDetail />;
}

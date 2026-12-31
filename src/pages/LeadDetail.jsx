import { readyToPlace } from "@/lib/readyToPlace";
import { useMcLtTrack } from "@/hooks/useMcLtTrack";
import React, { useState, useEffect } from "react";
import LeadStickyHeader from "@/components/leads/LeadStickyHeader";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { ArrowLeft, Pencil, UserCheck, Trash2, CalendarCheck2, Calendar, ClipboardList, ClipboardCheck, CheckSquare, Zap, MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useToast } from "@/components/ui/use-toast";
import { format } from "date-fns";
import LeadFormDialog from "@/components/leads/LeadFormDialog";
import ConvertToResidentDialog from "@/components/leads/ConvertToResidentDialog";
import SlaChip from "@/components/pipeline/SlaChip";
import AssessmentSummary from "@/components/assessment/AssessmentSummary";
import PlacementStepsGuide from "@/components/leads/PlacementStepsGuide";
import PlacementApprovalControls from "@/components/assessment/PlacementApprovalControls";
import WorkingUpdateSheet from "@/components/pipeline/WorkingUpdateSheet";
import PreScreen from "@/components/assessment/PreScreen";
import ScheduleDialog from "@/components/assessment/ScheduleDialog";
import PreAssessmentForm from "@/components/assessment/PreAssessmentForm";
import InPersonAssessmentForm from "@/components/assessment/InPersonAssessmentForm";
import PlacementDecisionForm from "@/components/assessment/PlacementDecisionForm";
import WrapPacketChecklist from "@/components/assessment/WrapPacketChecklist";
import LeadDocumentsSection from "@/components/assessment/LeadDocumentsSection";
import LeadAdmissionPacketCard from "@/components/leads/LeadAdmissionPacketCard";
import SupplementalAssessments from "@/components/assessment/SupplementalAssessments";
import CockpitHeader from "@/components/leads/CockpitHeader";
import NextBestActionBanner from "@/components/leads/NextBestActionBanner";
import LeadCareRateWarning from "@/components/leads/LeadCareRateWarning";
import LeadTimeline from "@/components/leads/LeadTimeline";
import MasterCareLongTermCard from "@/components/leads/MasterCareLongTermCard";
import RecupCareCard from "@/components/leads/RecupCareCard";
import { STAGE_MAP } from "@/lib/assessmentPipeline";
import { canSkipToPlaced, canConvertLeadToResident, canViewOutsidePlacements } from "@/lib/permissions";
import { placementApprovalMissing, PLACEMENT_APPROVAL_REQUIRED_MESSAGE } from "@/lib/restrictedPlacement";
import OutsidePlacementLeadAction from "@/components/leads/OutsidePlacementLeadAction";
import { fetchForLead, fetchOutsideLeadIds } from "@/lib/outsidePlacementsApi";
import { useAuth } from "@/lib/AuthContext";
import { sourceLabel, transitionLabel, agentUseLabel, facilityLabel, AGENT_PAYOUT_HELPER, leadMissingSource, leadMissingPayer } from "@/lib/leadCardFields";
import { needsMcLtTrack, isExistingMcLtResident, canUseMcLtTrack } from "@/lib/mcLongTermTrack";
import { isRecupLead, canUseRecupTrack } from "@/lib/recupTrack";
import ResidentCommunicationsTab from "@/components/residents/ResidentCommunicationsTab";
import TentativeHoldSummary from "@/components/leads/TentativeHoldSummary";
import TentativeHoldDialog from "@/components/leads/TentativeHoldDialog";

const CARE_COLORS = {
  low: "bg-emerald-50 text-emerald-700",
  medium: "bg-amber-50 text-amber-700",
  high: "bg-orange-50 text-orange-700",
  dementia: "bg-purple-50 text-purple-700",
  palliative: "bg-red-50 text-red-700",
};

// Stage-contextual action buttons
function StageActions({ lead, onSchedulePreAssess, onPreAssessForm, onScheduleInPerson, onInPersonForm, onScheduleTour, onDecision }) {
  const s = lead.status;
  const actions = [];

  if (s === "new") {
    actions.push(<Button key="sched" size="sm" onClick={onSchedulePreAssess}><Calendar className="w-3.5 h-3.5 mr-1.5" />Schedule Pre-Assessment</Button>);
  }
  if (s === "pre_assess_scheduled") {
    actions.push(<Button key="complete" size="sm" onClick={onPreAssessForm}><ClipboardList className="w-3.5 h-3.5 mr-1.5" />Complete Pre-Assessment</Button>);
    actions.push(<Button key="resched" size="sm" variant="outline" onClick={onSchedulePreAssess}><Calendar className="w-3.5 h-3.5 mr-1.5" />Reschedule</Button>);
  }
  if (s === "pre_assess_complete") {
    actions.push(<Button key="sched_ip" size="sm" onClick={onScheduleInPerson}><Calendar className="w-3.5 h-3.5 mr-1.5" />Schedule In-Person</Button>);
  }
  if (s === "in_person_scheduled") {
    actions.push(<Button key="complete_ip" size="sm" onClick={onInPersonForm}><ClipboardList className="w-3.5 h-3.5 mr-1.5" />Complete In-Person</Button>);
    actions.push(<Button key="resched_ip" size="sm" variant="outline" onClick={onScheduleInPerson}><Calendar className="w-3.5 h-3.5 mr-1.5" />Reschedule</Button>);
  }
  if (s === "in_person_complete") {
    actions.push(<Button key="tour" size="sm" onClick={onScheduleTour}><Calendar className="w-3.5 h-3.5 mr-1.5" />Schedule Facility Tour</Button>);
    actions.push(<Button key="skip_tour" size="sm" variant="outline" onClick={() => { const e = new CustomEvent("skipFacilityTour"); window.dispatchEvent(e); }}>Skip Tour</Button>);
  }
  if (s === "facility_tour") {
    actions.push(<Button key="decision" size="sm" onClick={onDecision}><CheckSquare className="w-3.5 h-3.5 mr-1.5" />Record Decision</Button>);
  }
  if (s === "decision_pending" || s === "decision") {
    actions.push(<Button key="decision2" size="sm" onClick={onDecision}><CheckSquare className="w-3.5 h-3.5 mr-1.5" />Record Placement Decision</Button>);
  }

  if (actions.length === 0) return null;
  return <div className="flex flex-wrap gap-2">{actions}</div>;
}

export default function LeadDetail() {
  React.useEffect(() => {}, []);
  const { id } = useParams();
  const { backPath: returnPath, getBackLabel } = useReturnTo();
  const backPath = returnPath || "/pipeline";
  const backLabel = getBackLabel("Back to Pipeline");
  const [editOpen, setEditOpen] = useState(false);
  const [holdOpen, setHoldOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [skipConfirmOpen, setSkipConfirmOpen] = useState(false);
  const [workingUpdateOpen, setWorkingUpdateOpen] = useState(false);
  const [preScreenOpen, setPreScreenOpen] = useState(false);
  const [scheduleType, setScheduleType] = useState(null); // "pre_assessment_call" | "in_person" | "facility_tour"
  const [preAssessOpen, setPreAssessOpen] = useState(false);
  const [inPersonOpen, setInPersonOpen] = useState(false);
  const [decisionOpen, setDecisionOpen] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();

  // Load current user to gate admin/builder-only features
  const { data: currentUser } = useQuery({
    queryKey: ["current-user"],
    queryFn: () => base44.auth.me(),
  });

  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments-me", currentUser?.email],
    queryFn: () => base44.entities.FunctionalAssignment.filter({ user_email: currentUser.email }),
    enabled: !!currentUser?.email,
  });
  const functionalRole = functionalAssignments[0]?.assigned_role || null;

  const isAdminOrBuilder = canSkipToPlaced(functionalRole, currentUser?.role);

  // Convert-to-Resident feeds straight into the activation wizard, so gate the
  // button on the SAME access as the /activation/:residentId route (via useAuth's
  // effective, impersonation-aware role inputs — mirrors the Layout route guard).
  // A user who can't reach the wizard must never start a conversion.
  const { functionalRole: authFunctionalRole, additionalRoles: authAdditionalRoles = [], user: authUser, tabAccess: authTabAccess = [] } = useAuth();
  const canConvert = canConvertLeadToResident(authFunctionalRole, authUser?.role, authAdditionalRoles, authTabAccess);
  // Outside Placements: a lead placed at a facility that is not ours. Only seats that can open that page ask.
  const canOutside = canViewOutsidePlacements(authFunctionalRole, authAdditionalRoles);
  const { data: outsideLink } = useQuery({
    queryKey: ["outside-placements", "lead", id],
    queryFn: () => fetchForLead(id),
    enabled: !!id && canOutside,
  });
  const { data: outsideLeadIds } = useQuery({
    queryKey: ["outside-placements", "lead-ids"],
    queryFn: fetchOutsideLeadIds,
    enabled: !!id,
  });
  const placedOutside = !!outsideLink?.placement || !!outsideLeadIds?.has(id);

  const skipToPlacedMutation = useMutation({
    mutationFn: async () => {
      const fresh = (await base44.entities.Lead.filter({ id }))?.[0];
      if (placementApprovalMissing(fresh)) throw new Error(PLACEMENT_APPROVAL_REQUIRED_MESSAGE);
      await base44.entities.Lead.update(id, {
        status: "placed",
        stage_entered_at: new Date().toISOString(),
      });
      // Log to ActivityLog for audit trail
      await base44.entities.ActivityLog.create({
        entity_type: "Lead",
        entity_id: id,
        action_type: "status_change",
        description: `Pipeline steps bypassed by admin/builder — lead marked as Placed directly`,
        performed_by: currentUser?.email || "admin",
        performed_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lead", id] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      setSkipConfirmOpen(false);
      setConvertOpen(true);
      toast({ title: "Lead marked as Placed", description: "Pipeline steps bypassed. Complete bed assignment to finish." });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const { data: lead, isLoading } = useQuery({
    queryKey: ["lead", id],
    queryFn: () => base44.entities.Lead.filter({ id }).then(r => r[0]),
    enabled: !!id,
  });

  const { data: allPlans = [] } = useQuery({
    queryKey: ["backfill-plans"],
    queryFn: () => base44.entities.BackfillPlan.list(),
    enabled: !!id,
  });

  const { data: schedules = [] } = useQuery({
    queryKey: ["assessment-schedules", id],
    queryFn: () => base44.entities.AssessmentSchedule.filter({ resident_id: id }),
    enabled: !!id,
  });

  const { data: preAssessments = [] } = useQuery({
    queryKey: ["pre-assessment", id],
    queryFn: () => base44.entities.PreAssessment.filter({ resident_id: id }),
    enabled: !!id,
  });

  const { data: inPersonAssessments = [] } = useQuery({
    queryKey: ["inperson-assessment", id],
    queryFn: () => base44.entities.InPersonAssessment.filter({ resident_id: id }),
    enabled: !!id,
  });

  const { data: placementDecisions = [] } = useQuery({
    queryKey: ["placement-decision", id],
    queryFn: () => base44.entities.PlacementDecision.filter({ resident_id: id }),
    enabled: !!id,
  });

  const { data: beds = [] } = useQuery({ queryKey: ["all-beds"], queryFn: () => base44.entities.Bed.list() });
  const { data: rooms = [] } = useQuery({ queryKey: ["all-rooms"], queryFn: () => base44.entities.Room.list() });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list() });
  const { data: payerAliases = [] } = useQuery({ queryKey: ["payer-aliases"], queryFn: () => base44.entities.PayerAlias.list() });

  const linkedPlan = allPlans.find(p => p.incoming_lead_id === id);
  const linkedBed = linkedPlan ? beds.find(b => b.id === linkedPlan.bed_id) : null;
  const linkedRoom = linkedBed ? rooms.find(r => r.id === linkedBed.room_id) : null;
  const linkedFacility = linkedRoom ? facilities.find(f => f.id === linkedRoom.facility_id) : null;

  // MasterCare Long-Term track (PR 2). BOTH gates, decided here and passed
  // down, so the card, the cockpit chip and the Next Best Action banner can
  // never disagree about whether this lead is on the track:
  //   • the lead's PRIMARY payer canonical is mastercare_long_term
  //     (isMCLongTermLead — Recuperative and every other payer are false), and
  //   • the signed-in user's PRIMARY functional role is one of the five
  //     (canUseMcLtTrack).
  // False for every other lead and every other role, and then nothing new is
  // rendered and no mc_lt_* request is made. The database enforces the same two
  // rules itself on every RPC; this only decides what is shown.
  // A lead marked "already a MasterCare Long-Term resident" skips the track (needsMcLtTrack).
  const mcLtEnabled =
    needsMcLtTrack(lead, payerAliases) && canUseMcLtTrack(authFunctionalRole);
  const mcLtReady = useMcLtTrack(lead?.id, mcLtEnabled);
  // Anthem Recuperative Care (contracted directly with Anthem, not MasterCare): same pattern, its own card.
  const recupEnabled = isRecupLead(lead, payerAliases) && canUseRecupTrack(authFunctionalRole);

  const preAssessment = preAssessments[0];
  const inPersonAssessment = inPersonAssessments[0];
  const placementDecision = placementDecisions[0];

  // Auto-advance lead when a schedule is saved (called from ScheduleDialog success)
  const advanceMutation = useMutation({
    mutationFn: ({ nextStatus }) =>
      base44.entities.Lead.update(id, { status: nextStatus, stage_entered_at: new Date().toISOString() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lead", id] });
      qc.invalidateQueries({ queryKey: ["leads"] });
    },
  });

  // After schedule is saved, auto-advance lead status
  const handleScheduleSaved = (type) => {
    const advanceMap = {
      pre_assessment_call: "pre_assess_scheduled",
      in_person: "in_person_scheduled",
      facility_tour: "facility_tour",
    };
    const next = advanceMap[type];
    if (next && lead?.status !== next) {
      advanceMutation.mutate({ nextStatus: next });
    }
  };

  // After pre-assessment saved, advance
  const handlePreAssessSaved = () => {
    if (lead?.status === "pre_assess_scheduled") {
      advanceMutation.mutate({ nextStatus: "pre_assess_complete" });
    }
  };

  // In-person/full assessment advancement is now owned by InPersonAssessmentForm
  // itself (full_assessment -> decision, with its own LeadEvent). Just refresh.
  const handleInPersonSaved = () => {
    qc.invalidateQueries({ queryKey: ["lead", id] });
    qc.invalidateQueries({ queryKey: ["leads"] });
  };

  // Handle skip facility tour
  React.useEffect(() => {
    const handleSkip = () => {
      if (lead?.status === "in_person_complete") {
        advanceMutation.mutate({ nextStatus: "decision_pending" });
      }
    };
    window.addEventListener("skipFacilityTour", handleSkip);
    return () => window.removeEventListener("skipFacilityTour", handleSkip);
  }, [lead?.status]);

  const deleteMutation = useMutation({
    mutationFn: () => base44.entities.Lead.delete(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["leads"] }); navigate("/pipeline"); },
  });

  // Arriving from the board after a move to Placed: open the conversion, which leads into the activation wizard.
  useEffect(() => {
    if (!lead || lead.status !== "placed" || lead.converted_resident_id || !canConvert || placedOutside) return;
    if (new URLSearchParams(window.location.search).get("convert") === "1") setConvertOpen(true);
  }, [lead?.id, lead?.status, lead?.converted_resident_id, canConvert, placedOutside]);

  if (isLoading) {
    return <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>;
  }
  if (!lead) {
    return <div className="text-center py-16 text-muted-foreground">Lead not found.</div>;
  }

  const stage = STAGE_MAP[lead.status];
  const isPlaced = lead.status === "placed";
  const isClosed = lead.status === "closed_lost";
  const isTerminal = isPlaced || isClosed;

  return (
    <div>
      <LeadStickyHeader lead={lead} stage={stage} />
      <button onClick={() => navigate(backPath)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4 max-md:hidden">
        <ArrowLeft className="w-4 h-4" /> {backLabel}
      </button>

      {/* Cockpit: stage stepper + quick actions (additive — sits above the existing header) */}
      <CockpitHeader
        lead={lead}
        rpPhone={preAssessment?.rp_phone_primary}
        rpEmail={preAssessment?.rp_email}
        mcLtEnabled={mcLtEnabled}
      />

      {readyToPlace(lead, { isMcLt: needsMcLtTrack(lead, payerAliases), mcLtTrack: mcLtReady.track }) && (
        <div className="mb-4 rounded-lg border-2 border-green-500 bg-green-50 px-4 py-3 text-sm font-semibold text-green-800">
          Approved - ready to move to Placed.
        </div>
      )}

      {/* Next Best Action banner (reuses src/lib/nextBestAction.js) */}
      <NextBestActionBanner lead={lead} mcLtEnabled={mcLtEnabled} />
      <LeadCareRateWarning lead={lead} preAssessment={preAssessment} inPersonAssessment={inPersonAssessment} />

      {/* MasterCare Long-Term track — renders nothing unless BOTH gates pass.
          It never writes lead.status. */}
      {isExistingMcLtResident(lead, payerAliases) && (
        <div data-testid="mc-lt-existing-resident" className="mb-4 rounded-lg border border-teal-200 bg-teal-50/60 px-4 py-3 text-sm text-teal-900">
          <p className="font-semibold">Already a MasterCare Long-Term resident</p>
          <p className="mt-0.5">No MasterCare referral or Wrap packet. Upload the rate letter, the 602 and the scorecard under Documents.</p>
        </div>
      )}
      <MasterCareLongTermCard leadId={id} enabled={mcLtEnabled} preAssessmentDone={!!lead.pre_assessment_completed_at} />
      <RecupCareCard leadId={id} enabled={recupEnabled} />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-5">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-semibold text-foreground">{lead.first_name} {lead.last_name}</h1>
            {stage && <Badge className={`text-xs ${stage.color} border-0`}>{stage.label}</Badge>}
            <SlaChip lead={lead} />
          </div>
          {lead.assigned_agent && (
            <p className="text-sm text-muted-foreground mt-1">Senior Advisor: {lead.assigned_agent}</p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {lead.pre_assessment_completed_at ? (
            <Button variant="outline" size="sm" onClick={() => setPreScreenOpen(true)}>
              <ClipboardCheck className="w-3.5 h-3.5 mr-1.5" />Edit Pre-Assessment
            </Button>
          ) : (
            <Button size="sm" onClick={() => setPreScreenOpen(true)}>
              <ClipboardCheck className="w-3.5 h-3.5 mr-1.5" />Begin Pre-Assessment
            </Button>
          )}
          {lead.status === "full_assessment" && (
            <Button size="sm" onClick={() => setInPersonOpen(true)}>
              <ClipboardList className="w-3.5 h-3.5 mr-1.5" />
              {inPersonAssessment ? "Edit Full Assessment" : "Begin Full Assessment"}
            </Button>
          )}
          {!isTerminal && (
            <Button size="sm" onClick={() => setWorkingUpdateOpen(true)}>
              <MessageSquarePlus className="w-3.5 h-3.5 mr-1.5" />Working Update
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
            <Pencil className="w-3.5 h-3.5 mr-1.5" />Edit
          </Button>
          {canOutside && <OutsidePlacementLeadAction lead={lead} link={outsideLink} />}
          {isPlaced && canConvert && !placedOutside && (
            <Button size="sm" onClick={() => setConvertOpen(true)}>
              <UserCheck className="w-3.5 h-3.5 mr-1.5" />Convert to Resident
            </Button>
          )}
          {isAdminOrBuilder && !isTerminal && (
            <Button
              size="sm"
              variant="outline"
              className="border-amber-400 text-amber-700 hover:bg-amber-50"
              onClick={() => setSkipConfirmOpen(true)}
            >
              <Zap className="w-3.5 h-3.5 mr-1.5" />Skip to Placed
            </Button>
          )}
          <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => setDeleteOpen(true)}>
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* Stage action buttons */}
      {!isTerminal && (
        <div className="mb-5">
          <StageActions
            lead={lead}
            onSchedulePreAssess={() => setScheduleType("pre_assessment_call")}
            onPreAssessForm={() => setPreAssessOpen(true)}
            onScheduleInPerson={() => setScheduleType("in_person")}
            onInPersonForm={() => setInPersonOpen(true)}
            onScheduleTour={() => setScheduleType("facility_tour")}
            onDecision={() => setDecisionOpen(true)}
          />
        </div>
      )}

      {!isTerminal && lead.status !== "lead" && <PlacementStepsGuide lead={lead} />}

      {/* Placement review — shown once pre-assessment screening is done */}
      {lead.screening_result && (
        <Card className="mb-4">
          <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Placement review</CardTitle></CardHeader>
          <CardContent>
            <AssessmentSummary lead={lead} bare />
            <div className="mt-3">
              <PlacementApprovalControls lead={lead} />
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Personal info */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Personal Information</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <Row label="Full Name" value={`${lead.first_name} ${lead.last_name}`} />
            <Row label="Date of Birth" value={lead.date_of_birth ? format(new Date(lead.date_of_birth + "T12:00:00"), "MMM d, yyyy") : null} />
            <Row label="Gender" value={lead.gender} capitalize />
            {/* Saved by the pre-assessment, shown here so nobody has to open the form to read it. */}
            {lead.medi_cal_cin && <Row label="Medi-Cal CIN (XDJ #)" value={lead.medi_cal_cin} />}
            {lead.insurance_id && <Row label="Insurance ID" value={lead.insurance_id} />}
            {lead.care_level && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Care Level</span>
                <Badge variant="outline" className={`text-xs capitalize ${CARE_COLORS[lead.care_level] || ""}`}>{lead.care_level}</Badge>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Lead details */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Lead Details</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <Row label="Stage">
              {stage && <Badge className={`text-xs ${stage.color} border-0`}>{stage.label}</Badge>}
            </Row>
            {/* Older leads may have no source yet: never guessed, set it here. */}
            <Row label="Source" value={sourceLabel(lead)}>
              {leadMissingSource(lead) && (
                <Button variant="outline" size="sm" className="h-7 text-amber-700 border-amber-300" onClick={() => setEditOpen(true)}>
                  Set source
                </Button>
              )}
            </Row>
            <Row label="Senior Advisor" value={lead.assigned_agent} />
            <Row label="Created" value={lead.created_date ? format(new Date(lead.created_date), "MMM d, yyyy") : null} />
            {lead.stage_entered_at && (
              <Row label="Stage Since" value={format(new Date(lead.stage_entered_at), "MMM d, yyyy h:mm a")} />
            )}
          </CardContent>
        </Card>

        {/* Lead-card groundwork fields (read-only). Agent use is recorded for a
            later payout build; nothing is paid or calculated from it here. */}
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Placement &amp; Payer</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <Row label="Target Home" value={facilityLabel(facilities.find(f => f.id === lead.target_facility_id)) || null} />
            <TentativeHoldSummary lead={lead} facilities={facilities} rooms={rooms} beds={beds} onEdit={() => setHoldOpen(true)} />
            <Row label="Transition" value={transitionLabel(lead) || "No"} />
            <Row label="Primary Payer" value={lead.payer_not_known ? "Not known yet" : payerAliases.find(a => a.id === lead.payer_alias_id)?.alias}>
              {leadMissingPayer(lead) && (
                <Button variant="outline" size="sm" className="h-7 text-amber-700 border-amber-300" onClick={() => setEditOpen(true)}>
                  Set payer
                </Button>
              )}
            </Row>
            <Row label="Secondary Payer" value={payerAliases.find(a => a.id === lead.secondary_payer_alias_id)?.alias} />
            {lead.payer_notes && (
              <div>
                <span className="text-sm text-muted-foreground">Payer Notes</span>
                <p className="text-sm text-foreground whitespace-pre-wrap mt-1">{lead.payer_notes}</p>
              </div>
            )}
            <Row label="Using an Agent" value={agentUseLabel(lead)} />
            {lead.using_agent && <p className="text-xs text-muted-foreground">{AGENT_PAYOUT_HELPER}</p>}
          </CardContent>
        </Card>

        {/* Assessment Schedule history */}
        {schedules.length > 0 && (
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Scheduled Assessments</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {schedules.map(s => (
                <div key={s.id} className="flex items-center justify-between text-sm">
                  <span className="capitalize text-foreground">{s.assessment_type?.replace(/_/g," ")}</span>
                  <div className="flex items-center gap-2">
                    {s.scheduled_date && <span className="text-muted-foreground">{format(new Date(s.scheduled_date), "MMM d, yyyy")}</span>}
                    <Badge variant="outline" className="text-xs capitalize">{s.status}</Badge>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Pre-Assessment summary */}
        {preAssessment && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium text-muted-foreground">Pre-Assessment</CardTitle>
                <div className="flex items-center gap-2">
                  <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs">Complete</Badge>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setPreAssessOpen(true)}>Edit</Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              {preAssessment.primary_diagnosis && <Row label="Primary Dx" value={preAssessment.primary_diagnosis} />}
              {preAssessment.payer_type && <Row label="Payer" value={preAssessment.payer_type} />}
              {preAssessment.rp_name && <Row label="Responsible Party" value={preAssessment.rp_name} />}
            </CardContent>
          </Card>
        )}

        {/* In-Person summary */}
        {inPersonAssessment && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium text-muted-foreground">In-Person Assessment</CardTitle>
                <div className="flex items-center gap-2">
                  <Badge className="bg-emerald-100 text-emerald-700 border-0 text-xs">Complete</Badge>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setInPersonOpen(true)}>Edit</Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              {inPersonAssessment.ambulatory_status && <Row label="Ambulatory" value={inPersonAssessment.ambulatory_status} />}
              {inPersonAssessment.cognitive_status && <Row label="Cognitive" value={inPersonAssessment.cognitive_status} />}
              {inPersonAssessment.recommendation && (
                <Row label="Recommendation">
                  <Badge className={`text-xs ${inPersonAssessment.recommendation === "Yes" ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"} border-0`}>
                    {inPersonAssessment.recommendation}
                  </Badge>
                </Row>
              )}
            </CardContent>
          </Card>
        )}

        {/* Placement Decision */}
        {placementDecision && (
          <Card className={placementDecision.decision === "accepted" ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium">Placement Decision</CardTitle>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setDecisionOpen(true)}>Edit</Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              <Row label="Decision">
                <Badge className={`text-xs capitalize ${placementDecision.decision === "accepted" ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"} border-0`}>
                  {placementDecision.decision?.replace("_"," ")}
                </Badge>
              </Row>
              {placementDecision.not_accepted_reason && <Row label="Reason" value={placementDecision.not_accepted_reason} />}
              {placementDecision.decision_by && <Row label="By" value={placementDecision.decision_by} />}
            </CardContent>
          </Card>
        )}

        {/* Notes */}
        {lead.notes && (
          <Card className="md:col-span-2">
            <CardHeader className="pb-3"><CardTitle className="text-sm font-medium text-muted-foreground">Notes</CardTitle></CardHeader>
            <CardContent>
              <p className="text-sm text-foreground whitespace-pre-wrap">{lead.notes}</p>
            </CardContent>
          </Card>
        )}

        {/* Backfill plan banner */}
        {linkedPlan && linkedBed && (
          <Card className="md:col-span-2 border-blue-200 bg-blue-50">
            <CardContent className="p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <CalendarCheck2 className="w-5 h-5 text-blue-600" />
                <p className="text-sm text-blue-700 font-medium">
                  Planned for Bed {linkedBed.bed_label}{linkedRoom ? ` in Room ${linkedRoom.room_number}` : ""}
                  {linkedFacility ? ` at ${linkedFacility.name}` : ""}
                  {linkedPlan.expected_vacancy_date ? ` · Expected ${format(new Date(linkedPlan.expected_vacancy_date), "MMM d, yyyy")}` : ""}
                </p>
              </div>
              <Link to={`/backfill/${linkedPlan.id}`} className="text-xs text-blue-700 hover:underline shrink-0">View plan →</Link>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Emails linked to this lead (inbox details panel > Linked Lead). Each row opens that exact email. */}
      <Card className="mt-4">
        <CardContent className="p-4">
          <p className="text-sm font-semibold mb-2">Emails</p>
          <ResidentCommunicationsTab leadId={id} />
        </CardContent>
      </Card>

      {/* Supplemental assessments + Wrap Packet (show once in-person is done) */}
      {["in_person_complete","full_assessment","facility_tour","decision_pending","decision","placed"].includes(lead.status) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
          <SupplementalAssessments leadId={id} />
          {/* A MasterCare Long-Term lead uploads and sends its Wrap packet from the MasterCare Long-Term card instead. */}
          {!mcLtEnabled && <WrapPacketChecklist leadId={id} />}
          <LeadDocumentsSection leadId={id} />
          {/* LIC 604 + admission forms from the lead card (lead mode of generate-admission-document). */}
          {!lead.converted_resident_id && lead.status !== "closed_lost" && <LeadAdmissionPacketCard leadId={id} lead={lead} />}
        </div>
      )}

      {/* Activity timeline (pure add — LeadDetail did not query LeadEvent before) */}
      <LeadTimeline leadId={id} />

      {/* Dialogs */}
      <PreScreen open={preScreenOpen} onOpenChange={setPreScreenOpen} lead={lead} />
      <WorkingUpdateSheet open={workingUpdateOpen} onOpenChange={setWorkingUpdateOpen} lead={lead} />
      <LeadFormDialog open={editOpen} onOpenChange={setEditOpen} lead={lead} />
      <TentativeHoldDialog open={holdOpen} onOpenChange={setHoldOpen} lead={lead} />
      <ConvertToResidentDialog open={convertOpen} onOpenChange={setConvertOpen} lead={lead} />

      {scheduleType && (
        <ScheduleDialog
          open={!!scheduleType}
          onOpenChange={(v) => { if (!v) setScheduleType(null); }}
          leadId={id}
          assessmentType={scheduleType}
          onSaved={() => handleScheduleSaved(scheduleType)}
        />
      )}

      <PreAssessmentForm
        open={preAssessOpen}
        onOpenChange={setPreAssessOpen}
        leadId={id}
        existing={preAssessment}
        onSaved={handlePreAssessSaved}
      />

      <InPersonAssessmentForm
        open={inPersonOpen}
        onOpenChange={setInPersonOpen}
        leadId={id}
        lead={lead}
        existing={inPersonAssessment}
        onSaved={handleInPersonSaved}
        onLaunchSupplemental={(type) => {
          // Supplemental assessments are separate deeper tools rendered below on
          // this page — close the assessment and point the agent to them.
          setInPersonOpen(false);
          toast({
            title: type === "dementia" ? "Open the Dementia assessment" : "Open the Mental Health assessment",
            description: "Use the Supplemental Assessments section on this page.",
          });
        }}
      />

      <PlacementDecisionForm
        open={decisionOpen}
        onOpenChange={setDecisionOpen}
        leadId={id}
        lead={lead}
        existing={placementDecision}
      />

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Lead?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete this lead record.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteMutation.mutate()} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={skipConfirmOpen} onOpenChange={setSkipConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              Skip to Placed?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Skip all pipeline steps and mark as Placed? This is for testing only.
              <br /><br />
              All assessment and pipeline stages will be bypassed. The lead will immediately move to Placed status and you will be prompted to assign a bed and launch the activation wizard.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => skipToPlacedMutation.mutate()}
              disabled={skipToPlacedMutation.isPending}
              className="bg-amber-600 hover:bg-amber-700 text-white"
            >
              {skipToPlacedMutation.isPending ? "Skipping..." : "Yes, Skip to Placed"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Row({ label, value, capitalize, children }) {
  if (!children && !value) return null;
  return (
    <div className="flex items-center justify-between max-md:items-start max-md:gap-3">
      <span className="text-sm text-muted-foreground max-md:shrink-0">{label}</span>
      {children || <span className={`text-sm font-medium text-foreground max-md:text-right max-md:min-w-0 max-md:break-words ${capitalize ? "capitalize" : ""}`}>{value}</span>}
    </div>
  );
}
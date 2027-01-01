import React, { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import OverviewTab from "@/components/carehome/OverviewTab";
import ResidentsTab from "@/components/carehome/ResidentsTab";
import StaffTab from "@/components/carehome/StaffTab";
import ScheduleTab from "@/components/carehome/ScheduleTab";
import OverseerScheduleLink from "@/components/overseer/OverseerScheduleLink";
import DailyOpsTab from "@/components/carehome/DailyOpsTab";
import IncidentsTab from "@/components/carehome/IncidentsTab";
import PhotosTab from "@/components/carehome/PhotosTab";
import TimeCardsTab from "@/components/carehome/TimeCardsTab";
import ChecklistTab from "@/components/carehome/ChecklistTab";
import AppointmentsTab from "@/components/carehome/AppointmentsTab";
import ComplianceDocsTab from "@/components/carehome/ComplianceDocsTab";
import HomeSetupTab from "@/components/carehome/HomeSetupTab";
import SuppliesTab from "@/components/carehome/SuppliesTab";
import { residentsInHome } from "@/lib/careHomeAppointments";
import FacilityLicensingTab from "@/components/carehome/FacilityLicensingTab";
import TrainingTab from "@/components/carehome/TrainingTab";
import MealsTab from "@/components/carehome/MealsTab";
import StaffAssociationTab from "@/components/carehome/StaffAssociationTab";
import BlankFormsTab from "@/components/carehome/BlankFormsTab";
import FacilityInformationTab from "@/components/carehome/FacilityInformationTab";
import ToDoTab from "@/components/carehome/ToDoTab";
import MaintenanceTab from "@/components/carehome/MaintenanceTab";
import PastIncidentReportsCard from "@/components/carehome/PastIncidentReportsCard";
import ReportsTab from "@/components/carehome/ReportsTab";
import CareHomeDocumentsTab from "@/components/carehome/CareHomeDocumentsTab";
import OperationsTab from "@/components/carehome/operations/OperationsTab";
import FacilityLicensingChips from "@/components/carehome/operations/FacilityLicensingChips";
import { operationsTabForEntityType } from "@/lib/facilityDocumentsData";
import { useAuth } from "@/lib/AuthContext";
import { canViewFacilityLicensing, canViewIncidentReports, canViewFacilityOpsRecords } from "@/lib/permissions";
import TaxesTab from "@/components/carehome/TaxesTab";
import ResidentCommunicationsTab from "@/components/residents/ResidentCommunicationsTab";
import CompanyFilingsTab from "@/components/carehome/CompanyFilingsTab";
import W9Tab from "@/components/carehome/W9Tab";
import AnthemTab from "@/components/carehome/AnthemTab";
import FacilityVisitsTab from "@/components/carehome/FacilityVisitsTab";
import { isOfficeFacility, officeTabIds } from "@/lib/officeFacility";
import { canUseFacilityVisits } from "@/lib/facilityVisits";
import SignedImage from "@/components/ui/SignedImage";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useOverseerRules } from "@/hooks/useOverseerRules";
import MarCheckMount from "@/components/overseer/MarCheckMount";
import ScorecardMount from "@/components/overseer/ScorecardMount";
import LeadershipScorecardMount from "@/components/overseer/LeadershipScorecardMount";
import MyReportsMount from "@/components/overseer/MyReportsMount";
import {
  decideCareHomeAccess, visibleCareHomeTabIds, canSeeRepairQueue, canActOnRepairs, canSeeMaintenanceSettings,
  portalOpensText, isOverseerRole, OVERSEER_OVERVIEW_LOCKED_FIELDS, careHomeBackLink, NOT_ASSIGNED_TEXT, OVERSEER_READ_ONLY_TAB_IDS,
  canEditMaintenanceGroup, isMaintenanceGroupOnly, OVERSEER_MAR_CHECK_TAB, OVERSEER_SCORECARD_TAB,
  LEGACY_WALKTHROUGH_TAB, OVERSEER_WALKTHROUGH_TAB,
  LEADERSHIP_SCORECARD_TAB, needsOverseerRules, canSeeMyReports,
} from "@/lib/overseerAccess";
import OverseerHomeTabs from "@/components/overseer/OverseerHomeTabs";
import RepairQueue from "@/components/overseer/RepairQueue";
import { parseRepairReviewParams } from "@/lib/repairReviewLink";
import MaintenanceGroupSettings from "@/components/overseer/MaintenanceGroupSettings";
import PhoneSectionPicker from "@/components/mobile/PhoneSectionPicker";
import { useIsMobile } from "@/hooks/use-mobile";

const TABS = [
  { id: "overview",    label: "Overview" },
  // My Homes overseer portal: shown only where canSeeOverseerTabs(access) (see visibleCareHomeTabIds).
  { id: "overseer-today",       label: "Today" },
  { id: "overseer-walkthrough", label: "Walkthrough" },
  // Shown only for the overseer, only while page_open.mar_check is 'true' (see visibleCareHomeTabIds).
  { id: "overseer-mar-check",   label: "MAR Check" },
  // Shown only for the overseer, only while page_open.scorecard is 'true' (see visibleCareHomeTabIds).
  { id: "overseer-scorecard",   label: "Scorecard" },
  { id: LEADERSHIP_SCORECARD_TAB, label: "Scorecards" },
  { id: "residents",   label: "Residents" },
  { id: "compliance-docs", label: "Compliance Docs" },
  { id: "staff",       label: "Staff" },
  { id: "schedule",    label: "Schedule" },
  { id: "daily-ops",   label: "Daily Operations" },
  { id: "incidents",   label: "Incidents" },
  { id: "photos",      label: "Photos & Activities" },
  { id: "timecards",   label: "Time Cards" },
  { id: "operations",          label: "Operations" },
  { id: "facility-info",       label: "Facility Information" },
  { id: "todo",                label: "To-Do" },
  { id: "maintenance",         label: "Maintenance" },
  { id: "appointments",        label: "Appointments" },
  // The old "Weekly Walkthrough" tab (id "walkthrough", components/carehome/WeeklyWalkthroughTab.jsx) is hidden for every role.
  // It read the retired compliance_task table; the guided visit (Walkthrough tab) replaced it. Since 2026-12-15 the
  // caregiver portal no longer offers it either (?section=walkthrough falls back to Overview). Nothing was deleted.
  { id: "licensing",           label: "Facility Licensing" },
  { id: "visits",              label: "Licensing & Ombudsman Visits" },
  { id: "training",            label: "Training" },
  { id: "meals",               label: "Meals & Diet Menus" },
  { id: "staff-association",   label: "Staff Association" },
  { id: "blank-forms",         label: "Blank Forms" },
  { id: "checklist",   label: "Checklist" },
  { id: "reports",     label: "Reports" },
  { id: "home-setup",  label: "Home Setup" },
  { id: "supplies",    label: "Supplies" },
  { id: "documents",   label: "Documents" },
  { id: "emails",      label: "Emails" },
  { id: "taxes",       label: "Taxes" },
  { id: "company-filings", label: "Company Filings" },
  { id: "w9", label: "W-9" },
  { id: "anthem", label: "Anthem" },
  { id: "settings",    label: "Settings" },
];

export default function CareHomeDetail() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The licensing chips read the care-home licensing tables, which only these
  // roles can read (public.is_facility_licensing_access()).
  const { functionalRole, user: authUser } = useAuth();
  // Overseer portal access (the RPC answers for every login; it only changes the page for the overseer, leadership
  // and maintenance members).
  const { loading: overseerLoading, access: overseerAccess } = useOverseerAccess();
  // The page switches (overseer_rules_public). Asked only for the overseer; every other role makes no request.
  // A failed or missing answer is null, and null keeps the MAR Check and Scorecard tabs closed.
  const { rules: overseerRules } = useOverseerRules({ enabled: needsOverseerRules({ role: functionalRole, access: overseerAccess }) });
  const showLicensingChips = canViewFacilityLicensing(functionalRole);
  const backLink = careHomeBackLink(functionalRole);
  const params = new URLSearchParams(window.location.search);
  const careHomeId = params.get("id");
  const facilityId = params.get("facility_id");
  const practiceRequested = params.get("practice") === "1";
  // A "repair waiting for approval" alert opens /care-home?facility_id=..&tab=today&repair=<task>: start on the Today tab, focused on that repair.
  const reviewLink = parseRepairReviewParams(window.location.search);
  const [activeTab, setActiveTab] = useState(reviewLink.tabId || (params.get("tab") === "emails" ? "emails" : "overview"));
  const isPhone = useIsMobile();
  const [operationsTab, setOperationsTab] = useState("utilities");
  // The record a cross-tab link asked Operations to open, e.g. clicking
  // "Insurance" on a Documents-tab row. Cleared once the target tab has used it.
  const [operationsFocusId, setOperationsFocusId] = useState(null);
  const [creating, setCreating] = useState(false);

  // Header chips deep-link into Operations → Licensing.
  const openLicensing = () => { setActiveTab("operations"); setOperationsTab("licensing"); };

  /**
   * Documents tab → the Operations sub-tab that owns a document, with that
   * record expanded. entity_type='general' has no owning record, so those rows
   * do not render a link and never reach this.
   */
  const openOperationsRecord = (entityType, entityId) => {
    const tab = operationsTabForEntityType(entityType);
    if (!tab) return;
    setActiveTab("operations");
    setOperationsTab(tab);
    setOperationsFocusId(entityId || null);
  };

  // Load by direct care home ID
  const { data: careHome, isLoading: loadingCareHome } = useQuery({
    queryKey: ["carehome", careHomeId],
    queryFn: () => base44.entities.CareHome.filter({ id: careHomeId }).then(r => r[0]),
    enabled: !!careHomeId,
  });

  // Load facility data (used for display and auto-create)
  const { data: facility, isLoading: loadingFacility } = useQuery({
    queryKey: ["facility", facilityId],
    queryFn: () => base44.entities.Facility.filter({ id: facilityId }).then(r => r[0]),
    enabled: !!facilityId,
  });

  // Load CareHome linked to facility
  const { data: linkedCareHome, isLoading: loadingLinked } = useQuery({
    queryKey: ["carehome-by-facility", facilityId],
    queryFn: () => base44.entities.CareHome.filter({ facility_id: facilityId }).then(r => r[0]),
    enabled: !!facilityId && !careHomeId,
  });

  // An Administrator Overseer never reaches a home that is not hers, so the page must not create a care-home
  // record for it either.
  const earlyOverseerDecision = decideCareHomeAccess({
    role: functionalRole, access: overseerAccess, accessLoading: overseerLoading,
    requestedFacilityId: facilityId, practice: practiceRequested,
  });
  const overseerBlockedEarly = earlyOverseerDecision.restricted && !earlyOverseerDecision.allowed && !!facilityId;

  // Auto-create CareHome record if facility exists but no CareHome linked yet
  useEffect(() => {
    if (
      !overseerBlockedEarly &&
      facilityId &&
      !careHomeId &&
      !loadingFacility &&
      !loadingLinked &&
      facility &&
      !linkedCareHome &&
      !creating
    ) {
      setCreating(true);
      base44.entities.CareHome.create({
        name: facility.name,
        address: facility.address || "",
        facility_id: facilityId,
        capacity: 0,
        current_occupancy: 0,
        compliance_score: 0,
      }).then(() => {
        qc.invalidateQueries({ queryKey: ["carehome-by-facility", facilityId] });
        setCreating(false);
      }).catch((err) => {
        // Never leave the screen stuck spinning on creating=true if the create
        // fails (e.g. care_home table unmigrated). Surface non-blocking + recover.
        console.error("CareHome auto-create failed:", err);
        setCreating(false);
      });
    }
  }, [overseerBlockedEarly, facilityId, careHomeId, loadingFacility, loadingLinked, facility, linkedCareHome, creating, qc]);

  const resolved = careHome || linkedCareHome;

  // ── My Homes overseer portal: the Administrator Overseer is guarded here; every other role skips this block ──
  // The home that is CHECKED must be the home that is SHOWN: the check uses the facility_id of the care-home record this page resolved
  // (from ?id= or from ?facility_id=), and when ?facility_id= was also given it must be the same home (a reviewer found that
  // ?facility_id=<hers>&id=<another home's care_home id> used to pass the check and render the other home).
  const overseerDecision = decideCareHomeAccess({
    role: functionalRole, access: overseerAccess, accessLoading: overseerLoading,
    requestedFacilityId: facilityId || null,
    resolvedFacilityId: resolved ? (resolved.facility_id || null) : undefined,
    practice: practiceRequested,
  });
  // While she is not allowed in (or the answer is still loading) nothing about the home is fetched for her.
  const overseerBlocksLoad = overseerDecision.restricted && !overseerDecision.allowed;

  const updateMutation = useMutation({
    mutationFn: (data) => base44.entities.CareHome.update(resolved.id, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["carehome", careHomeId] });
      qc.invalidateQueries({ queryKey: ["carehome-by-facility", facilityId] });
    },
  });

  async function handleUpdate(field, value) {
    // License number, phone, and email go to Facility entity, not CareHome
    if (field === "care_home_license_number" || field === "facility_phone" || field === "facility_email") {
      if (resolvedFacilityId) {
        await base44.entities.Facility.update(resolvedFacilityId, { [field]: value });
        qc.invalidateQueries({ queryKey: ["facility", facilityId] });
      }
    } else {
      await updateMutation.mutateAsync({ [field]: value });
    }
  }

  // ── Real occupancy: Facility → Rooms → Beds → active Assignments (single source of truth) ──
  const resolvedFacilityId = resolved?.facility_id || facilityId;

  const { data: rooms = [] } = useQuery({
    queryKey: ["facility-rooms", resolvedFacilityId],
    queryFn: () => base44.entities.Room.filter({ facility_id: resolvedFacilityId }),
    enabled: !!resolvedFacilityId && !overseerBlocksLoad,
  });

  const { data: allBeds = [] } = useQuery({
    queryKey: ["facility-beds", resolvedFacilityId],
    queryFn: () => base44.entities.Bed.list(),
    enabled: rooms.length > 0,
  });

  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["active-assignments"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
    enabled: !overseerBlocksLoad,
  });

  const { data: facilityResidents = [] } = useQuery({
    queryKey: ["facility-residents", resolvedFacilityId],
    queryFn: () => base44.entities.Resident.filter({ assigned_facility_id: resolvedFacilityId }),
    enabled: !!resolvedFacilityId && !overseerBlocksLoad,
  });

  const { data: staffAssignments = [] } = useQuery({
    queryKey: ["functional-assignments", resolved?.id],
    queryFn: () => base44.entities.FunctionalAssignment.filter({ care_home_id: resolved?.id }),
    enabled: !!resolved?.id && !overseerBlocksLoad,
  });

  const occupancyStats = useMemo(() => {
    const roomIds = new Set(rooms.map(r => r.id));
    const facilityBeds = allBeds.filter(b => roomIds.has(b.room_id));
    const facilityBedIds = new Set(facilityBeds.map(b => b.id));
    const occupied = activeAssignments.filter(a => facilityBedIds.has(a.bed_id)).length;
    const total = facilityBeds.length;
    const pct = total > 0 ? Math.round((occupied / total) * 100) : 0;
    return { occupied, total, pct, roomIds, facilityBeds, facilityBedIds };
  }, [rooms, allBeds, activeAssignments]);

  // Residents placed in this home (Assignment -> Bed -> Room -> Facility), for Appointments and Daily Operations.
  const homeResidents = useMemo(
    () => residentsInHome(facilityResidents, activeAssignments, occupancyStats.facilityBedIds),
    [facilityResidents, activeAssignments, occupancyStats],
  );

  const isLoading = loadingCareHome || loadingFacility || loadingLinked || creating;

  if (isLoading) {
    return (
      <div className="flex flex-col justify-center items-center py-24 gap-3">
        <div className="w-7 h-7 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        {creating && <p className="text-sm text-muted-foreground">Setting up care home profile…</p>}
      </div>
    );
  }

  if (overseerDecision.restricted) {
    if (overseerDecision.loading) {
      return (
        <div className="flex justify-center py-24" role="status" aria-label="Loading">
          <div className="w-7 h-7 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      );
    }
    if (!overseerDecision.allowed) {
      return (
        <div className="text-center py-24">
          <Building2 className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
          <p className="text-muted-foreground">
            {overseerDecision.reason === "not_available" ? "Your portal is not open yet." : NOT_ASSIGNED_TEXT}
          </p>
        </div>
      );
    }
  }
  const practiceMode = overseerDecision.restricted && overseerDecision.practice;
  const roleTabIds = visibleCareHomeTabIds({
    role: functionalRole, access: overseerAccess, practice: practiceMode, allTabIds: TABS.map(t => t.id), rules: overseerRules,
  });
  // A company office (facility_type 'office') shows only its operations / documents / filings tabs; the care-home tabs about
  // residents, staff and walkthroughs do not apply to it. Role rules above still decide which of those the person may open.
  const visibleTabIds = isOfficeFacility(facility) ? officeTabIds(roleTabIds) : roleTabIds;
  const visibleTabs = TABS.filter(t => visibleTabIds.includes(t.id) && (t.id !== "incidents" || canViewIncidentReports(functionalRole)) && (t.id !== "taxes" || canViewFacilityOpsRecords(functionalRole)) && (t.id !== "company-filings" || canViewFacilityOpsRecords(functionalRole)) && (t.id !== "w9" || canViewFacilityOpsRecords(functionalRole)) && (t.id !== "anthem" || (isOfficeFacility(facility) && canViewFacilityOpsRecords(functionalRole))) && (t.id !== "visits" || canUseFacilityVisits(functionalRole)));
  // A stale request for the hidden old tab id lands on the new Walkthrough tab (or the first tab when that is not open to her).
  const requestedTab = activeTab === LEGACY_WALKTHROUGH_TAB ? OVERSEER_WALKTHROUGH_TAB : activeTab;
  const currentTab = visibleTabIds.includes(requestedTab) ? requestedTab : visibleTabIds[0];
  const portalClosedForOverseer = isOverseerRole(functionalRole) && !practiceMode && !overseerAccess?.portal_open;
  // The overseer edits the Overview contact facts of her own home (name and licence number stay read only, see
  // OVERSEER_OVERVIEW_LOCKED_FIELDS), but only while her portal is open and never on the practice home. No onUpdate = read only.
  const isOverseer = isOverseerRole(functionalRole);
  const overviewReadOnly = isOverseer && (practiceMode || portalClosedForOverseer || OVERSEER_READ_ONLY_TAB_IDS.includes("overview"));

  const tabButtons = isPhone ? (
    <PhoneSectionPicker
      className="mb-4"
      value={currentTab}
      onChange={setActiveTab}
      // The Settings section is an empty "coming soon" page: not offered on phones.
      items={visibleTabs.filter(t => t.id !== "settings" || currentTab === "settings").map(t => ({ value: t.id, label: t.label }))}
    />
  ) : (
    <div className="flex gap-1 flex-wrap mb-6 border-b border-border pb-0">
      {visibleTabs.map(t => (
        <button
          key={t.id}
          onClick={() => setActiveTab(t.id)}
          className={`px-3 py-2 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors -mb-px ${
            currentTab === t.id
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );

  const overseerTabContent = (tab, careHome, homeFacilityId, isPractice) => {
    // Before the portal opens only the Walkthrough is usable (drafts; Submit stays off inside the form).
    if (portalClosedForOverseer && tab !== "walkthrough") {
      return <p className="text-sm text-muted-foreground py-8 text-center">{portalOpensText(overseerAccess)}</p>;
    }
    // The office manager's Today tab holds only the Maintenance group: the walkthrough widgets are for the overseer and leadership.
    const groupOnly = isMaintenanceGroupOnly(functionalRole, overseerAccess);
    const canEditGroup = canEditMaintenanceGroup({ platformRole: authUser?.role, functionalRole });
    return (
      <>
        {!groupOnly && (
          <OverseerHomeTabs
            facilityId={isPractice ? null : homeFacilityId}
            isPractice={isPractice}
            careHome={isPractice ? undefined : careHome}
            tab={tab}
          />
        )}
        {/* Maintenance panels (CONTRACT section 8) sit under Today, real homes only. Nothing here for other roles. */}
        {tab === "today" && !isPractice && canSeeRepairQueue(overseerAccess) && (
          <div className="mt-6"><RepairQueue canAct={canActOnRepairs(overseerAccess)} isLeadership={overseerAccess?.is_leadership === true} focusTaskId={reviewLink.repairId} /></div>
        )}
        {tab === "today" && !isPractice && canSeeMaintenanceSettings(overseerAccess, functionalRole) && (
          <div className="mt-6">
            <MaintenanceGroupSettings canEdit={canEditGroup} />
          </div>
        )}
      </>
    );
  };

  // The MAR check screen. The tab list above already hides the tab unless the switch is 'true' and she is the overseer; the gate is
  // repeated here so the screen cannot mount from a stale tab id.
  const marCheckScreen = (isPractice, homeFacilityId) => {
    if (!visibleTabIds.includes(OVERSEER_MAR_CHECK_TAB)) return null;
    if (portalClosedForOverseer) return <p className="text-sm text-muted-foreground py-8 text-center">{portalOpensText(overseerAccess)}</p>;
    return <MarCheckMount facilityId={isPractice ? null : homeFacilityId} isPractice={isPractice} />;
  };

  // The scorecard screen. Same gate as the MAR check: the tab list hides the tab unless page_open.scorecard is 'true' and she is the
  // overseer; the gate is repeated here so the screen cannot mount from a stale tab id.
  const scorecardScreen = (isPractice, homeFacilityId) => {
    if (!visibleTabIds.includes(OVERSEER_SCORECARD_TAB)) return null;
    if (portalClosedForOverseer) return <p className="text-sm text-muted-foreground py-8 text-center">{portalOpensText(overseerAccess)}</p>;
    return <ScorecardMount facilityId={isPractice ? null : homeFacilityId} isPractice={isPractice} />;
  };

  if (practiceMode) {
    return (
      <div>
        {/* OverseerHomeTabs renders its own practice banner on the two overseer tabs (CONTRACT v1.2 section 10). */}
        <h1 className="text-2xl font-semibold text-foreground tracking-tight mb-4">Practice Home</h1>
        {tabButtons}
        <div>
          {currentTab === "overseer-today" && overseerTabContent("today", null, null, true)}
          {currentTab === "overseer-walkthrough" && overseerTabContent("walkthrough", null, null, true)}
          {currentTab === OVERSEER_MAR_CHECK_TAB && marCheckScreen(true, null)}
          {currentTab === OVERSEER_SCORECARD_TAB && scorecardScreen(true, null)}
        </div>
      </div>
    );
  }

  if (!resolved) {
    return (
      <div className="text-center py-24">
        <Building2 className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
        <p className="text-muted-foreground">Care home not found.</p>
        <Button size="sm" variant="outline" className="mt-4" onClick={() => navigate(backLink.to)}>
          <ArrowLeft className="w-3.5 h-3.5 mr-1" /> {backLink.label}
        </Button>
      </div>
    );
  }

  const { occupied, total, pct: occupancyPct } = occupancyStats;
  const occupancyColor = occupancyPct >= 95 ? "text-red-600" : occupancyPct >= 80 ? "text-amber-600" : "text-emerald-600";

  return (
    <div>
      {/* Header */}
      <div className="mb-6">
        <button onClick={() => navigate(backLink.to)} className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4 transition-colors">
          <ArrowLeft className="w-3.5 h-3.5" /> {backLink.label}
        </button>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            {facility?.image_url ? (
              <SignedImage
                src={facility.image_url}
                alt={resolved.name || "Facility"}
                className="h-14 w-14 object-cover rounded-xl border shrink-0"
              />
            ) : (
              <div className="h-14 w-14 rounded-xl border border-dashed bg-muted/40 flex items-center justify-center text-muted-foreground shrink-0">
                <Building2 className="w-5 h-5" />
              </div>
            )}
            <div>
              <h1 className="text-2xl font-semibold text-foreground tracking-tight">{resolved.name}</h1>
              <p className="text-sm text-muted-foreground mt-0.5">{resolved.address}</p>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {resolved.region && <Badge variant="outline" className="capitalize">{resolved.region}</Badge>}
            <span className={`text-sm font-semibold ${occupancyColor}`}>{occupied}/{total} beds · {occupancyPct}%</span>
          </div>
        </div>

        {resolvedFacilityId && showLicensingChips && (
          <FacilityLicensingChips facilityId={resolvedFacilityId} onOpenLicensing={openLicensing} />
        )}
      </div>

      {/* Tab Nav */}
      {tabButtons}

      {/* Tab Content */}
      <div>
        {currentTab === "overseer-today"       && overseerTabContent("today", resolved, resolvedFacilityId, false)}
        {currentTab === "overseer-walkthrough" && overseerTabContent("walkthrough", resolved, resolvedFacilityId, false)}
        {currentTab === OVERSEER_MAR_CHECK_TAB && marCheckScreen(false, resolvedFacilityId)}
        {currentTab === OVERSEER_SCORECARD_TAB && scorecardScreen(false, resolvedFacilityId)}
        {currentTab === LEADERSHIP_SCORECARD_TAB && visibleTabIds.includes(LEADERSHIP_SCORECARD_TAB) && (
          <LeadershipScorecardMount facilityId={resolvedFacilityId} />
        )}
        {currentTab === "overview"   && <OverviewTab careHome={resolved} facility={facility} onUpdate={overviewReadOnly ? undefined : handleUpdate} lockedFields={isOverseer ? OVERSEER_OVERVIEW_LOCKED_FIELDS : undefined} occupancyStats={occupancyStats} staffCount={staffAssignments.length} />}
        {currentTab === "residents"  && (<><ResidentsTab careHome={resolved} residents={facilityResidents} beds={allBeds} rooms={rooms} assignments={activeAssignments} occupancyStats={occupancyStats} />{isOverseer && <PastIncidentReportsCard facilityId={resolvedFacilityId} />}</>)}
        {currentTab === "staff"      && <StaffTab careHome={resolved} canManage={true} />}
        {currentTab === "schedule"   && (isOverseerRole(functionalRole)
          // Overseer: the existing scheduling board for this home (view only), not the old placeholder.
          ? <OverseerScheduleLink facilityId={resolvedFacilityId} />
          : <ScheduleTab careHome={resolved} />)}
        {currentTab === "daily-ops"  && <DailyOpsTab careHome={resolved} residents={homeResidents} />}
        {currentTab === "incidents" && canViewIncidentReports(functionalRole) && <IncidentsTab careHome={resolved} />}
        {currentTab === "photos"     && <PhotosTab careHome={resolved} />}
        {currentTab === "timecards"  && <TimeCardsTab careHome={resolved} />}
        {currentTab === "operations"          && (
          <OperationsTab
            facilityId={resolvedFacilityId}
            activeTab={operationsTab}
            onTabChange={(tab) => { setOperationsTab(tab); setOperationsFocusId(null); }}
            focusId={operationsFocusId}
          />
        )}
        {currentTab === "facility-info"       && (
          <FacilityInformationTab
            careHome={resolved}
            facilityId={resolvedFacilityId}
            onOpenDocuments={() => setActiveTab("documents")}
          />
        )}
        {currentTab === "todo"                && <ToDoTab careHome={resolved} />}
        {currentTab === "maintenance"         && <MaintenanceTab careHome={resolved} />}
        {currentTab === "appointments"        && <AppointmentsTab careHome={resolved} residents={homeResidents} />}
        {currentTab === "compliance-docs"     && <ComplianceDocsTab residents={homeResidents} />}
        {currentTab === "home-setup"          && <HomeSetupTab facilityId={facilityId} />}
        {currentTab === "supplies"            && <SuppliesTab facilityId={facilityId} />}
        {currentTab === "licensing"           && <FacilityLicensingTab careHome={resolved} onOpenOperationsLicensing={showLicensingChips ? openLicensing : undefined} />}
        {currentTab === "training"            && <TrainingTab careHome={resolved} />}
        {currentTab === "meals"               && <MealsTab careHome={resolved} />}
        {currentTab === "staff-association"   && <StaffAssociationTab careHome={resolved} />}
        {currentTab === "blank-forms"         && <BlankFormsTab careHome={resolved} />}
        {currentTab === "checklist"  && <ChecklistTab careHome={resolved} />}
        {currentTab === "reports"    && (canSeeMyReports({ role: functionalRole, rules: overseerRules })
          // Overseer with page_open.my_reports 'true': her own weekly report. Anyone else, or the switch off: the old tab, unchanged.
          ? <MyReportsMount facilityId={resolvedFacilityId} />
          : <ReportsTab careHome={resolved} />)}
        {currentTab === "documents"  && (
          <CareHomeDocumentsTab
            careHome={resolved}
            facilityId={resolvedFacilityId}
            onOpenRecord={openOperationsRecord}
          />
        )}
        {currentTab === "emails" && resolvedFacilityId && <ResidentCommunicationsTab facilityId={resolvedFacilityId} />}
        {currentTab === "taxes" && canViewFacilityOpsRecords(functionalRole) && <TaxesTab careHome={resolved} />}
        {currentTab === "visits" && canUseFacilityVisits(functionalRole) && <FacilityVisitsTab careHome={resolved} />}
        {currentTab === "company-filings" && canViewFacilityOpsRecords(functionalRole) && <CompanyFilingsTab careHome={resolved} />}
        {currentTab === "w9" && canViewFacilityOpsRecords(functionalRole) && <W9Tab careHome={resolved} />}
        {currentTab === "anthem" && isOfficeFacility(facility) && canViewFacilityOpsRecords(functionalRole) && <AnthemTab careHome={resolved} />}
        {currentTab === "settings"   && (
          <div className="text-center py-16 text-muted-foreground">
            <p className="text-sm">Settings tab coming soon.</p>
          </div>
        )}
      </div>
    </div>
  );
}
import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { useAuth } from "@/lib/AuthContext";
import MyFollowUpsWidget from "@/components/dashboard/MyFollowUpsWidget";
import TaskDashboardCards from "@/components/dashboard/TaskDashboardCards";

// Care home tab components
import OverviewTab from "@/components/carehome/OverviewTab";
import ResidentsTab from "@/components/carehome/ResidentsTab";
import StaffTab from "@/components/carehome/StaffTab";
import ScheduleTab from "@/components/carehome/ScheduleTab";
import DailyOpsTab from "@/components/carehome/DailyOpsTab";
import IncidentsTab from "@/components/carehome/IncidentsTab";
import PhotosTab from "@/components/carehome/PhotosTab";
import ToDoTab from "@/components/carehome/ToDoTab";
import MaintenanceTab from "@/components/carehome/MaintenanceTab";
import AppointmentsTab from "@/components/carehome/AppointmentsTab";
import WeeklyWalkthroughTab from "@/components/carehome/WeeklyWalkthroughTab";
import TrainingTab from "@/components/carehome/TrainingTab";
import MealsTab from "@/components/carehome/MealsTab";
import BlankFormsTab from "@/components/carehome/BlankFormsTab";
import ChecklistTab from "@/components/carehome/ChecklistTab";
import ReportsTab from "@/components/carehome/ReportsTab";
import { CARE_HOME_ROLES, CAREGIVER_SECTION_IDS } from "@/lib/navConfig";
import CareHomeDocumentsTab from "@/components/carehome/CareHomeDocumentsTab";

export default function CaregiverPortal() {
  const { allowedFacilityIds } = useFacilityAccess();
  const { actualFunctionalRole } = useAuth();
  const [searchParams] = useSearchParams();
  const requestedSection = searchParams.get("section") || "overview";
  // Caregiver / care-home staff: only the sections in CAREGIVER_NAV; a typed ?section=staff etc. falls back to overview.
  const restricted = CARE_HOME_ROLES.has(actualFunctionalRole);
  const section = restricted && !CAREGIVER_SECTION_IDS.includes(requestedSection) ? "overview" : requestedSection;
  // TODO: extract home_admin/home_director dashboard from CaregiverPortal.
  // The My Follow-ups widget is for home_admin/home_director only — never caregivers.
  const showFollowUps = actualFunctionalRole === "home_admin" || actualFunctionalRole === "home_director";

  // ── SINGLE SOURCE OF TRUTH: All data fetched at parent level ──────────────
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: careHomes = [] } = useQuery({
    queryKey: ["care-homes"],
    queryFn: () => base44.entities.CareHome.list(),
  });

  const { data: rooms = [] } = useQuery({
    queryKey: ["facility-rooms"],
    queryFn: () => base44.entities.Room.list(),
  });

  const { data: beds = [] } = useQuery({
    queryKey: ["facility-beds"],
    queryFn: () => base44.entities.Bed.list(),
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["active-assignments"],
    queryFn: () => base44.entities.Assignment.list(),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const { data: allStaff = [] } = useQuery({
    queryKey: ["staff"],
    queryFn: () => base44.entities.Staff.list(),
  });

  const { data: complianceTasks = [] } = useQuery({
    queryKey: ["compliance-tasks"],
    queryFn: () => base44.entities.ComplianceTask.list(),
  });

  // ── Resolve facility ──────────────────────────────────────────────────────
  const myFacility = useMemo(() => {
    if (!allowedFacilityIds || allowedFacilityIds.length === 0) return facilities[0] || null;
    return facilities.find(f => allowedFacilityIds.includes(f.id)) || facilities[0] || null;
  }, [facilities, allowedFacilityIds]);

  const facilityId = myFacility?.id;

  // ── Resolve care home ─────────────────────────────────────────────────────
  const myCareHome = useMemo(() => {
    return careHomes.find(ch => ch.facility_id === facilityId) || null;
  }, [careHomes, facilityId]);

  // ── Compute occupancy stats (single source of truth) ──────────────────────
  const occupancyStats = useMemo(() => {
    if (!facilityId) return { occupied: 0, total: 0, pct: 0, facilityBedIds: new Set(), facilityBeds: [] };
    
    const facilityRoomIds = new Set(rooms.filter(r => r.facility_id === facilityId).map(r => r.id));
    const facilityBeds = beds.filter(b => facilityRoomIds.has(b.room_id));
    const facilityBedIds = new Set(facilityBeds.map(b => b.id));
    
    const activeAssignments = assignments.filter(a => a.status === "active" && facilityBedIds.has(a.bed_id));
    const occupied = activeAssignments.length;
    const total = facilityBeds.length;
    const pct = total > 0 ? Math.round((occupied / total) * 100) : 0;
    
    return { occupied, total, pct, facilityBedIds, facilityBeds };
  }, [facilityId, rooms, beds, assignments]);

  // ── Compute staff count ───────────────────────────────────────────────────
  const staffCount = useMemo(() => {
    return allStaff.filter(s => s.facility_id === facilityId && s.status !== "inactive").length;
  }, [allStaff, facilityId]);

  // ── Compute compliance stats for this facility ────────────────────────────
  const facilityComplianceTasks = useMemo(() => {
    return complianceTasks.filter(ct => ct.facility_id === facilityId);
  }, [complianceTasks, facilityId]);

  if (!facilityId) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <p className="text-muted-foreground text-sm">No facility assigned. Please contact your administrator.</p>
      </div>
    );
  }

  const sharedProps = {
    facilityId,
    facility: myFacility,
    careHome: myCareHome,
    readOnly: true,
    // Single source of truth — all data passed down
    rooms,
    beds,
    assignments,
    residents,
    allStaff,
    complianceTasks: facilityComplianceTasks,
    occupancyStats,
    staffCount,
  };

  switch (section) {
    case "overview":     return (
      <>
        <TaskDashboardCards />
        {showFollowUps && (
          <div className="mb-6 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <MyFollowUpsWidget />
          </div>
        )}
        <OverviewTab {...sharedProps} />
      </>
    );
    case "residents":    return <ResidentsTab {...sharedProps} />;
    case "staff":        return <StaffTab {...sharedProps} />;
    case "schedule":     return <ScheduleTab {...sharedProps} />;
    case "daily":        return <DailyOpsTab {...sharedProps} />;
    case "incidents":    return <IncidentsTab {...sharedProps} />;
    case "photos":       return <PhotosTab {...sharedProps} />;
    case "phone":        return <p className="text-muted-foreground text-sm">Phone Cards coming soon.</p>;
    case "todo":         return <ToDoTab {...sharedProps} />;
    case "maintenance":  return <MaintenanceTab {...sharedProps} />;
    case "appointments": return <AppointmentsTab {...sharedProps} />;
    case "walkthrough":  return <WeeklyWalkthroughTab {...sharedProps} />;
    case "training":     return <TrainingTab {...sharedProps} />;
    case "meals":        return <MealsTab {...sharedProps} />;
    case "forms":        return <BlankFormsTab {...sharedProps} />;
    case "checklists":   return <ChecklistTab {...sharedProps} />;
    case "reports":      return <ReportsTab {...sharedProps} />;
    case "documents":    return <CareHomeDocumentsTab {...sharedProps} />;
    default:             return <OverviewTab {...sharedProps} />;
  }
}
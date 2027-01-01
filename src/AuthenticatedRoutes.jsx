import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { useAuth } from '@/lib/AuthContext';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';

import Layout from '@/components/Layout';
import OnboardingModal from '@/components/OnboardingModal';
import DebugClearImpersonation from '@/pages/DebugClearImpersonation';
import Facilities from '@/pages/Facilities';
import FacilityDetail from '@/pages/FacilityDetail';
import RoomDetail from '@/pages/RoomDetail';
import Residents from '@/pages/Residents';
import ResidentDetail from '@/pages/ResidentDetail';
import ResidentFaceSheet from '@/pages/ResidentFaceSheet';
import ResidentsOnHold from '@/pages/ResidentsOnHold';
import OverseerPagesGate from '@/components/residents/OverseerPagesGate';
import MobileResidents from '@/pages/MobileResidents';
import Assignments from '@/pages/Assignments';
import Roster from '@/pages/Roster';
import MyFollowUps from '@/pages/MyFollowUps';
import Pipeline from '@/pages/Pipeline';
import PendingActivations from '@/pages/PendingActivations';
import IntakeQueue from '@/pages/IntakeQueue';
import LeadDetail from '@/pages/LeadDetail';
import ActivationWizard from '@/pages/ActivationWizard';
import BackfillPlans from '@/pages/BackfillPlans';
import BackfillPlanDetail from '@/pages/BackfillPlanDetail';
import Revenue from '@/pages/Revenue';
import Staff from '@/pages/Staff';
import StaffDetail from '@/pages/StaffDetail';
// Scheduling is the redesigned coverage/payout tab (pay-period grid, cell
// actions, breaks, payout preview). The prior SSC Care Scheduler (v7) board is
// preserved at '/scheduling/board'; the older shift-table UI remains unrouted
// at '@/pages/SchedulingLegacy'.
import Scheduling from '@/pages/Scheduling';
import SchedulerV7 from '@/pages/SchedulerV7';
import TimeLogs from '@/pages/TimeLogs';
import Timesheets from '@/pages/Timesheets';
import TimecardApproval from '@/pages/TimecardApproval';
import Unavailability from '@/pages/Unavailability';
import ContractorPortal from '@/pages/ContractorPortal';
import TrainingDashboard from '@/pages/TrainingDashboard';
import AttendanceExceptions from '@/pages/AttendanceExceptions';
import AttendanceAlerts from '@/pages/AttendanceAlerts';
import StaffDataHealth from '@/pages/StaffDataHealth';
import PayrollDashboard from '@/pages/PayrollDashboard';
import ContractorDisbursementExport from '@/pages/ContractorDisbursementExport';
import PayoutPreview from '@/pages/PayoutPreview';
import Payments from '@/pages/Payments';
import PayoutRuns from '@/pages/PayoutRuns';
import Loans from '@/pages/Loans';
import PayoutSummary from '@/pages/PayoutSummary';
import Form1099Report from '@/pages/Form1099Report';
import Form1099Filing from '@/pages/Form1099Filing';
import TransportationPayouts from '@/pages/TransportationPayouts';
import PlacementPayouts from '@/pages/PlacementPayouts';
import MaintenancePayouts from '@/pages/MaintenancePayouts';
import PayoutStatements from '@/pages/PayoutStatements';
import Contractors from '@/pages/Contractors';
import AchSetupNeeded from '@/pages/AchSetupNeeded';
import AdminPersonnel from '@/pages/AdminPersonnel';
import AdminUsers from '@/pages/AdminUsers';
import UserManagement from '@/pages/UserManagement';
import ExpenseCategoryManagement from '@/pages/ExpenseCategoryManagement';
import VendorRulesPage from '@/pages/VendorRules';
import CheckRegister from '@/pages/CheckRegister';
import Vendors from '@/pages/Vendors';
import BulkVendorSetup from '@/pages/BulkVendorSetup';
import RecurringExpenses from '@/pages/RecurringExpenses';
import RolesPermissions from '@/pages/RolesPermissions';
import AdminSettings from '@/pages/AdminSettings';
import LLCList from '@/pages/LLCList';
import LLCDirectory from '@/pages/LLCDirectory';
import FacilityDirectory from '@/pages/FacilityDirectory';
import WorkflowBuilder from '@/pages/WorkflowBuilder';
import AccountingIntegrations from '@/pages/AccountingIntegrations';
import AccountingExceptions from '@/pages/AccountingExceptions';
import SLAManagement from '@/pages/SLAManagement';
import DunningTemplates from '@/pages/DunningTemplates';
import PendingApprovals from '@/pages/PendingApprovals';
import AdminToggle from '@/pages/AdminToggle';
import DisclaimerSettings from '@/pages/DisclaimerSettings';
import Dashboard from '@/pages/Dashboard';
import AIDeveloper from '@/pages/AIDeveloper';
import TeamHub from '@/pages/TeamHub';
import TeamHubArticle from '@/pages/TeamHubArticle';
import MobileHome from '@/pages/MobileHome';
import AccountSecurity from '@/pages/AccountSecurity';
import ResponsiveContainer from '@/components/layout/ResponsiveContainer';
import SecurityDashboard from '@/pages/SecurityDashboard';
import SecurityIncidents from '@/pages/SecurityIncidents';
import SecurityAlerts from '@/pages/SecurityAlerts';
import AccessReviews from '@/pages/AccessReviews';
import Hipaa from '@/pages/Hipaa';
import SecurityPolicies from '@/pages/SecurityPolicies';
import SystemHealth from '@/pages/SystemHealth';
import InfrastructureImport from '@/pages/InfrastructureImport';
import BedCleanup from '@/pages/BedCleanup';
import BedReset from '@/pages/BedReset';
import ResidentImport from '@/pages/ResidentImport';
import StaffImport from '@/pages/StaffImport';
import BillingProfileImport from '@/pages/BillingProfileImport';
import ResidentDuplicateManager from '@/pages/ResidentDuplicateManager';
import ResidentPhotosImport from '@/pages/ResidentPhotosImport';
import ResidentPhotoMatcher from '@/pages/ResidentPhotoMatcher';
import DataAudit from '@/pages/DataAudit';
import Occupancy from '@/pages/Occupancy';
import MobileOccupancy from '@/pages/MobileOccupancy';
import MobileFacilityDetail from '@/pages/MobileFacilityDetail';
import FacilityMatching from '@/pages/FacilityMatching';
import BackfillPlanning from '@/pages/BackfillPlanning';
import ResidentTransfers from '@/pages/ResidentTransfers';
import Transactions from '@/pages/Transactions';
import ExpenseCoding from '@/pages/ExpenseCoding';
import BankActivityHub from '@/pages/BankActivityHub';
import ReceiptsReview from '@/pages/ReceiptsReview';
import MobileExpenseCoding from '@/pages/MobileExpenseCoding';
import MobilePendingApprovals from '@/pages/MobilePendingApprovals';
import MobilePostPayment from '@/pages/MobilePostPayment';
import MobileResidentStatement from '@/pages/MobileResidentStatement';
import CodedTransactions from '@/pages/CodedTransactions';
import DepositMatching from '@/pages/DepositMatching';
import ChecksNotInBank from '@/pages/ChecksNotInBank';
import BillingProfiles from '@/pages/BillingProfiles';
import CareHomeDetail from '@/pages/CareHomeDetail';
import OverseerCareHomeRoute from '@/components/mobile/overseer/OverseerCareHomeRoute';
import BedLease from '@/pages/BedLease';
import BedLeaseDetail from '@/pages/BedLeaseDetail';
import BedLeasePayoutDashboard from '@/pages/BedLeasePayoutDashboard';
import PartnerFacilities from '@/pages/PartnerFacilities';
import RatesAndFees from '@/pages/RatesAndFees';
import PayerAliases from '@/pages/PayerAliases.jsx';
import BillingFlagSettings from '@/pages/BillingFlagSettings';
import IncomePathwaySettings from '@/pages/IncomePathwaySettings';
import CollectionsCadenceSettings from '@/pages/CollectionsCadenceSettings';
import BillingContactDirectory from '@/pages/BillingContactDirectory';
import BillingProfileAudit from '@/pages/BillingProfileAudit';
import BillingEntityAudit from '@/pages/BillingEntityAudit';
import InvoiceAutomation from '@/pages/InvoiceAutomation';
import RevenueLedger from '@/pages/RevenueLedger';
import FinanceCollections from '@/pages/FinanceCollections';
import FinanceReports from '@/pages/FinanceReports';
import CareHomeReports from '@/pages/CareHomeReports';
import OverseerCalendar from '@/pages/OverseerCalendar';
import FinanceExport from '@/pages/FinanceExport';
import FinanceDashboard from '@/pages/FinanceDashboard';
import TransactionReconciliation from '@/pages/TransactionReconciliation';
import BankImport from '@/pages/BankImport';
import HealthCheck from '@/pages/HealthCheck';
import Documents from '@/pages/Documents';
import ReportCenter from '@/pages/ReportCenter';
import PlacementReports from '@/pages/PlacementReports';
import ExecutiveOverview from '@/pages/ExecutiveOverview';
import ComplianceReports from '@/pages/ComplianceReports';
import CustomReports from '@/pages/CustomReports';
import TransfersReport from '@/pages/TransfersReport';
import IntercompanyTransfersReport from '@/pages/IntercompanyTransfersReport';
import CollectorPerformance from '@/pages/CollectorPerformance';
import CollectorReport from '@/pages/CollectorReport';
import TrelloImportParser from '@/pages/TrelloImportParser';
import TrelloImportWizard from '@/pages/TrelloImportWizard';
import TrelloFileMigration from '@/pages/TrelloFileMigration';
import TestDataSeed from '@/pages/TestDataSeed';
import BillingHierarchyAudit from '@/pages/BillingHierarchyAudit';
import BankAccounts from '@/pages/BankAccounts';
import BankConnections from '@/pages/BankConnections';
import CardholdersManagement from '@/pages/CardholdersManagement';
import CardCheckout from '@/pages/CardCheckout';
import ReceiptSubmission from '@/pages/ReceiptSubmission';
import ProfitabilityReport from '@/pages/ProfitabilityReport';
import FinanceAlerts from '@/pages/FinanceAlerts';
import DailyOperations from '@/pages/DailyOperations';
import Communications from '@/pages/Communications';
import TeamChat from '@/pages/TeamChat';
import TelnyxAudioIvrAdmin from '@/pages/TelnyxAudioIvrAdmin';
import IvrSystemAdmin from '@/pages/IvrSystemAdmin';
import IvrSetupWizard from '@/pages/IvrSetupWizard';
import IvrTestCall from '@/pages/IvrTestCall';
import IvrWebhookSetup from '@/pages/IvrWebhookSetup';
import CallRecordingsDashboard from '@/pages/CallRecordingsDashboard';
import TestBillingRun from '@/pages/TestBillingRun';
import PortalSubmissionQueue from '@/pages/PortalSubmissionQueue';
import ManualDeliveryQueue from '@/pages/ManualDeliveryQueue';
import CRMDocumentation from '@/pages/CRMDocumentation';
import ImpersonationAudit from '@/pages/ImpersonationAudit';
import PCPOverrideReport from '@/pages/PCPOverrideReport';
import AlertCenter from '@/pages/AlertCenter';
import Tasks from '@/pages/Tasks';
import Links from '@/pages/Links';
import ResendWebhookDebug from '@/pages/ResendWebhookDebug';
import InboundEmailDiagnostics from '@/pages/InboundEmailDiagnostics';
import EmailOperationsSetup from '@/pages/EmailOperationsSetup';
import CaregiverPortal from '@/pages/CaregiverPortal';
import AutomationsManagement from '@/pages/AutomationsManagement';
import UnderConstruction from '@/pages/UnderConstruction';
import PendingAccess from '@/pages/PendingAccess';
import QbMigrationWizard from '@/pages/QbMigrationWizard';
import MigrationFollowUps from '@/pages/MigrationFollowUps';
import LLCFacilityExport from '@/pages/LLCFacilityExport';
import PurgeTestResident from '@/pages/PurgeTestResident';
import ExportDownload from '@/pages/ExportDownload';
import IntercompanyTransfers from '@/pages/IntercompanyTransfers';
import MastercareOutstandingReport from '@/pages/MastercareOutstandingReport';
import PniOutstandingReport from '@/pages/PniOutstandingReport';
import WeeklyBirthdayReport from '@/pages/WeeklyBirthdayReport';
import WeeklyInsuranceCheck from '@/pages/WeeklyInsuranceCheck';
import CheckDeposits from '@/pages/CheckDeposits';
import CivilPenalties from '@/pages/CivilPenalties';
import OfficeFiles from '@/pages/OfficeFiles';
import DropboxImport from '@/pages/DropboxImport';
import RecurringTaskSettings from '@/pages/RecurringTaskSettings';
import OutsidePlacements from '@/pages/OutsidePlacements';
import PniUnlinkedMatches from '@/pages/PniUnlinkedMatches';
import CashNotDepositedReport from '@/pages/CashNotDepositedReport';
import CustomRatesReport from '@/pages/CustomRatesReport';
import AuditLog from '@/pages/AuditLog';
import VacancyTracker from '@/pages/VacancyTracker';
import Lawsuits from '@/pages/Lawsuits';
import LawsuitDetail from '@/pages/LawsuitDetail';
import PermitsProjects from '@/pages/PermitsProjects';
import PermitDetail from '@/pages/PermitDetail';
import Licensing from '@/pages/Licensing';
import LicensingDetail from '@/pages/LicensingDetail';
import AdministratorCertificates from '@/pages/AdministratorCertificates';
import Support from '@/pages/Support';

const AuthLoadErrorScreen = ({ message, onRetry }) => (
  <div className="fixed inset-0 flex items-center justify-center bg-background">
    <div className="max-w-sm text-center px-6">
      <p className="text-base font-semibold text-foreground mb-2">Couldn't finish signing you in</p>
      <p className="text-sm text-muted-foreground mb-4">
        {message || "We hit a temporary error loading your role and facility access."}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:opacity-90"
      >
        Retry
      </button>
    </div>
  </div>
);

export default function AuthenticatedRoutes() {
  const { actualUser, actualFunctionalRole, isImpersonating, isLoadingAuth, isLoadingPublicSettings, authError, authLoadError, retryAuthBootstrap, navigateToLogin } = useAuth();
  // OnboardingModal mutates the *platform* identity (auth.updateMe + User.update
  // by id). During impersonation, `user` is the impersonated user — its
  // profile_completed flag must NEVER trigger the modal because:
  //   1. auth.updateMe writes to the impersonator's auth account, and
  //   2. User.update(user.id) writes to the impersonated user's record.
  // Both records would be corrupted if the modal saved with the impersonator at
  // the keyboard. Always gate on the real logged-in identity (actualUser) and
  // hard-skip while impersonating regardless of effective state.
  const [userState, setUserState] = React.useState(actualUser);

  React.useEffect(() => {
    setUserState(actualUser);
  }, [actualUser]);

  const handleProfileComplete = (updatedUser) => {
    setUserState(updatedUser);
  };

  // Authenticated but still loading post-signin bootstrap
  // (role / facility access). Spinner is bounded by a real session.
  if (isLoadingPublicSettings || isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  // Role / facility access fetch failed during bootstrap. Show a retry button
  // instead of letting the app render with role=null / allowedFacilityIds=[]
  // (the state that produces the "whole app blanks until reload" symptom).
  if (authLoadError) {
    return <AuthLoadErrorScreen message={authLoadError.message} onRetry={retryAuthBootstrap} />;
  }

  if (authError) {
    if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    } else if (authError.type === 'auth_required') {
      navigateToLogin();
      return null;
    }
  }

  // Fail-safe escape hatch — must run BEFORE the OnboardingModal and Under
  // Construction gates so a user trapped behind one of them can navigate
  // here directly and clear their impersonation state.
  if (typeof window !== "undefined" && window.location.pathname === "/debug/clear-impersonation") {
    return <DebugClearImpersonation />;
  }

  // Show onboarding if profile not completed — only for the real logged-in
  // user, never during impersonation.
  if (!isImpersonating && userState && !userState.profile_completed) {
    return <OnboardingModal user={userState} onComplete={handleProfileComplete} />;
  }

  // Under Construction gate — skip inside the Base44 editor iframe.
  //
  // Architectural rule: ROUTING / GATES read actualUser, DATA / VIEWS read
  // effectiveUser. The previous version of this gate read `user` (effective)
  // and showed UnderConstruction whenever the *impersonated* user was not
  // is_active — locking the impersonator out of the app shell whenever they
  // tried to view as someone whose account hasn't been activated. The
  // impersonator's own access is what determines whether they can see the
  // app shell; the impersonated user's data drives what the shell renders.
  //
  // Bypass while impersonating: an authorized impersonator (canViewAs is
  // already enforced at session start) is by definition active and entitled
  // to the shell.
  const TROY_EMAIL = "troy@reputationguardians.net";
  const isInEditor = window.self !== window.top;
  if (
    !isInEditor &&
    !isImpersonating &&
    actualUser &&
    actualUser.email !== TROY_EMAIL &&
    actualUser.is_active !== true
  ) {
    return <UnderConstruction />;
  }

  // Pending Access gate — an authenticated, active, non-admin user who has no
  // functional role assigned yet (no FunctionalAssignment row → actualFunctionalRole
  // is null after the AuthContext resolution). Same bypass conditions as the
  // is_active gate (editor iframe, impersonation, platform admin, Troy). Only
  // reachable after auth has resolved, since it sits below the loading/error/
  // is_active early-returns.
  if (
    !isInEditor &&
    !isImpersonating &&
    actualUser &&
    actualUser.role !== 'admin' &&
    actualUser.is_admin !== true &&
    actualUser.email !== TROY_EMAIL &&
    !actualFunctionalRole
  ) {
    return <PendingAccess />;
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route
          path="/"
          element={<ResponsiveContainer mobileView={<MobileHome />} desktopView={<Dashboard />} />}
        />
        <Route path="/alerts" element={<AlertCenter />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/links" element={<Links />} />
        <Route path="/team-hub" element={<TeamHub />} />
        <Route path="/team-hub/article/:slug" element={<TeamHubArticle />} />
        <Route path="/account/security" element={<AccountSecurity />} />
        <Route path="/facilities" element={<Facilities />} />
        <Route
          path="/facilities/:id"
          element={<ResponsiveContainer mobileView={<MobileFacilityDetail />} desktopView={<FacilityDetail />} />}
        />
        {/* Administrator Overseer only: on a phone, /care-home with no home chosen (her "My Homes" tab) lists her homes.
            Everyone else, and every /care-home address that names a home, gets the care-home page as before. */}
        <Route path="/care-home" element={actualFunctionalRole === 'home_overseer' ? <OverseerCareHomeRoute /> : <CareHomeDetail />} />
        <Route path="/bed-lease" element={<BedLease />} />
        <Route path="/bed-lease/payouts" element={<BedLeasePayoutDashboard />} />
        <Route path="/bed-lease-detail" element={<BedLeaseDetail />} />
        <Route path="/partner-facilities" element={<PartnerFacilities />} />
        <Route path="/rooms/:id" element={<RoomDetail />} />
        <Route
          path="/residents"
          element={actualFunctionalRole === 'home_overseer' ? <OverseerPagesGate><Residents /></OverseerPagesGate> : <ResponsiveContainer mobileView={<MobileResidents />} desktopView={<Residents />} />}
        />
        <Route
          path="/residents/:id"
          element={actualFunctionalRole === 'home_overseer' ? <OverseerPagesGate><ResidentDetail /></OverseerPagesGate> : <ResidentDetail />}
        />
        {/* Printable face sheet. Same single layout on mobile and desktop (it is
            a document, not a screen), and gated by the same role check as the
            resident profile — see ROLE_NAV_ACCESS in src/lib/permissions.js. */}
        <Route path="/residents/:residentId/face-sheet" element={actualFunctionalRole === 'home_overseer' ? <OverseerPagesGate><ResidentFaceSheet /></OverseerPagesGate> : <ResidentFaceSheet />} />
        <Route path="/assignments" element={<Assignments />} />
        <Route path="/residents-on-hold" element={<ResidentsOnHold />} />
        <Route path="/roster" element={<Roster />} />
        <Route path="/my-followups" element={<MyFollowUps />} />
        <Route
          path="/pipeline"
          element={<Pipeline />}
        />
        <Route path="/pending-activations" element={<PendingActivations />} />
        <Route path="/intake-queue/compliance" element={<IntakeQueue track="compliance" />} />
        <Route path="/intake-queue/billing" element={<IntakeQueue track="billing" />} />
        <Route
          path="/leads/:id"
          element={<LeadDetail />}
        />
        <Route path="/activation/:residentId" element={<ActivationWizard />} />
        {/* /reactivate/:residentId retired — reactivation is now the
            ReactivateResidentDialog wizard launched from the resident detail
            page and the resident directory row action. */}
        <Route path="/reactivate/:residentId" element={<Navigate to="/residents" replace />} />
        <Route path="/backfill/:id" element={<BackfillPlanDetail />} />
        <Route path="/revenue" element={<Revenue />} />
        <Route path="/staff" element={<Staff />} />
        <Route path="/staff/:id" element={<StaffDetail />} />
        <Route path="/staff-import" element={<StaffImport />} />
        <Route path="/scheduling" element={<Scheduling />} />
        <Route path="/scheduling/board" element={<SchedulerV7 />} />
        <Route path="/timelogs" element={<TimeLogs />} />
        <Route path="/timesheets" element={<Timesheets />} />
        <Route path="/timecard-approval" element={<TimecardApproval />} />
        <Route path="/unavailability" element={<Unavailability />} />
        {/* Legacy path from before the rename — three users hold a stored
            "Workforce:pto" grant whose paths still include it, and old links /
            bookmarks exist. Renders the same queue rather than 404ing. */}
        <Route path="/time-off" element={<Unavailability />} />
        <Route path="/contractor-portal" element={<ContractorPortal />} />
        <Route path="/training-dashboard" element={<TrainingDashboard />} />
        <Route path="/attendance-exceptions" element={<AttendanceExceptions />} />
        <Route path="/attendance-alerts" element={<AttendanceAlerts />} />
        <Route path="/staff-data-health" element={<StaffDataHealth />} />
        <Route path="/payroll-dashboard" element={<PayrollDashboard />} />
        <Route path="/contractor-disbursement-export" element={<ContractorDisbursementExport />} />
        <Route path="/payments" element={<Payments />} />
        <Route path="/payout-preview" element={<PayoutPreview />} />
        <Route path="/payout-runs" element={<PayoutRuns />} />
        <Route path="/loans" element={<Loans />} />
        <Route path="/payout-summary" element={<PayoutSummary />} />
        <Route path="/form-1099-report" element={<Form1099Report />} />
        <Route path="/form-1099-filing" element={<Form1099Filing />} />
        <Route path="/transportation-payouts" element={<TransportationPayouts />} />
        <Route path="/placement-payouts" element={<PlacementPayouts />} />
        <Route path="/maintenance-payouts" element={<MaintenancePayouts />} />
        <Route path="/payout-statements" element={<PayoutStatements />} />
        <Route path="/contractors" element={<Contractors />} />
        {/* Executive-only, despite sitting in the Payroll nav group — every row
            carries pay exposure and a bank account last-4 across companies.
            ACH_SETUP_PATHS in src/lib/permissions.js denies anyone whose
            PLATFORM role is not 'admin' (accounting roles included), so Layout
            renders Access Denied and this element never mounts for them. */}
        <Route path="/ach-setup" element={<AchSetupNeeded />} />
        {/* The screen lived at /ach-setup-needed until Sep 2026. Old bookmarks and
            task links still resolve; the alert sweep now writes /ach-setup. */}
        <Route path="/ach-setup-needed" element={<Navigate to="/ach-setup" replace />} />
        {/* Executive-only. Blocked by the same route ACL as every other page —
            ADMIN_PERSONNEL_PATHS in src/lib/permissions.js denies anyone whose
            PLATFORM role is not 'admin', so Layout renders Access Denied and
            this element never mounts (and never queries) for them. */}
        <Route path="/admin-personnel" element={<AdminPersonnel />} />
        <Route path="/lawsuits" element={<Lawsuits />} />
        <Route path="/lawsuits/:id" element={<LawsuitDetail />} />
        <Route path="/permits-projects" element={<PermitsProjects />} />
        <Route path="/permits-projects/:id" element={<PermitDetail />} />
        <Route path="/licensing" element={<Licensing />} />
        <Route path="/licensing/:id" element={<LicensingDetail />} />
        {/* Workforce > Administrator Certificates. Five seats only: canAccess() resolves it from the primary role (ADMIN_CERT_ROLES), and the tables are RLS-gated by is_admin_cert_access(). */}
        <Route path="/administrator-certificates" element={<AdministratorCertificates />} />
        <Route path="/AdminUsers" element={<AdminUsers />} />
        <Route path="/user-management" element={<UserManagement />} />
        <Route path="/RolesPermissions" element={<RolesPermissions />} />
        <Route path="/AdminSettings" element={<AdminSettings />} />
        <Route path="/LLCList" element={<LLCList />} />
        <Route path="/llc-directory" element={<LLCDirectory />} />
        <Route path="/facility-directory" element={<FacilityDirectory />} />
        <Route path="/WorkflowBuilder" element={<WorkflowBuilder />} />
        <Route path="/AccountingIntegrations" element={<AccountingIntegrations />} />
        {/* Retired: /AccountingAuditLog read a non-existent accounting_audit_log
            table and always showed nothing. Send old links/bookmarks to the
            universal audit log (audit_log). */}
        <Route path="/AccountingAuditLog" element={<Navigate to="/audit-log" replace />} />
        <Route path="/accounting-exceptions" element={<AccountingExceptions />} />
        <Route path="/SLAManagement" element={<SLAManagement />} />
        <Route path="/DunningTemplates" element={<DunningTemplates />} />
        <Route
          path="/PendingApprovals"
          element={<ResponsiveContainer mobileView={<MobilePendingApprovals />} desktopView={<PendingApprovals />} />}
        />
        <Route path="/AdminToggle" element={<AdminToggle />} />
        <Route path="/DisclaimerSettings" element={<DisclaimerSettings />} />
        <Route path="/system-health" element={<SystemHealth />} />
        <Route path="/security-dashboard" element={<SecurityDashboard />} />
        <Route path="/security-incidents" element={<SecurityIncidents />} />
        <Route path="/security-alerts" element={<SecurityAlerts />} />
        <Route path="/access-reviews" element={<AccessReviews />} />
        <Route path="/hipaa" element={<Hipaa />} />
        <Route path="/security-policies" element={<SecurityPolicies />} />
        <Route path="/infrastructure-import" element={<InfrastructureImport />} />
        <Route path="/bed-cleanup" element={<BedCleanup />} />
        <Route path="/bed-reset" element={<BedReset />} />
        <Route path="/resident-import" element={<ResidentImport />} />
        <Route path="/billing-profile-import" element={<BillingProfileImport />} />
        <Route path="/duplicate-manager" element={<ResidentDuplicateManager />} />
        <Route path="/resident-photos-import" element={<ResidentPhotosImport />} />
        <Route path="/photo-matcher" element={<ResidentPhotoMatcher />} />
        <Route path="/data-audit" element={<DataAudit />} />
        <Route
          path="/occupancy"
          element={<ResponsiveContainer mobileView={<MobileOccupancy />} desktopView={<Occupancy />} />}
        />
        <Route path="/vacancy-tracker" element={<VacancyTracker />} />
        <Route path="/facility-matching" element={<FacilityMatching />} />
        <Route path="/backfill" element={<BackfillPlanning />} />
        <Route path="/transfers" element={<ResidentTransfers />} />
        <Route path="/transactions" element={<Transactions />} />
        <Route path="/bank-activity" element={<BankActivityHub />} />
        <Route path="/bank-activity/health-check" element={<HealthCheck />} />
        <Route
          path="/expense-coding"
          element={<ResponsiveContainer mobileView={<MobileExpenseCoding />} desktopView={<ExpenseCoding />} />}
        />
        <Route path="/post-payment" element={<MobilePostPayment />} />
        <Route path="/residents/:id/statement" element={<MobileResidentStatement />} />
        <Route path="/coded-transactions" element={<CodedTransactions />} />
        <Route path="/deposit-matching" element={<DepositMatching />} />
        <Route path="/checks-not-in-bank" element={<ChecksNotInBank />} />
        <Route path="/receipts-review" element={<ReceiptsReview />} />
        <Route path="/expense-categories" element={<ExpenseCategoryManagement />} />
        <Route path="/vendor-rules" element={<VendorRulesPage />} />
        <Route path="/check-register" element={<CheckRegister />} />
        <Route path="/vendors" element={<Vendors />} />
        <Route path="/bulk-vendor-setup" element={<BulkVendorSetup />} />
        <Route path="/finance/recurring" element={<RecurringExpenses />} />
        <Route path="/billing-profiles" element={<BillingProfiles />} />
        <Route path="/billing-contacts" element={<BillingContactDirectory />} />
        <Route path="/rates-and-fees" element={<RatesAndFees />} />
        <Route path="/payer-aliases" element={<PayerAliases />} />
        <Route path="/settings/billing-flags" element={<BillingFlagSettings />} />
        <Route path="/settings/income-pathways" element={<IncomePathwaySettings />} />
        <Route path="/settings/collections-cadence" element={<CollectionsCadenceSettings />} />
        <Route path="/billing-profile-audit" element={<BillingProfileAudit />} />
        <Route path="/billing-entity-audit" element={<BillingEntityAudit />} />
        <Route path="/invoice-automation" element={<InvoiceAutomation />} />
        <Route path="/finance-revenue" element={<RevenueLedger />} />
        <Route path="/finance-collections" element={<FinanceCollections />} />
        <Route path="/finance-reports" element={<FinanceReports />} />
        <Route path="/finance-export" element={<FinanceExport />} />
        <Route path="/finance-dashboard" element={<FinanceDashboard />} />
        <Route path="/transaction-reconciliation" element={<TransactionReconciliation />} />
        <Route path="/bank-import" element={<BankImport />} />
        <Route path="/documents" element={<Documents />} />
        <Route path="/reports" element={<ReportCenter />} />
        <Route path="/agent-metrics" element={<PlacementReports />} />
        <Route path="/care-home-reports" element={<CareHomeReports />} />
        <Route path="/my-calendar" element={<OverseerCalendar />} />
        <Route path="/executive-overview" element={<ExecutiveOverview />} />
        <Route path="/compliance-reports" element={<ComplianceReports />} />
        <Route path="/custom-reports" element={<CustomReports />} />
        <Route path="/transfers-report" element={<TransfersReport />} />
        <Route path="/intercompany-transfers-report" element={<IntercompanyTransfersReport />} />
        <Route path="/collector-performance" element={<CollectorPerformance />} />
        <Route path="/collector-report" element={<CollectorReport />} />
        <Route path="/trello-import" element={<TrelloImportParser />} />
        <Route path="/trello-import-wizard" element={<TrelloImportWizard />} />
        <Route path="/trello-file-migration" element={<TrelloFileMigration />} />
        <Route path="/test-data-seed" element={<TestDataSeed />} />
        <Route path="/billing-hierarchy-audit" element={<BillingHierarchyAudit />} />
        <Route path="/bank-accounts" element={<BankAccounts />} />
        <Route path="/bank-connections" element={<BankConnections />} />
        <Route path="/cardholders" element={<CardholdersManagement />} />
        <Route path="/card-checkout" element={<CardCheckout />} />
        <Route path="/submit-receipt/:token" element={<ReceiptSubmission />} />
        <Route path="/profitability" element={<ProfitabilityReport />} />
        <Route path="/finance-alerts" element={<FinanceAlerts />} />
        <Route path="/daily-operations" element={<DailyOperations />} />
        <Route path="/communications" element={<Communications />} />
        <Route path="/team-chat" element={<TeamChat />} />
        <Route path="/telnyx-audio-ivr" element={<TelnyxAudioIvrAdmin />} />
        <Route path="/ivr-system" element={<IvrSystemAdmin />} />
        <Route path="/ivr-setup" element={<IvrSetupWizard />} />
        <Route path="/ivr-test" element={<IvrTestCall />} />
        <Route path="/ivr-webhook" element={<IvrWebhookSetup />} />
        <Route path="/call-recordings" element={<CallRecordingsDashboard />} />
        <Route path="/test-billing-run" element={<TestBillingRun />} />
        <Route path="/billing-portal-queue" element={<PortalSubmissionQueue />} />
        <Route path="/manual-delivery-queue" element={<ManualDeliveryQueue />} />
        <Route path="/crm-documentation" element={<CRMDocumentation />} />
        <Route path="/pcp-override-report" element={<PCPOverrideReport />} />
        <Route path="/resend-webhook-debug" element={<ResendWebhookDebug />} />
        <Route path="/inbound-email-diagnostics" element={<InboundEmailDiagnostics />} />
        <Route path="/email-operations-setup" element={<EmailOperationsSetup />} />
        <Route path="/caregiver-portal" element={<CaregiverPortal />} />
        <Route path="/automations" element={<AutomationsManagement />} />
        <Route path="/ai-developer" element={<AIDeveloper />} />
        <Route path="/admin/impersonation-audit" element={<ImpersonationAudit />} />
        <Route path="/qb-migration" element={<QbMigrationWizard />} />
        <Route path="/migration-follow-ups" element={<MigrationFollowUps />} />
        <Route path="/llc-facility-export" element={<LLCFacilityExport />} />
        <Route path="/purge-test-resident" element={<PurgeTestResident />} />
        <Route path="/export-download" element={<ExportDownload />} />
        <Route path="/intercompany-transfers" element={<IntercompanyTransfers />} />
        <Route path="/mastercare-outstanding" element={<MastercareOutstandingReport />} />
        <Route path="/reports/pni-outstanding" element={<PniOutstandingReport />} />
        <Route path="/reports/birthdays" element={<WeeklyBirthdayReport />} />
        <Route path="/weekly-insurance-check" element={<WeeklyInsuranceCheck />} />
        <Route path="/check-deposits" element={<CheckDeposits />} />
        <Route path="/civil-penalties" element={<CivilPenalties />} />
        <Route path="/office-files" element={<OfficeFiles />} />
        <Route path="/dropbox-import" element={<DropboxImport />} />
        <Route path="/settings/recurring-tasks" element={<RecurringTaskSettings />} />
        <Route path="/outside-placements" element={<OutsidePlacements />} />
        <Route path="/reports/pni-unlinked-matches" element={<PniUnlinkedMatches />} />
        <Route path="/cash-not-deposited" element={<CashNotDepositedReport />} />
        <Route path="/custom-rates" element={<CustomRatesReport />} />
        <Route path="/audit-log" element={<AuditLog />} />
        <Route path="/support" element={<Support />} />
        <Route path="/support/:ticketId" element={<Support />} />
      </Route>
      <Route path="*" element={<PageNotFound />} />
    </Routes>
  );
}
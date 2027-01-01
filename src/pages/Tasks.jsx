import { listAll, filterAll } from "@/lib/paginatedFetch";
import React, { useCallback, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import PhoneNotificationsCard from "@/components/calendar/PhoneNotificationsCard";
import { seesAllTasks, canSeeTask, isOwnTask, isCreatedByMe } from "@/lib/taskVisibility";
import { useSearchParams, Link } from "react-router-dom";
import { format } from "date-fns";
import {
  Plus, Paperclip, Send, CheckCircle2, Undo2, Clock, AlertTriangle,
  Inbox, ListChecks, Loader2, MessageSquare, Pencil, X, Link2, Ban, Trash2,
  ArrowUpCircle, RotateCcw, HelpCircle, CalendarClock,
  User, Home, Check, ChevronsUpDown,
  UserCheck, ShieldCheck, ThumbsDown, Bot, Bug,
  Eye, Shuffle, Building2, ClipboardCheck, Wrench,
} from "lucide-react";
import { maintenanceTabUrl, repairReviewUrl } from "@/lib/repairReviewLink";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useIsRepairTask } from "@/hooks/useIsRepairTask";
import { RequestRoutingPanel } from "@/components/overseer/VendorRouting";
import { canSeeRepairQueue } from "@/lib/overseerAccess";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { BLOCK_OUTSIDE_CLOSE, useDiscardGuard } from "@/components/common/DiscardGuard";
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/PageHeader";
import { useToast } from "@/components/ui/use-toast";
import {
  displayRoleFor, canEditTask, canCancelTask, canDeleteTask, canReopenTask, canEscalateTask,
  canAccess, canManageCoverage, canActOnApproval, canDecideApproval,
  canAccessAchSetup, ACH_SETUP_PATH, canReassignTask, canViewLawsuits,
} from "@/lib/permissions";
import { makeUserVisibility } from "@/lib/userVisibility";
import { isLegalTask, withLegalTaskVisibility, inSharedLegalQueue, legalCaseHref } from "@/lib/legalTasks";
import { makeLegalAuthorLabel } from "@/lib/legalCases";
import { canViewPermitsProjects, canSeePersonInPicker } from "@/lib/permissions";
import { isPermitTask, withPermitTaskVisibility, inSharedPermitQueue, permitItemHref } from "@/lib/sharedExecTasks";
import PermitTaskDialog from "@/components/permits/PermitTaskDialog";
import { canViewLicensing } from "@/lib/permissions";
import { canViewBirthdayReport, BIRTHDAY_REPORT_PATH } from "@/lib/permissions";
import { canUseCheckDeposits, CHECK_DEPOSITS_PATH, canPayCivilPenalties, CIVIL_PENALTIES_PATH } from "@/lib/permissions";
import { weekForTaskDueDate } from "@/lib/weeklyBirthdays";
import { isLicensingTask, withLicensingTaskVisibility, inSharedLicensingQueue, licensingItemHref, canMarkLicensingTaskDone } from "@/lib/licensingTasks";
import { markDatedTaskDone } from "@/lib/licensingItemsData";
import LicensingTaskDialog from "@/components/licensing/LicensingTaskDialog";
import { uploadTaskAttachment, attachFilesToCreatedTask } from "@/lib/taskAttachmentUpload";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { resolveStorageUrl } from "@/lib/storageUrls";
import {
  createTaskAlert,
  resolveTaskAlerts,
  writeTaskEvent,
  TASK_ALERT_TYPES,
} from "@/lib/taskAlerts";
import { sendTaskAlertEmail } from "@/lib/taskAlertEmails";
import { notifyExecutivesOfApproval } from "@/lib/approvalNotifyApi";
import { formatFacilityDisplayName } from "@/lib/facilityNames";
import { isInactiveResident } from "@/lib/residentStatus";
import { currentFacilityIdForResident } from "@/lib/residentPlacement";
import {
  PRIORITY_BADGE,
  STATUS_BADGE,
  STATUS_LABEL,
  statusLabelFor,
  residentDisplayName,
} from "@/lib/taskDisplay";
import { pickableFacilities } from "@/lib/facilityPicker";
import {
  postTaskComment,
  editTaskComment,
  markTaskCommentsViewed,
  canEditComment,
} from "@/lib/taskComments";
import { todayLA } from "@/lib/dateLA";
import { walkthroughPurchaseSeed } from "@/lib/purchaseApprovalLink";
import {
  CLEAR_SNOOZE,
  filterSnoozed,
  isSnoozed,
  snoozedCount,
  formatSnoozeDate,
} from "@/lib/taskSnooze";
import SnoozeMenu, { SnoozedBadge } from "@/components/tasks/SnoozeMenu";
import AuthRenewalPanel from "@/components/tasks/AuthRenewalPanel";
import LapsePausePanel, { isLapsePauseTask } from "@/components/tasks/LapsePausePanel";
import {
  billingAuthorizationHref,
  isAuthRenewalTask,
} from "@/lib/authRenewalTasks";
import {
  activeCoverageFor,
  coveredUserIds,
  coveringDetail,
  coveringFromDetail,
  detailWithoutCovering,
  formatCoverageDate,
  mergeDetail,
} from "@/lib/coverage";
import CoveragePanel from "@/components/tasks/CoveragePanel";
import PhoneCollapse from "@/components/mobile/PhoneCollapse";
import GroupedTaskQueue from "@/components/tasks/GroupedTaskQueue";
import { finishedForQueue } from "@/lib/taskQueueGrouping";
import { supabase } from "@/lib/supabaseClient";
import { listApproverOptions, mergeApproverOptions } from "@/lib/approverOptionsApi";
import { getMaintenanceRequestOwner, MAINTENANCE_NO_OWNER_MESSAGE } from "@/lib/maintenanceRequestApi";
import ExtensionRequestPanel, { useMyExtensionRequests } from "@/components/tasks/ExtensionRequestPanel";
import ExtensionInboxCard from "@/components/tasks/ExtensionInboxCard";
import { filterTasksByHome, homeFilterOptions, HOME_FILTER_ALL } from "@/lib/taskHomeFilter";
import { isFilterTask, filterOutcomeArg, filterOutcomeLabel, FILTER_OUTCOMES } from "@/lib/filterTask";
import { canAskForExtension, pendingRequestOf } from "@/lib/taskExtensions";
import { decideExtensionRequest } from "@/lib/taskExtensionsApi";
import {
  TASK_TYPE_APPROVAL,
  APPROVAL_CATEGORY_GROUPS,
  APPROVAL_RECURRENCES,
  DEFAULT_RECURRENCE,
  approvalCategoryLabel,
  isExtensionApproval,
  duplicateReimbursements,
  recurrenceLabel,
  isApprovalRequest,
  parseApprovalAmount,
  approvalAmountRequired,
  formatApprovalAmount,
  formatApprovalAsk,
  isRateIncrease,
  RATE_UNITS,
  DEFAULT_RATE_UNIT,
  rateUnitLabel,
  approvalFormValid,
  approvalAgeDays,
  // Aliased: the page-level memo below is itself called `approverOptions`
  // (it is what the picker renders), so the helper keeps a distinct name.
  approverOptions as approverTierOptions,
  approvalRecipients,
  approvalNotifyOutcome,
  claimApprovalDecision,
  canCloseFromAssigneeSeat,
  selfClosesOnSubmit,
  REIMBURSEMENT_CATEGORY,
} from "@/lib/taskApprovals";
import { askApprovalQuestion, isQuestionPending } from "@/lib/approvalQuestions";
import {
  canViewMoneyApprovals, isMoneyApprovalForReader, approvalHistoryRows, regardingPayload, dayPayFormError, extraPayRows,
} from "@/lib/approvalHistory";
import ApprovalHistory, { DayPayStatus, ApprovalAboutLine, useApprovalStaffNames } from "@/components/tasks/ApprovalHistory";
import ApprovalRegardingFields from "@/components/tasks/ApprovalRegardingFields";
import {
  TASK_TYPE_TASK,
  TASK_TYPE_ERROR_FOUND,
  TASK_TYPE_MAINTENANCE,
  TASK_TYPE_OPTIONS,
  TASK_TYPE_FILTER_OPTIONS,
  isErrorFound,
  isInsuranceVerification,
  taskTypeBucket,
} from "@/lib/taskTypes";
import {
  needsAcknowledgment,
  isAcknowledged,
  isUnacknowledged,
  canAcknowledge,
  acknowledgePatch,
  ACK_FILTER_ALL,
  ACK_FILTER_OPTIONS,
  ackFilterMatches,
} from "@/lib/taskAcknowledge";
import {
  DEPARTMENTS,
  departmentAssigneeValue,
  parseDepartmentValue,
  departmentLabel,
  departmentByKey,
  configMapFromRows,
  resolveDepartmentAssignee,
  resolveDepartmentRecipients,
  DEPARTMENT_TASK_SOURCE,
  departmentFallbackDetail,
  taskRoutingHealth,
  taskRoutingIssueMessage,
} from "@/lib/taskDepartments";
import {
  REASSIGN_STATUS_REASSIGNED,
  REASSIGN_STATUS_DECLINED,
  pendingRequestFor,
  pendingRequests,
  canRequestReassignment,
  reassignmentRecipients,
  newRequestRow,
  claimReassignmentDecision,
  reassignRecurringCopy,
} from "@/lib/taskReassignment";
import { isRecurringTask, RECURRING_DELETE_REFUSED } from "@/lib/recurringTasks";
import { isWalkthroughItemTask } from "@/lib/walkthroughTaskCancel";
import { cancelWalkthroughTask } from "@/lib/walkthroughTaskCancelApi";
import { canOverseerDeleteTask } from "@/lib/overseerTaskDelete";
import { taskCloseHint, reviewerLine } from "@/lib/taskCloseHint";
import {
  VERIFICATION_OUTCOMES,
  VERIFICATION_OUTCOME_ACTIVE,
  outcomeLabel,
  periodOf,
  periodLabel,
  canRecordOutcome,
  recordOutcomePatch,
  verificationRollup,
  verificationPeriods,
} from "@/lib/insuranceVerification";
import {
  OPERATIONS_ROLE,
  errorFoundRecipients,
  rolesForFromAssignments,
  operationsRoutingHealth,
  operationsRoutingMessage,
  canCloseErrorFound,
  errorFoundByMonth,
  errorFoundByPerson,
  errorFoundClass,
  ERROR_STAGE_LABELS,
  monthLabel,
  errorMadeByValue,
  errorMadeByDisplay,
  errorMadeByConfirmPatch,
  errorMadeByEditPatch,
} from "@/lib/taskErrorFound";
import {
  ERROR_REVIEW_CONFIRMED,
  ERROR_REVIEW_NOT_AN_ERROR,
  ERROR_REVIEW_NEEDS_REVIEW,
  ERROR_TYPE_OPTIONS,
  errorReviewOutcome,
  errorReviewOutcomeLabel,
  errorReviewOutcomePatch,
  isErrorReviewEventDetail,
  errorTypeValue,
  errorTypeLabel,
  canEditErrorType,
  errorTypeEditPatch,
} from "@/lib/taskErrorReview";
import AttachmentPicker from "@/components/support/AttachmentPicker";
import MaintenanceProofPanel from "@/components/overseer/MaintenanceProofPanel";
import WalkthroughTaskPhotos from "@/components/tasks/WalkthroughTaskPhotos";
import { TASK_ATTACHMENT_ACCEPT, taskAttachmentProblem } from "@/lib/taskAttachments";
import ConfirmCorrectionDialog from "@/components/tasks/ConfirmCorrectionDialog";
import TaskAttachmentLink from "@/components/tasks/TaskAttachmentLink";
import PlacementApprovalTaskPanel from "@/components/tasks/PlacementApprovalTaskPanel";
import {
  CORRECTION_NEEDED_LABEL,
  ALREADY_DECIDED_MESSAGE,
  SUBMIT_THANKS_TITLE,
  isCorrectionNeededTask,
  routingReasonMessage,
  copyAttachmentsForCorrection,
  confirmCorrection,
  decideNotAnError,
  notifyFixerOfCorrection,
} from "@/lib/possibleCorrection";

const todayStr = () => format(new Date(), "yyyy-MM-dd");
const isOverdue = (t) =>
  t.due_date && ["pending", "rework"].includes(t.status) && t.due_date < todayStr();

// How far back the "Recently decided" section on My Queue looks.
const RECENTLY_DECIDED_DAYS = 14;

// When an approval request was decided, in epoch ms, or null if unparseable.
// Approve stamps closed_at; decline sends the task back to 'rework' WITHOUT a
// closed_at (repo convention — closed_at is only for 'approved'/'cancelled'), so
// fall back to reviewed_at, which the decline path always sets.
const decisionTimeMs = (t) => {
  const raw = t.closed_at || t.reviewed_at;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
};

const displayName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

// A picker list PLUS the person already stored on the record (looked up in
// userMap), so an existing value never blanks out of its own dropdown.
const withCurrentUser = (users, userMap, id) => {
  const list = [...(users || [])];
  if (id && userMap?.[id] && !list.some((u) => u.id === id)) list.push(userMap[id]);
  return list;
};

// ── Linked resident / home name resolution ──────────────────────────────────
// Task cards, the All Tasks table and the detail dialog all render the task's
// optional resident_id / facility_id as chips. Rather than thread two lookup
// maps through every card component, the page publishes the resolvers once and
// the chips read them from here.
const TaskLinkNames = React.createContext({
  residentNameFor: () => null,
  facilityNameFor: () => null,
  // Whether THIS viewer may open the linked record. /tasks is open to every
  // role, but /residents/:id and /facilities/:id are not (a caregiver's nav
  // allow-list is just "/"), so a chip only links where the click would land.
  canOpenResident: false,
  canOpenFacility: false,
});

// NAMING RULE: a home is ALWAYS shown by its name ("Golden Residence") — never
// the UI-only "#NN" prefix, never the owning LLC code. formatFacilityDisplayName
// is the shared stripper used by the invoice/statement code.
const facilityLabel = (facility) => formatFacilityDisplayName(facility?.name) || "";

// Where a resident lives RIGHT NOW. Assignment → Bed → Room → Facility is the
// only source of truth for placement (CLAUDE.md §3.1) — never
// Resident.assigned_facility_id, which is a denormalized convenience copy.
// Returns a resolver (resident_id → facility_id | null).
//
// `enabled` keeps the three reads off the initial page load: only the create /
// edit task forms auto-fill a home, so the chain is fetched when one can be
// open. All three query keys are shared with the residents / facilities pages,
// so in practice the data usually comes straight from cache.
function useCurrentFacilityResolver(enabled) {
  const { data: activeAssignments = [] } = useQuery({
    queryKey: ["active-assignments"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }),
    enabled: !!enabled,
    staleTime: 60000,
  });
  const { data: beds = [] } = useQuery({
    queryKey: ["all-beds"],
    queryFn: () => base44.entities.Bed.list(),
    enabled: !!enabled,
    staleTime: 60000,
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["all-rooms"],
    queryFn: () => base44.entities.Room.list(),
    enabled: !!enabled,
    staleTime: 60000,
  });

  const bedMap = useMemo(() => Object.fromEntries((beds || []).map((b) => [b.id, b])), [beds]);
  const roomMap = useMemo(() => Object.fromEntries((rooms || []).map((r) => [r.id, r])), [rooms]);

  return useCallback(
    (residentId) =>
      currentFacilityIdForResident(residentId, {
        activeAssignments: activeAssignments || [],
        bedMap,
        roomMap,
      }),
    [activeAssignments, bedMap, roomMap],
  );
}

export default function Tasks() {
  // `functionalRole` is the EFFECTIVE identity's role — same identity as `user`,
  // which is who every mutation on this page records as the actor. Edit / cancel
  // / delete standing is resolved from it via canEditTask / canDeleteTask.
  // `actualUser` is the REAL seat (never the impersonated one) and gates the
  // exec-only Coverage tab — same signal the server's is_exec() uses.
  const {
    user, functionalRole, actualUser, additionalRoles = [], tabAccess = [], isReadOnly,
  } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const focusTaskId = searchParams.get("task");
  // ?new=1&resident=<id> — the "New task for this resident" button on the
  // resident detail page. Read ONCE at mount into `createSeed` below, so the
  // params can be stripped from the URL straight away without the dialog
  // losing its seed.
  const [urlHandoff] = useState(() => ({
    openCreate: searchParams.get("new") === "1",
    residentId: searchParams.get("resident") || "",
    // A repair's "Ask for purchase approval" button arrives with ?new=1&approval=1&category=repair&home=<number>&title=...
    approval: searchParams.get("approval") === "1",
    category: searchParams.get("category") || "",
    homeNumber: searchParams.get("home") || "",
    title: (searchParams.get("title") || "").slice(0, 200),
    // A walkthrough "Ask to buy" link also carries ?details=...&from=walkthrough (src/lib/purchaseApprovalLink.js).
    walkthrough: walkthroughPurchaseSeed({ from: searchParams.get("from"), details: searchParams.get("details"), todayYmd: todayLA() }),
  }));

  const [tab, setTab] = useState(focusTaskId ? "all" : "queue");
  const [createOpen, setCreateOpen] = useState(urlHandoff.openCreate);
  // What the NEXT opening of the create dialog is seeded with. The deep link
  // seeds a resident; the plain "New Task" button clears it back to null, so a
  // resident arrived at from one deep link never sticks to later new tasks.
  const [createSeed, setCreateSeed] = useState(
    urlHandoff.openCreate && urlHandoff.approval
      ? {
          resident_id: urlHandoff.residentId,
          task_type: TASK_TYPE_APPROVAL,
          approval_category: urlHandoff.category,
          home_number: urlHandoff.homeNumber,
          title: urlHandoff.title,
          ...urlHandoff.walkthrough,
        }
      : urlHandoff.openCreate && urlHandoff.residentId
        ? { resident_id: urlHandoff.residentId }
        : null,
  );
  const openCreateDialog = (seed = null) => {
    setCreateSeed(seed);
    setCreateOpen(true);
  };
  // Consume the hand-off params. Everything they carried is already in state,
  // and leaving ?new=1 in the URL would re-open the dialog on a refresh.
  React.useEffect(() => {
    if (!urlHandoff.openCreate && !urlHandoff.residentId) return;
    const next = new URLSearchParams(searchParams);
    next.delete("new");
    next.delete("resident");
    next.delete("approval");
    next.delete("category");
    next.delete("home");
    next.delete("title");
    next.delete("details");
    next.delete("from");
    setSearchParams(next, { replace: true });
    // Mount-only on purpose: re-running on every searchParams change would
    // fight any other navigation that legitimately sets these.
  }, []);
  // Which task's detail/timeline dialog is open. A ?task=<id> deep link (from a
  // task alert email, e.g. the "Approved"/"Declined" alert) opens it straight
  // away.
  const [detailTaskId, setDetailTaskId] = useState(focusTaskId || null);
  // Keep the open dialog in sync with the ?task param. useState above only reads
  // it at MOUNT, so an alert clicked while the Tasks page is already open (a
  // client-side nav that swaps only the query string, no remount) would
  // otherwise change the URL without opening anything. This effect focuses the
  // task whenever the param appears or changes; the close handler on the dialog
  // strips the param so it can't immediately re-open.
  React.useEffect(() => {
    if (focusTaskId) setDetailTaskId(focusTaskId);
  }, [focusTaskId]);
  // Snoozed tasks are hidden from every list on this page until this is on.
  // One switch for the whole page, so a task cannot be visible on one tab and
  // invisible on the next.
  const [showSnoozed, setShowSnoozed] = useState(false);
  // One home at a time across every list on this page (an overseer works one home at a time).
  const [homeFilter, setHomeFilter] = useState(HOME_FILTER_ALL);

  // ── Data ────────────────────────────────────────────────────────────────
  const { data: fetchedTasks = [], isLoading: tasksLoading } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const rows = await listAll("Task", "-created_at");
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 5000,
  });

  // Licensing review tasks (task_type 'licensing_item') follow the Licensing
  // rule (canViewLicensing: executive_director, app_manager, home_director),
  // applied first, against the EFFECTIVE ("Viewing as") identity. RLS
  // (is_licensing_access) already withholds them from the real login. See
  // src/lib/licensingTasks.js.
  const canSeeLicensing = canViewLicensing(functionalRole);
  const loadedTasks = useMemo(() => withLicensingTaskVisibility(fetchedTasks, canSeeLicensing), [fetchedTasks, canSeeLicensing]);

  // Permit review tasks (task_type 'permit_item') follow the Permits & Projects
  // rule (canViewPermitsProjects), applied ONCE here against the EFFECTIVE
  // ("Viewing as") identity, before anything else reads the list. RLS
  // (is_exec_projects_access) already withholds them from the real login. See
  // src/lib/sharedExecTasks.js.
  const canSeePermits = canViewPermitsProjects(functionalRole);
  const allTasks = useMemo(() => withPermitTaskVisibility(loadedTasks, canSeePermits), [loadedTasks, canSeePermits]);

  const { data: activeUsers = [] } = useQuery({
    queryKey: ["active-users"],
    queryFn: async () => {
      const rows = await base44.entities.User.filter({ is_active: true });
      return Array.isArray(rows) ? rows : [];
    },
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: async () => {
      const rows = await base44.entities.FunctionalAssignment.list();
      return Array.isArray(rows) ? rows : [];
    },
  });

  // Per-task cycle-time metrics (read-only view) — drives the All Tasks
  // per-person rollups. Best-effort: pre-migration the view doesn't exist yet,
  // so a failure just yields an empty rollup rather than breaking the page.
  const { data: metrics = [] } = useQuery({
    queryKey: ["task-metrics"],
    queryFn: async () => {
      try {
        // Paginated: v_task_metrics holds every task (2,398 on 2026-12-30) and a bare
        // list() stops silently at 1,000, which made the per-person "Tasks" count too
        // small. Sorted by task_id (the view has no `id` column) so pages are stable.
        const rows = await listAll("VTaskMetrics", "task_id");
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    staleTime: 5000,
  });

  // Residents + homes back the "Related resident" / "Related home" pickers, the
  // chips on every card, and the All Tasks resident column + filter. Both use
  // the same react-query keys as the residents pages, so the lists are shared
  // from cache rather than re-fetched.
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: async () => {
      const rows = await base44.entities.Resident.list("-created_date");
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 60000,
  });

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: async () => {
      const rows = await base44.entities.Facility.list();
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 60000,
  });

  // Coverage windows ("work X's queue while X is out"). Read by EVERY user — RLS
  // allows select to any authenticated seat — because the page has to resolve
  // "who is covering for whom" to render the banner and the covering marks.
  // Best-effort: pre-migration the table doesn't exist yet, so a failure yields
  // no coverage rather than breaking the page.
  const { data: coverageRows = [] } = useQuery({
    queryKey: ["user-coverage"],
    queryFn: async () => {
      try {
        const rows = await base44.entities.UserCoverage.list("-starts_on", 500);
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    staleTime: 30000,
  });

  // Task routing config (department default assignees + the insurance
  // verification default), read straight from app_config — the same rows the
  // Admin Users → Task routing card edits. Best-effort: a failure reads as
  // "nothing configured", which the routing code treats as the fallback case
  // and says so, rather than breaking the page.
  const { data: appConfigRows = [] } = useQuery({
    queryKey: ["app-config"],
    queryFn: async () => {
      try {
        const rows = await base44.entities.AppConfig.list();
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    staleTime: 30000,
  });

  // Reassignment requests. Read by EVERY user: the assignee needs to see
  // "requested, awaiting Operations" on their own card, and Operations needs
  // the whole open list. Best-effort pre-migration, like coverage above.
  const { data: reassignRequests = [] } = useQuery({
    queryKey: ["task-reassignment-requests"],
    queryFn: async () => {
      try {
        const rows = await base44.entities.TaskReassignmentRequest.list("-requested_at", 500);
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    staleTime: 5000,
  });

  const userMap = useMemo(
    () => Object.fromEntries(activeUsers.map((u) => [u.id, u])),
    [activeUsers],
  );
  // Name resolution is keyed off the UNFILTERED lists so a task linked to a
  // since-discharged resident still resolves to their name (attribution is
  // never hidden) — only the PICKERS narrow to who can be newly linked.
  const residentMap = useMemo(
    () => Object.fromEntries(residents.map((r) => [r.id, r])),
    [residents],
  );
  const facilityMap = useMemo(
    () => Object.fromEntries(facilities.map((f) => [f.id, f])),
    [facilities],
  );
  const residentNameFor = useCallback(
    (id) => (id && residentMap[id] ? residentDisplayName(residentMap[id]) : null),
    [residentMap],
  );
  const facilityNameFor = useCallback(
    (id) => (id && facilityMap[id] ? facilityLabel(facilityMap[id]) : null),
    [facilityMap],
  );
  // A chip is a label for a viewer who can't reach the record, and a link for
  // one who can — the same shape SourceChip already uses for an entity with no
  // route. Both routes are role-gated; /tasks itself is not.
  const canOpenResident = canAccess(functionalRole, user?.role, "/residents/:id", additionalRoles, tabAccess);
  const canOpenFacility = canAccess(functionalRole, user?.role, "/facilities/:id", additionalRoles, tabAccess);
  const linkNames = useMemo(
    () => ({ residentNameFor, facilityNameFor, canOpenResident, canOpenFacility }),
    [residentNameFor, facilityNameFor, canOpenResident, canOpenFacility],
  );
  // Only the create / edit forms need the placement chain, so the three reads
  // it takes are paid for when a task dialog can actually be open.
  const facilityForResident = useCurrentFacilityResolver(createOpen || !!detailTaskId);

  // task_id -> days_since_activity, from the v_task_metrics view (derived in
  // Postgres in Pacific time — see the migration). Drives the "no update in N
  // days" silence marker. Empty pre-migration → no marker shown (graceful).
  const daysSinceActivityByTask = useMemo(() => {
    const m = {};
    for (const row of metrics) {
      if (row?.task_id != null && row.days_since_activity != null) {
        m[row.task_id] = Number(row.days_since_activity);
      }
    }
    return m;
  }, [metrics]);
  // Role-based visibility, keyed off functional_assignment (case-insensitive
  // email join). `isSystemUser` hides the app builder (app_manager) and IT
  // (it_department) from operator-facing lists; `isAssignable` additionally
  // drops caregivers (real staff, but not back-office task assignees/reviewers).
  const vis = useMemo(() => makeUserVisibility(assignments), [assignments]);
  // System users (app_manager / it_department) never appear in operator-facing
  // Tasks UI, including the All Tasks assignee FILTER dropdown. `userMap` /
  // `nameFor` stay built off the UNFILTERED `activeUsers` so their past actions
  // still resolve by name on existing tasks (attribution is never hidden).
  const visibleUsers = useMemo(() => vis.visibleUsers(activeUsers), [vis, activeUsers]);
  // Users offered in the "Assign to" / "Reviewer" dropdowns: active, not opted
  // out via exclude_from_task_assignment, AND role-assignable (excludes system
  // roles + caregivers). (Pre-migration the exclude column is undefined, so that
  // clause is a no-op until the migration is applied.)
  const assignableUsers = useMemo(
    () => activeUsers.filter((u) => !u.exclude_from_task_assignment && vis.isAssignable(u) && canSeePersonInPicker(functionalRole, u.id)),
    [activeUsers, vis, functionalRole],
  );
  // Who may be NAMED as the approver on a request — the PICKER tier
  // (executive_director + home_director), off the UNFILTERED active list and the
  // RAW role resolver. Deliberately not `assignableUsers`: that set is filtered
  // for TASK ASSIGNMENT (it drops caregivers and anyone with
  // exclude_from_task_assignment), so reusing it would silently disagree with
  // the list approvalRecipients validates a named approver against — a Home
  // Director opted out of task assignment is still a valid approver. Computed
  // once here and threaded down so the picker and the routing can never drift.
  // The same tier read on the server (task_approver_options): an overseer cannot read other logins' role rows, so without it
  // her picker had nobody but "Any executive". Falls back to the page's own join while the function is not there yet.
  const { data: approverTierRows = null } = useQuery({
    queryKey: ["task-approver-options"],
    queryFn: listApproverOptions,
    staleTime: 5 * 60 * 1000,
  });
  const approverOptions = useMemo(
    () => mergeApproverOptions(activeUsers, approverTierRows, approverTierOptions(activeUsers, vis.roleFor)),
    [activeUsers, vis, approverTierRows],
  );
  // task.approval_rate_unit exists? (migration 20261230053500). Written only once it does.
  const { data: rateUnitReady = false } = useQuery({
    queryKey: ["task-has-approval-rate-unit"],
    queryFn: async () => {
      const { error } = await supabase.from("task").select("approval_rate_unit").limit(1);
      return !error;
    },
    staleTime: Infinity,
  });
  // EVERY role a user holds — primary (vis.roleFor) plus
  // functional_assignment.additional_roles — for routing that keys on a role
  // TOKEN rather than a primary role. The Error Found flow routes to whoever
  // holds OPERATIONS_ROLE in either place (src/lib/taskErrorFound.js); the
  // additional_roles list is the same one the Admin Users page edits and
  // AuthContext resolves for the signed-in user.
  const rolesForRouting = useMemo(() => rolesForFromAssignments(assignments), [assignments]);
  // May the signed-in user CLOSE an Error Found report? Operations seat or the
  // platform owner — never the exec tier at large. Gates the Errors tab, the
  // close controls and the close mutation itself.
  const mayCloseErrors = canCloseErrorFound(functionalRole, additionalRoles);
  // Are the review-outcome / type columns there yet? The frontend can go live
  // (and every deploy preview runs) before the migration that adds them
  // (CLAUDE.md §11), and PostgREST refuses a write naming a column it does not
  // know — so the Type dropdown and the review panel stay hidden, and neither
  // column is written, until a probe select on all four succeeds.
  const { data: errorReviewReady = false } = useQuery({
    queryKey: ["task-has-error-review-columns"],
    queryFn: async () => {
      const { error } = await supabase
        .from("task")
        .select("error_type, error_review_outcome, error_review_decided_by, error_review_decided_at")
        .limit(1);
      return !error;
    },
    staleTime: Infinity,
  });
  // Is the Operations seat configured — exactly one active holder of the
  // routing token? Anything else is surfaced as a banner below (to the people
  // who can fix it) and on System Health, not just as an event row.
  const routingHealth = useMemo(
    () => operationsRoutingHealth(activeUsers, rolesForRouting),
    [activeUsers, rolesForRouting],
  );
  const routingWarning = operationsRoutingMessage(routingHealth, (u) => displayName(u));
  // Who sees the routing banner: whoever can fix it (platform admins, via
  // Admin Users) and whoever works the reports (the closers).
  const seesRoutingWarning = !!routingWarning && (actualUser?.role === "admin" || mayCloseErrors);
  // May the signed-in user CHANGE assigned_to — reassign on request, redirect a
  // department task, or pick a new assignee in Edit? Executive tier or the
  // operations token, nobody else (canReassignTask, src/lib/permissions.js).
  const mayReassign = canReassignTask(functionalRole, additionalRoles);
  // Department default assignees + the insurance default, as a key → email
  // map, and their health. A department whose seat is unset or inactive is
  // never dropped: the task goes to the platform owner and this warns, same
  // as Error Found routing.
  const departmentConfig = useMemo(() => configMapFromRows(appConfigRows), [appConfigRows]);
  const routingRows = useMemo(
    () => taskRoutingHealth({ config: departmentConfig, users: activeUsers }),
    [departmentConfig, activeUsers],
  );
  const routingRowIssues = useMemo(() => routingRows.filter((r) => r.status !== "ok"), [routingRows]);
  const seesTaskRoutingWarning =
    routingRowIssues.length > 0 && (actualUser?.role === "admin" || mayReassign);
  // Where a department task would land RIGHT NOW — read by the create form's
  // hint and by createMutation, so the person sees exactly who will get it.
  const departmentPreview = useCallback(
    (departmentKey) => {
      // EVERY active holder of the department's role gets a shared copy; the
      // old single default assignee is only the fallback when nobody holds it.
      const recipients = resolveDepartmentRecipients({
        departmentKey,
        config: departmentConfig,
        users: activeUsers,
        rolesFor: rolesForRouting,
      });
      if (recipients.length > 0) {
        return { user: recipients[0], recipients, fallback: false, reason: null, configuredEmail: null };
      }
      return {
        ...resolveDepartmentAssignee({
          departmentKey,
          config: departmentConfig,
          users: activeUsers,
          rolesFor: rolesForRouting,
        }),
        recipients: [],
      };
    },
    [departmentConfig, activeUsers, rolesForRouting],
  );
  // The open reassignment requests, oldest first — the Operations queue.
  const openReassignRequests = useMemo(() => pendingRequests(reassignRequests), [reassignRequests]);
  // Task attribution shows a SPECIFIC user's role, so the per-user
  // display-only label override applies. `activeUsers` are user_profile rows
  // (the adapter selects *), so the override rides along on the existing read —
  // no extra query. Display only; `vis.roleFor` still returns the canonical
  // role and every gate keeps reading that.
  const roleFor = (u) => {
    const r = u ? vis.roleFor(u) : null;
    if (!r) return "No role";
    return displayRoleFor(r, u?.display_role_label) || "No role";
  };
  const nameFor = (id) => displayName(userMap[id]);

  // ── Coverage ──────────────────────────────────────────────────────────────
  // The windows naming ME as the backup today, and the set of people whose
  // queue I may therefore work. Membership in `coveredIds` is the ONLY thing
  // that widens My Queue / Review Inbox beyond my own tasks.
  const today = todayLA();
  const myCoverage = useMemo(
    () => activeCoverageFor(coverageRows, user?.id, today),
    [coverageRows, user?.id, today],
  );
  const coveredIds = useMemo(
    () => coveredUserIds(coverageRows, user?.id, today),
    [coverageRows, user?.id, today],
  );

  // ── Visibility ────────────────────────────────────────────────────────────
  // Mirror the database's can_see_task() RLS client-side against the EFFECTIVE
  // "Viewing as" identity. RLS keys on the REAL login, so without this an exec
  // viewing as someone else would still be handed their own tasks. Filter the
  // loaded list ONCE here so every tab (My Queue, Review Inbox, All Tasks,
  // Insurance, Reassignments, …) reads the same visible set. See taskVisibility.js.
  const canSeeAllTasks = seesAllTasks({ user, functionalRole, additionalRoles });
  // Lawsuit review tasks (task_type 'legal_case') follow the Lawsuits rule, not
  // seesAllTasks: only canViewLawsuits seats (executive_director / app_manager)
  // ever see one — a home_director sees every other task but never these. RLS
  // already withholds them from the real login; this re-applies the rule to the
  // "Viewing as" identity. See src/lib/legalTasks.js.
  const canSeeLawsuits = canViewLawsuits(functionalRole);
  // Accountant seats (accounting_manager, primary or additional) also READ every
  // money approval request, the twin of the database's task_select branch
  // (can_view_money_approvals). Read only: they still cannot decide or edit one.
  const moneyApprovalReader = canViewMoneyApprovals({ functionalRole, additionalRoles });
  const tasks = useMemo(() => {
    const base = withLegalTaskVisibility(allTasks, canSeeLawsuits);
    return canSeeAllTasks
      ? base
      : base.filter((t) => canSeeTask(t, user?.id, coveredIds) || isMoneyApprovalForReader(t, moneyApprovalReader));
  }, [allTasks, canSeeAllTasks, canSeeLawsuits, user?.id, coveredIds, moneyApprovalReader]);
  // Author names on lawsuit tasks ONLY: a system-role author renders as
  // "CRM Admin" (the Lawsuits label rule). Every other task keeps nameFor.
  const legalNameFor = useMemo(() => makeLegalAuthorLabel(userMap, assignments), [userMap, assignments]);
  // The SCREEN set for the general lists (All Tasks, Insurance, per-month
  // errors): only the person's OWN work. `tasks` above stays wider so Review
  // Inbox, Approvals, and the detail-dialog lookup still have their rows; these
  // lists narrow to isOwnTask so a regular staffer never sees a task just
  // because they created it, review it, or were named its approver. Execs
  // (seesAllTasks) get the full list unchanged.
  const ownTasks = useMemo(
    () => filterTasksByHome(canSeeAllTasks
      ? tasks
      : tasks.filter((t) => isOwnTask(t, user?.id, coveredIds)), homeFilter),
    [tasks, canSeeAllTasks, user?.id, coveredIds, homeFilter],
  );
  // "Created by me": tasks the effective user assigned (even to someone else).
  const createdByMeTasks = useMemo(
    () => filterTasksByHome(tasks.filter((t) => isCreatedByMe(t, user?.id)), homeFilter),
    [tasks, user?.id, homeFilter],
  );
  // Per-person performance rollup: an exec sees everyone; a regular staffer sees
  // ONLY their own row. Restrict the v_task_metrics rows to the viewer's own
  // assignments so the rollup collapses to that single person.
  const visibleMetrics = useMemo(() => {
    if (canSeeAllTasks) return metrics;
    return metrics.filter((m) => m.assignee === user?.id);
  }, [metrics, canSeeAllTasks, user?.id]);
  // Assignee filter options on All Tasks: an exec picks from everyone; a regular
  // staffer can only ever filter to themselves.
  const allTasksAssignees = useMemo(
    () => (canSeeAllTasks ? visibleUsers : activeUsers.filter((u) => u.id === user?.id)),
    [canSeeAllTasks, visibleUsers, activeUsers, user?.id],
  );
  // The covered person's name when a task reached me through coverage, else null
  // — drives the "Covering for X" mark on the card and the audit detail below.
  const coveringName = (partyId) =>
    partyId && partyId !== user?.id && coveredIds.has(partyId) ? nameFor(partyId) : null;
  // The task_event detail segment recording WHOSE queue an action came out of.
  // actor_id is untouched — it is always `user`, the person who clicked.
  const coveringNote = (partyId) => coveringDetail(coveringName(partyId));
  const mayManageCoverage = canManageCoverage(actualUser?.role);

  // NOTE: overdue alerts are no longer generated "on read". The daily
  // task-reminder-sweep edge function (pg_cron: task-reminder-sweep-daily) is
  // now the single source of overdue reminders + escalation, so they fire even
  // when the assignee never opens this page.

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["tasks"] });
    qc.invalidateQueries({ queryKey: ["system-alerts"] });
    qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
  };

  // ── Mutations ───────────────────────────────────────────────────────────
  const createMutation = useMutation({
    mutationFn: async (form) => {
      const isApproval = form.task_type === TASK_TYPE_APPROVAL;
      const isError = form.task_type === TASK_TYPE_ERROR_FOUND;
      const isMaintenance = form.task_type === TASK_TYPE_MAINTENANCE;

      // A MAINTENANCE task goes to the Maintenance Primary. The database names
      // that person (maintenance_request_owner); the picker is hidden, and
      // whatever is left in form.assigned_to is ignored. Asked BEFORE anything is
      // uploaded or written, so when nobody is found nothing is created.
      let maintenanceOwnerId = null;
      if (isMaintenance) {
        maintenanceOwnerId = await getMaintenanceRequestOwner();
        if (!maintenanceOwnerId) throw new Error(MAINTENANCE_NO_OWNER_MESSAGE);
      }

      // A DEPARTMENT task resolves to that department's default assignee HERE,
      // at creation — it is a normal assigned task from its first second, and
      // task.department records how it arrived. See src/lib/taskDepartments.js.
      // With no configured (active) default it goes to the platform owner and
      // the event log + toast + System Health all say so; it is never dropped.
      const departmentKey = !isApproval && !isError && !isMaintenance ? parseDepartmentValue(form.assigned_to) : null;
      const departmentRoute = departmentKey ? departmentPreview(departmentKey) : null;
      if (departmentKey && !departmentRoute?.user) {
        throw new Error(
          `${departmentLabel(departmentKey)} has no default assignee and there is no platform owner to fall back to. Set one on Admin Users → Task routing, or assign a person.`,
        );
      }
      const departmentRecipients = departmentRoute?.recipients || [];
      const departmentGroup = departmentRecipients.length > 1 ? crypto.randomUUID() : null;
      const assigneeId = isApproval || isError
        ? user?.id || null
        : isMaintenance
          ? maintenanceOwnerId
          : departmentKey
          ? departmentRoute.user.id
          : form.assigned_to;

      // Files picked on the form (photos, video, files). They are uploaded AFTER the task is created, into the task's own folder
      // (task-attachments/{task id}/...): the storage rule only lets a login write or read under a task she can see, and there is no
      // staging folder. Today only an Error Found report keeps them on the row (unchanged from before this change). See the block
      // right after the insert for what happens when an upload fails.
      const attachmentFiles = Array.isArray(form.attachment_files) ? form.attachment_files : [];

      // An approval request has NO single assignee: it is raised BY the
      // requester (assigned_to = them, so it stays on their own list) and has
      // no reviewer — it goes to the whole exec tier instead. See
      // src/lib/taskApprovals.js. An Error Found report has the same shape —
      // reporter as assignee, no reviewer — and goes to Operations instead
      // (src/lib/taskErrorFound.js).
      const created = await base44.entities.Task.create({
        title: form.title.trim(),
        description: (isApproval && form.approval_category === REIMBURSEMENT_CATEGORY && form.reimb_urgent && !form.prior_approval_id
          ? `Urgent purchase made without prior approval.${form.description?.trim() ? " " + form.description.trim() : ""}`
          : form.description?.trim()) || null,
        acceptance_criteria: form.acceptance_criteria.trim(),
        assigned_to: assigneeId,
        assigned_by: user?.id || null,
        // Set only when the task was handed to a department; null otherwise.
        department: departmentKey || null,
        // Shared copies of one department hand-off carry one group id; the first
        // copy done closes the rest (trigger task_close_department_task_siblings).
        ...(departmentGroup ? { source_entity_type: DEPARTMENT_TASK_SOURCE, source_entity_id: departmentGroup } : {}),
        ...(isApproval && form.approval_category === REIMBURSEMENT_CATEGORY && form.prior_approval_id
          ? { source_entity_type: "approval_request", source_entity_id: form.prior_approval_id }
          : {}),
        reviewer_id: isApproval || isError ? null : form.reviewer_id || null,
        priority: form.priority,
        due_date: form.due_date,
        // Optional record links. Empty string from the pickers means "none" —
        // store NULL, never "", so the uuid columns stay clean.
        resident_id: form.resident_id || null,
        facility_id: form.facility_id || null,
        status: "pending",
        source: "manual",
        ...(isApproval
          ? {
              task_type: TASK_TYPE_APPROVAL,
              approval_category: form.approval_category,
              approval_amount: parseApprovalAmount(form.approval_amount),
              approval_recurrence: isRateIncrease(form.approval_category)
                ? DEFAULT_RECURRENCE
                : form.approval_recurrence || DEFAULT_RECURRENCE,
              // Only once the column exists (rateUnitReady probe): PostgREST refuses a write naming an unknown column.
              ...(rateUnitReady && isRateIncrease(form.approval_category)
                ? { approval_rate_unit: form.approval_rate_unit || DEFAULT_RATE_UNIT }
                : {}),
              // "" from the Approver select means "any executive" — store NULL,
              // never "", so the uuid column stays clean.
              requested_approver_id: form.requested_approver_id || null,
              ...regardingPayload(form),
            }
          : isError
            ? {
                task_type: TASK_TYPE_ERROR_FOUND,
                // All three optional. "" from the inputs means "not given" —
                // store NULL, never "", so the columns stay clean.
                error_what_wrong: form.error_what_wrong?.trim() || null,
                error_what_affected: form.error_what_affected?.trim() || null,
                // Optional "Who made the error?" — the reporter's guess, never
                // confirmed at creation (confirmation is Operations' stamp).
                // Record-keeping only: it routes and alerts nobody.
                error_made_by: errorMadeByValue(form.error_made_by),
                // Optional category. The review outcome is never set at
                // creation — NULL reads as "needs review".
                ...(errorReviewReady ? { error_type: errorTypeValue(form.error_type) } : {}),
              }
            : { task_type: isMaintenance ? TASK_TYPE_MAINTENANCE : TASK_TYPE_TASK }),
      });

      // The task exists now, so its files can go into its own folder. A failure here must NOT read as "the report was not filed" (a retry
      // would file it twice): the report stays, the files that did upload are saved on it, and the failed ones are named to the person.
      let attachmentFailures = [];
      if (attachmentFiles.length > 0) {
        const saved = await attachFilesToCreatedTask({
          task: created,
          files: attachmentFiles,
          uploadedBy: user?.email,
          nowIso: new Date().toISOString(),
          update: (id, patch) => base44.entities.Task.update(id, patch),
        });
        attachmentFailures = saved.failed;
        if (saved.attachments.length > 0) created.attachments = saved.attachments;
        if (saved.failed.length > 0) {
          toast({
            title: "Task created, but not every file was attached",
            description: `Could not attach: ${saved.failed.map((f) => f.name).join(", ")}. Open the task and use Attach to add ${saved.failed.length === 1 ? "it" : "them"} again.`,
            variant: "destructive",
          });
        }
      }

      if (isError) {
        // Who to alert — every holder of the Operations role token, resolved
        // live off functional_assignment (primary OR additional role). It never
        // widens to the exec tier: when nobody holds the token the report goes
        // to the platform owner alone and the event log says why — see
        // errorFoundRecipients in src/lib/taskErrorFound.js.
        const { recipients, fallback, multiple, reason } = errorFoundRecipients({
          users: activeUsers,
          rolesFor: rolesForRouting,
          requesterId: user?.id,
        });
        for (const r of recipients) {
          await createTaskAlert(base44, {
            task: created,
            alertType: TASK_ALERT_TYPES.ERROR_REPORTED,
            severity: "warning",
            assignedToUserId: r.id,
            actorName: displayName(user),
            // Per-recipient key, same reason as the approval fan-out.
            contextKeySuffix: r.id,
          });
        }
        await writeTaskEvent(base44, {
          taskId: created.id,
          event: "created",
          toStatus: "pending",
          actorId: user?.id,
          detail: `error reported · ${recipients.length} ${fallback ? "owner" : "Operations"} ${recipients.length === 1 ? "seat" : "seats"} notified`,
        });
        if (fallback) {
          // The one thing an error report must never do is route to nobody
          // silently. This line outlives the toast, and the same condition
          // shows as a banner above the tabs and on System Health.
          await writeTaskEvent(base44, {
            taskId: created.id,
            event: "routing_warning",
            actorId: user?.id,
            detail:
              reason === "requester"
                ? `the reporter is the only holder of the ${OPERATIONS_ROLE} role — ${recipients.length ? "sent to the platform owner instead" : "nobody was notified"}`
                : `no active user holds the ${OPERATIONS_ROLE} role — ${recipients.length ? "sent to the platform owner instead" : "nobody was notified"}`,
          });
        } else if (multiple) {
          // Every holder WAS alerted (above), but two people owning the seat
          // is a misconfiguration and the record should say so.
          await writeTaskEvent(base44, {
            taskId: created.id,
            event: "routing_warning",
            actorId: user?.id,
            detail: `${recipients.length} users hold the ${OPERATIONS_ROLE} role — all were notified, but ownership of error reports is ambiguous`,
          });
        }
        return { created, isError, recipientCount: recipients.length, fallback, multiple, reason, attachmentFailures };
      }

      if (isApproval) {
        // Who to alert — resolved live off functional_assignment via the same
        // makeUserVisibility join the pickers use, never a hardcoded list.
        // Naming an approver narrows this to that one person; leaving it on
        // "Any executive" fans out to the whole tier. Either way the requester
        // is skipped when they are themselves an exec, and every exec can still
        // SEE and action the request on the Approvals tab — see
        // approvalRecipients in src/lib/taskApprovals.js.
        const targetedApproverId = form.requested_approver_id || null;
        // The DATABASE decides who is alerted (task_approval_notify_executives): an Administrator Overseer's screen cannot read the
        // role rows, so the list built below came back empty for her and nobody was alerted. The server uses the same rule as
        // approvalRecipients. Only if that call fails (for example the migration is not applied yet) do we fall back to the list
        // this screen can build itself, and if THAT is empty too the toast says the alert did not go out (notifyFailed).
        const server = await notifyExecutivesOfApproval(created.id);
        let execCount = 0;
        let notifyFailed = false;
        // The toast may name the chosen approver ONLY if the server really alerted that person. A stale name makes the server
        // fall back to the whole executive tier (targeted = false); naming someone who was not alerted would be untrue.
        let namedWasAlerted = true;
        if (server.ok) {
          execCount = server.recipientCount;
          namedWasAlerted = server.targeted;
          // Email only the people the server just alerted for the first time, so a repeat call never emails twice.
          for (const id of server.newRecipientIds) {
            sendTaskAlertEmail(base44, {
              task: created,
              alertType: TASK_ALERT_TYPES.APPROVAL_REQUESTED,
              recipientUserId: id,
              actorName: displayName(user),
            }).catch(() => {});
          }
        } else {
          const execs = approvalRecipients({
            users: activeUsers,
            roleFor: vis.roleFor,
            requestedApproverId: targetedApproverId,
            requesterId: user?.id,
          });
          for (const exec of execs) {
            await createTaskAlert(base44, {
              task: created,
              alertType: TASK_ALERT_TYPES.APPROVAL_REQUESTED,
              severity: "warning",
              assignedToUserId: exec.id,
              actorName: displayName(user),
              // Per-recipient key — without it the first insert would claim the
              // shared context_key and the other execs would never be told.
              contextKeySuffix: exec.id,
            });
          }
          execCount = execs.length;
          notifyFailed = execs.length === 0;
        }
        // The audit line names the target when there is one, so the timeline
        // records WHO the requester asked for — not just how many were told.
        const targetedName = targetedApproverId && namedWasAlerted ? nameFor(targetedApproverId) : null;
        await writeTaskEvent(base44, {
          taskId: created.id,
          event: "created",
          toStatus: "pending",
          actorId: user?.id,
          detail: `approval requested — ${approvalCategoryLabel(created.approval_category)} ${formatApprovalAsk(created)}${targetedName ? ` → ${targetedName}` : ""} · ${notifyFailed ? "the alert to the executives could not be sent" : `${execCount} executive(s) notified`}`,
        });
        return { created, execCount, targetedName, isApproval, notifyFailed };
      }

      await createTaskAlert(base44, {
        task: created,
        alertType: TASK_ALERT_TYPES.ASSIGNED,
        severity: "info",
        assignedToUserId: assigneeId,
        actorName: displayName(user),
      });
      await writeTaskEvent(base44, {
        taskId: created.id,
        event: "created",
        toStatus: "pending",
        actorId: user?.id,
        // The routing is part of the record: WHICH department, and WHO it
        // resolved to at the time — the seat may change hands later.
        detail: isMaintenance
          ? `maintenance request → ${nameFor(assigneeId)} (Maintenance Primary)`
          : departmentKey
            ? `department task · ${departmentLabel(departmentKey)} → ${nameFor(assigneeId)}${departmentRoute?.fallback ? " (platform owner — department default not set)" : ""}`
            : null,
      });
      // Shared copies for every other holder of the department's role.
      const extraRecipients = departmentGroup ? departmentRecipients.slice(1) : [];
      const copyFailures = [];
      for (const r of extraRecipients) {
        try {
          const { id: _id, created_at: _c, updated_at: _u, created_date: _cd, updated_date: _ud, attachments: _a, ...base } = created;
          const copy = await base44.entities.Task.create({ ...base, assigned_to: r.id });
          await createTaskAlert(base44, {
            task: copy,
            alertType: TASK_ALERT_TYPES.ASSIGNED,
            severity: "info",
            assignedToUserId: r.id,
            actorName: displayName(user),
          });
          await writeTaskEvent(base44, {
            taskId: copy.id,
            event: "created",
            toStatus: "pending",
            actorId: user?.id,
            detail: `department task · ${departmentLabel(departmentKey)} → ${nameFor(r.id)} (shared: the first person to finish closes it for everyone)`,
          });
        } catch {
          copyFailures.push(displayName(r));
        }
      }
      if (departmentKey && departmentRoute?.fallback) {
        // Same rule as an Error Found report: a route that could not reach its
        // department is recorded loudly, not just toasted. System Health shows
        // the same condition until the seat is configured.
        await writeTaskEvent(base44, {
          taskId: created.id,
          event: "routing_warning",
          actorId: user?.id,
          detail: departmentFallbackDetail({
            departmentKey,
            reason: departmentRoute.reason,
            configuredEmail: departmentRoute.configuredEmail,
            routedToName: nameFor(assigneeId),
          }),
        });
      }
      return {
        created,
        isApproval,
        isMaintenance,
        departmentKey,
        departmentFallback: !!departmentRoute?.fallback,
        departmentCopies: departmentRecipients.length,
        copyFailures,
        assigneeName: nameFor(assigneeId),
      };
    },
    onSuccess: (res) => {
      invalidateAll();
      setCreateOpen(false);
      if (res?.departmentKey) {
        if (res.departmentFallback) {
          toast({
            title: `${departmentLabel(res.departmentKey)} has no default assignee`,
            description: `The task went to the platform owner (${res.assigneeName}) instead. Set the department's default on Admin Users → Task routing.`,
            variant: "destructive",
          });
        } else {
          toast({
            title: `Task created for ${departmentLabel(res.departmentKey)}`,
            description: res.departmentCopies > 1
              ? `Sent to all ${res.departmentCopies} people who hold that role. The first to finish closes it for everyone.${res.copyFailures?.length ? ` Could not create a copy for: ${res.copyFailures.join(", ")}.` : ""}`
              : `Assigned to ${res.assigneeName}. Only Operations or an Executive can redirect it.`,
            variant: res.copyFailures?.length ? "destructive" : undefined,
          });
        }
      } else if (res?.isError) {
        // Reporter-neutral: the same thank-you whatever routing or Operations
        // later decide. The only extra line is when the reporter is the sole
        // Operations holder (routingReasonMessage). Routing problems are shown
        // to admins / Operations by the banner and System Health, not here.
        toast({ title: SUBMIT_THANKS_TITLE, description: routingReasonMessage(res.reason) || undefined });
      } else if (res?.isMaintenance) {
        toast({
          title: "Maintenance task created",
          description: `Assigned to ${res.assigneeName}, the Maintenance Primary.`,
        });
      } else if (!res?.isApproval) {
        toast({ title: "Task created" });
      } else {
        // One place decides the wording, so the toast only claims what happened (src/lib/taskApprovals.js).
        toast(approvalNotifyOutcome({ execCount: res.execCount, targetedName: res.targetedName, notifyFailed: res.notifyFailed }));
      }
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const submitMutation = useMutation({
    // Called with a task, or with { task, filterOutcome } from the monthly filter check's two buttons.
    mutationFn: async (arg) => {
      const task = arg && arg.task && arg.filterOutcome !== undefined ? arg.task : arg;
      const filterNote = filterOutcomeLabel(arg?.filterOutcome);
      // The monthly filter check closes only with an answer (Filters replaced / Not needed this month).
      if (isFilterTask(task) && !filterNote) {
        throw new Error('Choose "Filters replaced" or "Not needed this month" to close the monthly filter check.');
      }
      // DEFENCE IN DEPTH. An approval request has no reviewer, so the else-branch
      // below would "self-close" it straight to status='approved' with no exec
      // involved — forging the approval. The submit control is already hidden for
      // these (canCloseFromAssigneeSeat), for the assignee AND for anyone covering
      // them; this refuses the write itself so no future call path can reopen the
      // hole by wiring up a button.
      if (isApprovalRequest(task)) {
        throw new Error(
          "An approval request is closed by an executive on the Approvals tab, not from the queue.",
        );
      }
      if (task.task_type === "civil_penalty_payment") {
        throw new Error("Record the payment with Mark paid on the Civil Penalties page (Payroll). That closes this task.");
      }
      // Same hole, same plug: an Error Found report also has no reviewer, so
      // the legacy self-close branch below would approve it on submit. The
      // control is hidden (canCloseFromAssigneeSeat), this refuses the write,
      // and the database trigger refuses status='approved' on an error_found
      // row without error_closed_by — three layers, one rule.
      if (isErrorFound(task)) {
        throw new Error(
          "A possible correction is closed by Operations on the Possible corrections tab, not from the queue.",
        );
      }
      // And a third: an insurance verification has no reviewer either, and it
      // closes ONLY by recording an outcome (recordOutcomeMutation). The
      // trigger's Rule 3 refuses status='approved' without one.
      if (isInsuranceVerification(task)) {
        throw new Error(
          "An insurance verification is closed by recording its outcome (active / lapsed / unable to verify), not from the queue.",
        );
      }
      const nowIso = new Date().toISOString();
      // Working someone else's queue under a coverage window? The actor stays
      // ME (actorId below); this only records whose queue it came out of.
      const cover = coveringNote(task.assigned_to);
      // first_submitted_at is stamped on the FIRST submit only, never overwritten
      // on a resubmit-after-rework (submitted_at tracks the latest submit).
      const firstSubmit = task.first_submitted_at ? {} : { first_submitted_at: nowIso };
      if (selfClosesOnSubmit(task)) {
        // SELF-APPROVAL COLLAPSE. The reviewer IS the assignee, so "submit for
        // review" would only be this person approving their own submission.
        // Written straight to 'approved' — and the database trigger (Rule 1 in
        // 20260908120000_task_error_found_and_self_close) does the same to any
        // 'submitted' row whose reviewer = assignee, whatever wrote it, so the
        // rule holds outside this button too. WHO closed it is on the event
        // rows below; WHEN is completed_datetime, stamped by the trigger.
        await base44.entities.Task.update(task.id, {
          status: "approved",
          submitted_at: nowIso,
          reviewed_at: nowIso,
          closed_at: nowIso,
          last_activity_at: nowIso,
          ...(filterNote ? { review_note: filterNote } : {}),
          ...firstSubmit,
          ...CLEAR_SNOOZE,
        });
        const who = `${filterNote ? `${filterNote} - ` : ""}self-closed (assignee is the reviewer) by ${displayName(user)}`;
        await writeTaskEvent(base44, {
          taskId: task.id, event: "submitted",
          fromStatus: task.status, toStatus: "approved", actorId: user?.id,
          detail: mergeDetail(who, cover),
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "approved",
          fromStatus: task.status, toStatus: "approved", actorId: user?.id,
          detail: mergeDetail(who, cover),
        });
        await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
      } else if (task.reviewer_id) {
        await base44.entities.Task.update(task.id, {
          status: "submitted",
          submitted_at: nowIso,
          last_activity_at: nowIso,
          ...firstSubmit,
          ...CLEAR_SNOOZE,
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "submitted",
          fromStatus: task.status, toStatus: "submitted", actorId: user?.id,
          detail: cover,
        });
        // Assignee no longer has an actionable item — clear their alerts,
        // notify the reviewer.
        await resolveTaskAlerts(base44, task.id, {
          types: [
            TASK_ALERT_TYPES.ASSIGNED,
            TASK_ALERT_TYPES.REWORK,
            TASK_ALERT_TYPES.OVERDUE,
            TASK_ALERT_TYPES.REMINDER,
          ],
          resolvedBy: user?.email,
        });
        await createTaskAlert(base44, {
          // Pass the just-set submitted_at so the review email shows it (the
          // in-memory `task` predates the update above).
          task: { ...task, submitted_at: nowIso },
          alertType: TASK_ALERT_TYPES.REVIEW_PENDING,
          severity: "info",
          assignedToUserId: task.reviewer_id,
          actorName: displayName(user),
        });
      } else {
        // No reviewer → assignee self-closes (submit + approve in one step).
        await base44.entities.Task.update(task.id, {
          status: "approved",
          reviewed_at: nowIso,
          closed_at: nowIso,
          last_activity_at: nowIso,
          ...firstSubmit,
          ...CLEAR_SNOOZE,
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "submitted",
          fromStatus: task.status, toStatus: "approved", actorId: user?.id,
          detail: mergeDetail("self-closed (no reviewer)", cover),
        });
        await writeTaskEvent(base44, {
          taskId: task.id, event: "approved",
          fromStatus: task.status, toStatus: "approved", actorId: user?.id,
          detail: mergeDetail("self-closed (no reviewer)", cover),
        });
        await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
      }
    },
    onSuccess: (_d, task) => {
      invalidateAll();
      toast({
        title: task.reviewer_id && !selfClosesOnSubmit(task) ? "Submitted for review" : "Task marked done",
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const approveMutation = useMutation({
    mutationFn: async (task) => {
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "approved",
        reviewed_at: nowIso,
        closed_at: nowIso,
        last_activity_at: nowIso,
        ...CLEAR_SNOOZE,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "approved",
        fromStatus: task.status, toStatus: "approved", actorId: user?.id,
        // Reviewing under coverage: actor stays ME, detail names whose review
        // inbox this came out of.
        detail: coveringNote(task.reviewer_id),
      });
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Task approved" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const sendBackMutation = useMutation({
    mutationFn: async ({ task, note }) => {
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "rework",
        review_note: note,
        reviewed_at: nowIso,
        last_activity_at: nowIso,
        rework_count: (task.rework_count || 0) + 1,
        ...CLEAR_SNOOZE,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "sent_back",
        fromStatus: task.status, toStatus: "rework", actorId: user?.id,
        detail: mergeDetail(note, coveringNote(task.reviewer_id)),
      });
      // Reviewer's pending alert is done; assignee gets a rework alert.
      await resolveTaskAlerts(base44, task.id, {
        types: [TASK_ALERT_TYPES.REVIEW_PENDING],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        task: { ...task, review_note: note },
        alertType: TASK_ALERT_TYPES.REWORK,
        severity: "warning",
        assignedToUserId: task.assigned_to,
        actorName: displayName(user),
      });
    },
    onSuccess: () => {
      invalidateAll();
      toast({ title: "Sent back for rework" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── "Ask a question" — the reviewer's THIRD option ────────────────────────
  // Alongside Approve and Send back. A reviewer who merely needs a clarification
  // should not have to reject the work to get it, so this returns the task to
  // the assignee as 'pending' with the question on the thread.
  //
  // ⚠️ THIS MUST NEVER INCREMENT rework_count — that is the entire point of the
  // action. A question is not a failure of the work, and it must never leave a
  // permanent mark on the assignee's rework rate (see PerPersonRollup). For the
  // same reason review_note is left untouched: that field is the "sent back
  // because…" note, and a question is not one. If you are tempted to add
  // rework_count or review_note here, you are rebuilding sendBackMutation.
  const askQuestionMutation = useMutation({
    mutationFn: async ({ task, question }) => {
      const nowIso = new Date().toISOString();
      // The question lives on the thread like any other comment — which also
      // notifies the other parties through the normal comment alert path.
      await postTaskComment(base44, {
        task,
        body: question,
        attachments: [],
        author: user,
        authorName: displayName(user),
      });
      await base44.entities.Task.update(task.id, {
        status: "pending",
        last_activity_at: nowIso,
        reviewed_at: nowIso,
        ...CLEAR_SNOOZE,
        // Deliberately absent: rework_count (never incremented by a question)
        // and review_note (a question is not a rejection note).
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "question_asked",
        fromStatus: task.status, toStatus: "pending", actorId: user?.id,
        detail: mergeDetail(question, coveringNote(task.reviewer_id)),
      });
      // The reviewer's "waiting on you" item is answered; the ball is back with
      // the assignee, who gets the actionable question alert.
      await resolveTaskAlerts(base44, task.id, {
        types: [TASK_ALERT_TYPES.REVIEW_PENDING],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        // question_body is the transient field copyFor() reads for this type,
        // mirroring how REWORK carries review_note.
        task: { ...task, question_body: question },
        alertType: TASK_ALERT_TYPES.QUESTION,
        severity: "info",
        assignedToUserId: task.assigned_to,
        actorName: displayName(user),
        commentBody: question,
      });
    },
    onSuccess: (_d, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      toast({ title: "Question sent to the assignee" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── "Request change" — the assignee's voice ───────────────────────────────
  // The assignee still cannot EDIT the task (canEditTask deliberately excludes
  // them — see src/lib/permissions.js), but they can now formally ASK for a
  // change: more time, different criteria, a reassignment. The request goes on
  // the thread AND onto the audit timeline, and the creator + reviewer are
  // notified through the normal comment alert path (postTaskComment →
  // notifyTaskComment targets assigned_by + reviewer_id, minus the author).
  //
  // It changes NO task field — not the due date, not the criteria, not the
  // status. Acting on it is the creator's/reviewer's call, through Edit.
  // (postTaskComment stamps last_activity_at, exactly as a plain comment does.)
  const requestChangeMutation = useMutation({
    mutationFn: async ({ task, request }) => {
      await postTaskComment(base44, {
        task,
        body: request,
        attachments: [],
        author: user,
        authorName: displayName(user),
      });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "change_requested",
        actorId: user?.id,
        detail: mergeDetail(request, coveringNote(task.assigned_to)),
      });
    },
    onSuccess: (_d, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      toast({
        title: "Change requested",
        description: "The task creator and reviewer have been notified.",
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Reopen a finished task ────────────────────────────────────────────────
  // The executive_director / app_manager escape hatch for work that was signed
  // off too early. Restores it to the assignee's queue with the entire comment
  // and event history intact — nothing is rewritten, the reopen is just another
  // line on the timeline.
  //
  // APPROVED ONLY. A cancelled task stays closed: cancellation is a deliberate
  // "this work is not happening", and reviving it is a new task, not a reopen.
  // That gate lives in mayReopen (TaskDetailDialog).
  const reopenMutation = useMutation({
    mutationFn: async (task) => {
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "pending",
        closed_at: null,
        reviewed_at: null,
        last_activity_at: nowIso,
        ...CLEAR_SNOOZE,
        // Reopening an APPROVAL REQUEST revokes the decision, so the grant must
        // go with it: leaving approved_by set would leave a live, undecided
        // request still naming an approver — a record of an approval that no
        // longer stands. The history is not lost: the task_event 'approved' row
        // is the permanent audit and is never deleted. No-op on an ordinary task,
        // which never had the column set.
        approved_by: null,
        // Same for an Error Found report: error_closed_by is the record that
        // Operations closed it, and a reopened report is no longer closed.
        error_closed_by: null,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "reopened",
        fromStatus: task.status, toStatus: "pending", actorId: user?.id,
        detail: isApprovalRequest(task)
          ? "approval revoked on reopen"
          : isErrorFound(task)
            ? "error report reopened"
            : null,
      });
      // Re-alert the assignee: it is live work again, so it needs the same
      // "this is yours" alert a fresh assignment gets. The approve step resolved
      // every alert on this task, so the context_key guard is clear.
      await createTaskAlert(base44, {
        task: { ...task, status: "pending" },
        alertType: TASK_ALERT_TYPES.ASSIGNED,
        severity: "info",
        assignedToUserId: task.assigned_to,
        actorName: displayName(user),
      });
    },
    onSuccess: (_d, task) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      toast({ title: "Task reopened", description: "It is back in the assignee's queue." });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Manual escalate ───────────────────────────────────────────────────────
  // Raise a task to whoever owns the outcome NOW, instead of waiting for the
  // daily sweep to hit the priority's overdue threshold.
  //
  // TARGET RESOLUTION IS COPIED FROM THE SWEEP, verbatim:
  //   supabase/functions/task-reminder-sweep/index.ts →
  //     const target = t.reviewer_id || t.assigned_by;
  // Same fields, same precedence, no hardcoded user id — so a manual escalation
  // and an automatic one always land on exactly the same person. If the sweep's
  // rule ever changes, change it here too.
  //
  // The alert we fire is the sweep's alert: type task_escalated, severity
  // 'critical', context_key `task_escalated_<id>`. Because the sweep's own
  // escalation is gated on `!t.escalated_at` — which we set here — a manually
  // escalated task is never escalated a second time by the sweep.
  const escalateMutation = useMutation({
    mutationFn: async (task) => {
      const target = task.reviewer_id || task.assigned_by;
      if (!target) {
        throw new Error("This task has no reviewer or creator to escalate to.");
      }
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        escalated_at: nowIso,
        escalated_to: target,
        last_activity_at: nowIso,
        ...CLEAR_SNOOZE,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "escalated", actorId: user?.id, detail: "manual",
      });
      await createTaskAlert(base44, {
        task,
        alertType: TASK_ALERT_TYPES.ESCALATED,
        severity: "critical",
        assignedToUserId: target,
        actorName: displayName(user),
      });
      return { target };
    },
    onSuccess: (res, task) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      toast({
        title: "Task escalated",
        description: res?.target ? `${nameFor(res.target)} has been notified.` : undefined,
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Executive approval decisions ─────────────────────────────────────────
  // FIRST APPROVE WINS. Both mutations go through claimApprovalDecision, a
  // conditional UPDATE ... WHERE status = 'pending' that reports how many rows
  // it touched. Two execs hitting Approve at the same instant serialise on the
  // row: the loser matches nothing, gets claimed:false, and is told the request
  // was already actioned instead of silently overwriting approved_by.
  const approveApprovalMutation = useMutation({
    mutationFn: async (task) => {
      // Authority is per-REQUEST, not per-tab: the general tier may decide any
      // pending request, a named approver only the one pointed at them. RLS on
      // public.task is a blanket authenticated policy, so this check (and the
      // matching one on the control) is what actually holds the line.
      if (!canDecideApproval({ task, functionalRole, userId: user?.id })) {
        throw new Error("You are not the approver on this request.");
      }
      // An approval made by an overseer's SECOND request for more time is decided by the database function that also moves the date
      // (task_extension_decide). The generic write below would only flip the status (and the database refuses it: a trigger allows
      // no direct status change on this category), leaving her task on the old date.
      if (isExtensionApproval(task)) {
        const res = await decideExtensionRequest({ requestId: task.source_entity_id, decision: "approved", note: null });
        qc.invalidateQueries({ queryKey: ["task-extension-inbox"] });
        qc.invalidateQueries({ queryKey: ["task-extension-request"] });
        return { claimed: res.claimed };
      }
      const nowIso = new Date().toISOString();
      const { claimed } = await claimApprovalDecision(supabase, {
        taskId: task.id,
        patch: {
          status: "approved",
          approved_by: user?.id || null,
          closed_at: nowIso,
          reviewed_at: nowIso,
          last_activity_at: nowIso,
          ...CLEAR_SNOOZE,
        },
      });
      if (!claimed) return { claimed: false };

      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "approved",
        fromStatus: "pending",
        toStatus: "approved",
        actorId: user?.id,
        detail: "approval granted",
      });
      // Clear EVERY exec's "approval needed" alert — the decision is made, so
      // nobody else should still be holding an actionable item for it. Resolve
      // ONLY the approval-requested alerts: a "task_comment" alert the requester
      // is holding for the approver's note must stay open until they open the
      // task, so the outcome (and its comment thread) stays visible to them.
      await resolveTaskAlerts(base44, task.id, {
        // A decided request no longer needs its open question answered.
        types: [TASK_ALERT_TYPES.APPROVAL_REQUESTED, TASK_ALERT_TYPES.APPROVAL_QUESTION],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        task: { ...task, status: "approved", approved_by: user?.id || null },
        alertType: TASK_ALERT_TYPES.APPROVAL_GRANTED,
        severity: "info",
        assignedToUserId: task.assigned_to,
        actorName: displayName(user),
      });
      return { claimed: true };
    },
    onSuccess: (res) => {
      invalidateAll();
      if (res?.claimed) toast({ title: "Approved", description: "The requester has been notified." });
      else toast({ title: "Already actioned by someone else", variant: "destructive" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Decline. approved_by deliberately stays NULL (the record of an approval must
  // only ever exist when one was actually granted) and rework_count is NOT
  // incremented — the requester did no work to redo, and that counter feeds the
  // per-person rework-rate rollup.
  const declineApprovalMutation = useMutation({
    mutationFn: async ({ task, reason }) => {
      // Same per-request gate as approve — see the note there.
      if (!canDecideApproval({ task, functionalRole, userId: user?.id })) {
        throw new Error("You are not the approver on this request.");
      }
      // Same reroute as approve: a declined extension closes as cancelled with the reason, and she may ask again.
      if (isExtensionApproval(task)) {
        const res = await decideExtensionRequest({ requestId: task.source_entity_id, decision: "declined", note: reason });
        qc.invalidateQueries({ queryKey: ["task-extension-inbox"] });
        qc.invalidateQueries({ queryKey: ["task-extension-request"] });
        return { claimed: res.claimed };
      }
      const nowIso = new Date().toISOString();
      const { claimed } = await claimApprovalDecision(supabase, {
        taskId: task.id,
        patch: {
          status: "rework",
          review_note: reason,
          reviewed_at: nowIso,
          last_activity_at: nowIso,
          ...CLEAR_SNOOZE,
        },
      });
      if (!claimed) return { claimed: false };

      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "declined",
        fromStatus: "pending",
        toStatus: "rework",
        actorId: user?.id,
        detail: reason,
      });
      // Same as approve: clear only the approval-requested alerts across the
      // exec group. The requester's comment alert (the decline note) stays open
      // until they open the task, so the outcome remains visible on their queue.
      await resolveTaskAlerts(base44, task.id, {
        // A decided request no longer needs its open question answered.
        types: [TASK_ALERT_TYPES.APPROVAL_REQUESTED, TASK_ALERT_TYPES.APPROVAL_QUESTION],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        task: { ...task, status: "rework", review_note: reason },
        alertType: TASK_ALERT_TYPES.APPROVAL_DECLINED,
        severity: "warning",
        assignedToUserId: task.assigned_to,
        actorName: displayName(user),
      });
      return { claimed: true };
    },
    onSuccess: (res) => {
      invalidateAll();
      if (res?.claimed) toast({ title: "Declined", description: "The requester has been notified." });
      else toast({ title: "Already actioned by someone else", variant: "destructive" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── "Ask a question" on an approval request ─────────────────────────────
  // NOT a decision: it writes a task_comment (kind='question') and notifies
  // the requester. It never goes through claimApprovalDecision and never
  // touches status / approved_by / closed_at, so the request stays open and
  // "first decision wins" is unaffected. Same per-request gate as Approve /
  // Decline — whoever may decide this request may ask about it.
  const askApprovalQuestionMutation = useMutation({
    mutationFn: async ({ task, question }) => {
      if (!canDecideApproval({ task, functionalRole, userId: user?.id })) {
        throw new Error("You are not the approver on this request.");
      }
      return askApprovalQuestion(base44, {
        task,
        question,
        author: user,
        authorName: displayName(user),
      });
    },
    onSuccess: (_d, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      toast({
        title: "Question sent",
        description: "The request stays open. The requester has been notified.",
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Possible correction: Confirmed error / Not an error ────────────────
  // The ONLY way an open report is closed (migration 20261116235043). Both
  // run in one database transaction and are first-wins: a second click or a
  // second Operations seat is told the report was already decided. The
  // reporter is never alerted or emailed about the outcome.
  const [correctionReport, setCorrectionReport] = useState(null);

  const confirmCorrectionMutation = useMutation({
    mutationFn: async ({ report, title, description, doneWhen, fixerId, dueDate, priority, selected }) => {
      if (!mayCloseErrors) throw new Error("Only Operations can confirm a possible correction.");
      // Copy ticked files to a NEW folder under neutral names BEFORE the call;
      // only the copies are passed (never the report's own URLs, never uploaded_by).
      // The copies stay where the live RPC error_correction_attachments() requires them: care-home-files/<uuid>/<n>-attachment-<n>.<ext>
      // (it rejects any other URL). Operations does this, never an overseer, so the overseer storage lock does not apply.
      const copies = await copyAttachmentsForCorrection({
        selected,
        fetchBlob: async (url) => {
          // An old attachment is a public link (returned unchanged); a new one lives in a private bucket and must be signed first.
          const r = await fetch(await resolveStorageUrl(url));
          if (!r.ok) throw new Error("An attachment could not be read.");
          return r.blob();
        },
        upload: (file, params) => uploadFileToSupabase(file, "uploadStaffDocument", params),
        newFolderId: () => crypto.randomUUID(),
      });
      const res = await confirmCorrection(supabase, {
        reportId: report.id, title, description, doneWhen, fixerId, dueDate, priority, attachments: copies,
      });
      if (!res.ok) return { alreadyDecided: true };
      // Clear Operations' "possible correction" alerts for the report. Best effort.
      try { await resolveTaskAlerts(base44, report.id, { resolvedBy: user?.email }); } catch { /* non-blocking */ }
      // Tell the fixer. The alert and email point ONLY at the new task.
      const notice = await notifyFixerOfCorrection(base44, {
        correctionTaskId: res.id, title, doneWhen, dueDate, fixerId, actorName: displayName(user),
      });
      return { created: res.id, notified: notice.ok };
    },
    onSuccess: (res) => {
      invalidateAll();
      setCorrectionReport(null);
      if (res?.alreadyDecided) {
        toast({ title: ALREADY_DECIDED_MESSAGE, variant: "destructive" });
        return;
      }
      toast({ title: "Correction task created" });
      if (res && !res.notified) {
        toast({
          title: "Notification did not go out",
          description: "The task was created, but the fixer was not alerted or emailed. Let them know.",
          variant: "destructive",
        });
      }
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const notAnErrorMutation = useMutation({
    mutationFn: async ({ report }) => {
      if (!mayCloseErrors) throw new Error("Only Operations can decide a possible correction.");
      const res = await decideNotAnError(supabase, { reportId: report.id });
      if (!res.ok) return { alreadyDecided: true };
      try { await resolveTaskAlerts(base44, report.id, { resolvedBy: user?.email }); } catch { /* non-blocking */ }
      return { done: true };
    },
    onSuccess: (res) => {
      invalidateAll();
      if (res?.alreadyDecided) toast({ title: ALREADY_DECIDED_MESSAGE, variant: "destructive" });
      else toast({ title: "Marked as not an error" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // "Who made the error?" — Operations confirms or changes it on an open
  // report. Gated on mayCloseErrors (errorMadeByConfirmPatch throws for anyone
  // else). Stamps error_made_by_confirmed_by/_at and never touches status:
  // saving the person does not close the report. No alert, no email — the
  // named person is not notified and gains no visibility of the report.
  const confirmMadeByMutation = useMutation({
    mutationFn: async ({ task, madeBy }) => {
      const nowIso = new Date().toISOString();
      const { patch, detail } = errorMadeByConfirmPatch({
        task,
        madeBy,
        mayConfirm: mayCloseErrors,
        confirmerId: user?.id,
        nowIso,
        nameFor,
      });
      await base44.entities.Task.update(task.id, { ...patch, last_activity_at: nowIso });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "edited",
        actorId: user?.id,
        detail,
      });
    },
    onSuccess: (_d, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      toast({ title: "Saved", description: "Who made the error is recorded. The report is still open." });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Review outcome — Operations marks a possible correction "Confirmed error"
  // or "Not an error" (or puts it back to "Needs review"), on an open or a
  // closed report. A record only: it does not close the report, create a
  // task, or alert anyone. Stamps error_review_decided_by/_at (the database
  // requires them together, and only on a decision) and writes one timeline
  // line, which the timeline hides from anyone who cannot set the outcome.
  // See src/lib/taskErrorReview.js.
  const setOutcomeMutation = useMutation({
    mutationFn: async ({ task, outcome }) => {
      if (!errorReviewReady) throw new Error("The review outcome is not available yet. Try again after the next update.");
      const nowIso = new Date().toISOString();
      const res = errorReviewOutcomePatch({
        task,
        outcome,
        mayDecide: mayCloseErrors,
        deciderId: user?.id,
        nowIso,
      });
      if (!res) return { changed: false };
      await base44.entities.Task.update(task.id, { ...res.patch, last_activity_at: nowIso });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "edited",
        actorId: user?.id,
        detail: res.detail,
      });
      return { changed: true, outcome };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      if (res?.changed) {
        toast({
          title: `Marked: ${errorReviewOutcomeLabel(res.outcome)}`,
          description: task.status === "pending" ? "The report is still open." : undefined,
        });
      }
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Type — Operations may change it on any report, open or closed (the Edit
  // dialog is not offered on a closed task, so this is the path for those).
  const setErrorTypeMutation = useMutation({
    mutationFn: async ({ task, errorType }) => {
      if (!errorReviewReady) throw new Error("The type is not available yet. Try again after the next update.");
      const res = errorTypeEditPatch({
        task,
        errorType,
        mayEdit: canEditErrorType({ task, mayClose: mayCloseErrors, userId: user?.id }),
      });
      if (!res) return { changed: false };
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, { ...res.patch, last_activity_at: nowIso });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "edited",
        actorId: user?.id,
        detail: res.detail,
      });
      return { changed: true };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      if (res?.changed) toast({ title: "Type saved" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Acknowledge — the assignee's read receipt ────────────────────────────
  // ONE write, two columns, nothing else: not the status, not last_activity_at
  // (a receipt is not progress), no alert, no email. It gates nothing — every
  // other action on the task is unchanged whether or not this ever happens.
  // See src/lib/taskAcknowledge.js.
  const acknowledgeMutation = useMutation({
    mutationFn: async (task) => {
      if (!canAcknowledge({ task, userId: user?.id, coveredIds })) {
        throw new Error("Only the assignee can acknowledge this task.");
      }
      await base44.entities.Task.update(task.id, acknowledgePatch(user?.id));
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "acknowledged",
        actorId: user?.id,
        detail: coveringNote(task.assigned_to),
      });
    },
    onSuccess: (_d, task) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      toast({ title: "Acknowledged", description: "The creator can see you have this." });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Request reassignment — the assignee's "this belongs elsewhere" ──────
  // Writes a task_reassignment_request row and alerts Operations. It changes
  // NOTHING on the task: not assigned_to, not the due date, not the status.
  // The task keeps ageing with its current assignee until Operations acts.
  // See src/lib/taskReassignment.js.
  const requestReassignMutation = useMutation({
    mutationFn: async ({ task, reason }) => {
      if (!canRequestReassignment({ task, userId: user?.id, coveredIds, requests: reassignRequests })) {
        throw new Error("Only the assignee can request reassignment, and only once while a request is open.");
      }
      const row = newRequestRow({ task, userId: user?.id, reason });
      const request = await base44.entities.TaskReassignmentRequest.create(row);
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "reassignment_requested",
        actorId: user?.id,
        detail: mergeDetail(row.reason, coveringNote(task.assigned_to)),
      });
      // Same seat as Error Found — every Operations token holder, else the
      // platform owner with a warning on the record.
      const { recipients, fallback, reason: routeReason } = reassignmentRecipients({
        users: activeUsers,
        rolesFor: rolesForRouting,
        requesterId: user?.id,
      });
      for (const r of recipients) {
        await createTaskAlert(base44, {
          task: { ...task, reassign_reason: row.reason },
          alertType: TASK_ALERT_TYPES.REASSIGN_REQUESTED,
          severity: "warning",
          assignedToUserId: r.id,
          actorName: displayName(user),
          // Per-recipient key, and per-request so a later request re-alerts.
          contextKeySuffix: `${r.id}_${request.id}`,
        });
      }
      if (fallback) {
        await writeTaskEvent(base44, {
          taskId: task.id,
          event: "routing_warning",
          actorId: user?.id,
          detail:
            routeReason === "requester"
              ? `the requester is the only holder of the ${OPERATIONS_ROLE} role — reassignment request ${recipients.length ? "sent to the platform owner instead" : "reached nobody"}`
              : `no active user holds the ${OPERATIONS_ROLE} role — reassignment request ${recipients.length ? "sent to the platform owner instead" : "reached nobody"}`,
        });
      }
      return { recipientCount: recipients.length, fallback };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-reassignment-requests"] });
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      if (res?.recipientCount === 0) {
        toast({
          title: "Request saved — nobody notified",
          description: `No active user holds the ${OPERATIONS_ROLE} role and there is no platform owner to fall back to. The task stays with you.`,
          variant: "destructive",
        });
      } else if (res?.fallback) {
        toast({
          title: "Request sent to the platform owner",
          description: `No active user holds the ${OPERATIONS_ROLE} role. The task stays with you, and keeps its due date, until it is reassigned.`,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Reassignment requested",
          description: "Operations has been notified. The task stays with you, and keeps its due date, until they reassign it.",
        });
      }
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Reassign (Operations / exec) — the ONLY write that moves assigned_to ─
  // Resolves the pending request first-wins (claimReassignmentDecision), then
  // re-points the task, re-points its alerts, tells the new assignee (an
  // ordinary ASSIGNED alert) and tells the requester. Also used with no
  // request at all — redirecting a department task, or plain reassignment
  // from the detail dialog — by the same narrow tier.
  const reassignMutation = useMutation({
    mutationFn: async ({ task, newAssigneeId, request }) => {
      if (!mayReassign) {
        throw new Error("Only Operations or an Executive can change who a task is assigned to.");
      }
      if (!newAssigneeId) throw new Error("Choose who the task should go to.");
      if (newAssigneeId === task.assigned_to) {
        throw new Error(`${nameFor(newAssigneeId)} already has this task.`);
      }
      const nowIso = new Date().toISOString();
      const pending = request || pendingRequestFor(reassignRequests, task.id);
      const claimPending = () =>
        claimReassignmentDecision(supabase, {
          requestId: pending.id,
          patch: {
            status: REASSIGN_STATUS_REASSIGNED,
            resolved_by: user?.id || null,
            resolved_at: nowIso,
            new_assignee_id: newAssigneeId,
          },
        });
      const moveTask = () =>
        base44.entities.Task.update(task.id, {
          assigned_to: newAssigneeId,
          // A new person has not seen it yet — the receipt starts over.
          acknowledged_at: null,
          acknowledged_by: null,
          last_activity_at: nowIso,
          ...CLEAR_SNOOZE,
        });
      if (isRecurringTask(task)) {
        // Recurring copy: the database may refuse the move (one copy per
        // person per occurrence), so move FIRST and resolve the request only
        // once the task has really moved (src/lib/taskReassignment.js).
        const { claimed } = await reassignRecurringCopy({
          hasRequest: !!pending,
          moveTask,
          claim: claimPending,
          revertTask: () =>
            base44.entities.Task.update(task.id, {
              assigned_to: task.assigned_to,
              acknowledged_at: task.acknowledged_at ?? null,
              acknowledged_by: task.acknowledged_by ?? null,
              last_activity_at: nowIso,
            }),
        });
        if (!claimed) return { claimed: false };
      } else {
        // Every other task: unchanged order — claim the request first (first
        // decision wins), then move the task.
        if (pending) {
          const { claimed } = await claimPending();
          if (!claimed) return { claimed: false };
        }
        await moveTask();
      }
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "reassigned",
        actorId: user?.id,
        detail: `${nameFor(task.assigned_to)} → ${nameFor(newAssigneeId)}${pending ? " (on the assignee's request)" : task.department ? ` (redirected ${departmentLabel(task.department)} task)` : ""}`,
      });
      // Old assignee's actionable alerts are void; the Operations "requested"
      // alerts are done; the new person gets a fresh ASSIGNED alert (+ email).
      await resolveTaskAlerts(base44, task.id, {
        types: [
          TASK_ALERT_TYPES.ASSIGNED,
          TASK_ALERT_TYPES.REWORK,
          TASK_ALERT_TYPES.OVERDUE,
          TASK_ALERT_TYPES.REMINDER,
          TASK_ALERT_TYPES.REASSIGN_REQUESTED,
        ],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        task: { ...task, assigned_to: newAssigneeId },
        alertType: TASK_ALERT_TYPES.ASSIGNED,
        severity: "info",
        assignedToUserId: newAssigneeId,
        actorName: displayName(user),
      });
      if (pending?.requested_by && pending.requested_by !== newAssigneeId) {
        await createTaskAlert(base44, {
          task: { ...task, reassign_new_assignee_name: nameFor(newAssigneeId) },
          alertType: TASK_ALERT_TYPES.REASSIGNED,
          severity: "info",
          assignedToUserId: pending.requested_by,
          actorName: displayName(user),
          contextKeySuffix: pending.id,
        });
      }
      return { claimed: true, newAssigneeName: nameFor(newAssigneeId), hadRequest: !!pending };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-reassignment-requests"] });
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      if (res?.claimed) {
        toast({
          title: `Reassigned to ${res.newAssigneeName}`,
          description: res.hadRequest
            ? "The new assignee and the requester have been notified."
            : "The new assignee has been notified.",
        });
      } else {
        toast({ title: "Already actioned by someone else", variant: "destructive" });
      }
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Decline a reassignment request. The task is untouched — it was never
  // moved — and the requester is told why. A reason is required.
  const declineReassignMutation = useMutation({
    mutationFn: async ({ task, request, reason }) => {
      if (!mayReassign) {
        throw new Error("Only Operations or an Executive can decide a reassignment request.");
      }
      const text = String(reason || "").trim();
      if (!text) throw new Error("Say why the task is staying where it is — a reason is required.");
      const nowIso = new Date().toISOString();
      const { claimed } = await claimReassignmentDecision(supabase, {
        requestId: request.id,
        patch: {
          status: REASSIGN_STATUS_DECLINED,
          resolved_by: user?.id || null,
          resolved_at: nowIso,
          resolution_note: text,
        },
      });
      if (!claimed) return { claimed: false };
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "reassignment_declined",
        actorId: user?.id,
        detail: text,
      });
      await resolveTaskAlerts(base44, task.id, {
        types: [TASK_ALERT_TYPES.REASSIGN_REQUESTED],
        resolvedBy: user?.email,
      });
      await createTaskAlert(base44, {
        task: { ...task, reassign_decline_reason: text },
        alertType: TASK_ALERT_TYPES.REASSIGN_DECLINED,
        severity: "warning",
        assignedToUserId: request.requested_by,
        actorName: displayName(user),
        contextKeySuffix: request.id,
      });
      return { claimed: true };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-reassignment-requests"] });
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      if (res?.claimed) toast({ title: "Declined", description: "The requester has been notified. The task stays where it is." });
      else toast({ title: "Already actioned by someone else", variant: "destructive" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Record an insurance verification outcome ─────────────────────────────
  // The ONLY way an insurance_verification task closes: outcome + note land
  // with status='approved' in one write (the trigger's Rule 3 refuses the
  // status without the outcome). See src/lib/insuranceVerification.js.
  const recordOutcomeMutation = useMutation({
    mutationFn: async ({ task, outcome, note }) => {
      const mayEdit = canEditTask(task, user, functionalRole);
      if (!canRecordOutcome({ task, userId: user?.id, coveredIds, mayEdit })) {
        throw new Error("Only the assignee (or someone with edit standing) can record this outcome.");
      }
      const patch = recordOutcomePatch({ outcome, note });
      await base44.entities.Task.update(task.id, { ...patch, ...CLEAR_SNOOZE });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "verification_recorded",
        fromStatus: task.status,
        toStatus: "approved",
        actorId: user?.id,
        detail: mergeDetail(
          `${outcomeLabel(outcome)}${patch.verification_note ? ` — ${patch.verification_note}` : ""}`,
          coveringNote(task.assigned_to),
        ),
      });
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
      return { outcome };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      qc.invalidateQueries({ queryKey: ["insurance-verification-summary"] });
      toast({
        title: `Recorded: ${outcomeLabel(res?.outcome)}`,
        description: res?.outcome === VERIFICATION_OUTCOME_ACTIVE
          ? "Coverage verified for this month."
          : "Recorded. Follow up on the resident's Insurance tab if coverage needs re-establishing.",
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const attachMutation = useMutation({
    mutationFn: async ({ task, file }) => {
      const problem = taskAttachmentProblem(file);
      if (problem) throw new Error(problem);
      const res = await uploadTaskAttachment(file, { folder: task.id });
      if (!res.success) throw new Error(res.error || "Upload failed");
      const next = [
        ...(Array.isArray(task.attachments) ? task.attachments : []),
        {
          name: res.filename,
          url: res.file_url,
          uploaded_at: new Date().toISOString(),
          uploaded_by: user?.email,
        },
      ];
      await base44.entities.Task.update(task.id, { attachments: next, ...CLEAR_SNOOZE });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      toast({ title: "File attached" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // "Post update" — the report-progress-without-submitting path. Writes a real
  // task_comment row (replaces the v1 hack of appending a timestamped line to
  // the description), stamps last_activity_at, and notifies the other parties.
  // Status is deliberately untouched: the task stays in the assignee's queue.
  const postUpdateMutation = useMutation({
    mutationFn: async ({ task, body, attachments }) =>
      postTaskComment(base44, {
        task,
        body,
        attachments,
        author: user,
        authorName: displayName(user),
      }),
    onSuccess: (_d, { task }) => {
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      toast({ title: "Update posted" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Author-only edit of one's own comment within 15 minutes (records edited_at).
  const editCommentMutation = useMutation({
    mutationFn: async ({ comment, body }) =>
      editTaskComment(base44, { comment, body, userId: user?.id }),
    onSuccess: (_d, { taskId }) => {
      qc.invalidateQueries({ queryKey: ["task-thread", taskId] });
      toast({ title: "Comment updated" });
    },
    onError: (e) => toast({ title: "Can't edit", description: e.message, variant: "destructive" }),
  });

  // ── Edit / cancel / delete an assigned task ───────────────────────────────
  // Standing is enforced by canEditTask / canDeleteTask (src/lib/permissions.js);
  // the controls are not rendered at all for anyone else.

  // Edit: only the fields that actually CHANGED are written, and the change set
  // drives both the audit detail line and whether anyone gets emailed. A typo fix
  // notifies nobody; a reassignment re-points the alerts and mails the new person.
  const editMutation = useMutation({
    mutationFn: async ({ task, form }) => {
      const nowIso = new Date().toISOString();
      const patch = {};
      const parts = [];

      const nextAssignee = form.assigned_to;
      const assigneeChanged = nextAssignee !== task.assigned_to;
      if (assigneeChanged) {
        // The assignee select is disabled in the dialog for everyone outside
        // canReassignTask; this refuses the write itself so no future path can
        // reopen it. Creator / reviewer keep every OTHER edit below.
        if (!mayReassign) {
          throw new Error(
            "Only Operations or an Executive can change who a task is assigned to. The assignee can request reassignment from their queue.",
          );
        }
        patch.assigned_to = nextAssignee;
        // A new person has not seen it yet — the receipt starts over.
        patch.acknowledged_at = null;
        patch.acknowledged_by = null;
        parts.push(`assignee ${nameFor(task.assigned_to)} → ${nameFor(nextAssignee)}`);
      }

      const nextTitle = form.title.trim();
      if (nextTitle !== (task.title || "")) {
        patch.title = nextTitle;
        parts.push(`title "${task.title || ""}" → "${nextTitle}"`);
      }

      const nextDue = form.due_date || null;
      const dueChanged = nextDue !== (task.due_date || null);
      if (dueChanged) {
        patch.due_date = nextDue;
        parts.push(`due date ${task.due_date || "none"} → ${nextDue || "none"}`);
        // The daily sweep's "already fired today" guard is (reminder_stage,
        // last_reminder_at). Clearing both makes it re-evaluate cleanly against
        // the NEW date instead of treating an old stage as already served.
        patch.reminder_stage = null;
        patch.last_reminder_at = null;
      }

      const nextAc = form.acceptance_criteria.trim();
      if (nextAc !== (task.acceptance_criteria || "")) {
        patch.acceptance_criteria = nextAc;
        parts.push("acceptance criteria updated");
      }

      const nextReviewer = form.reviewer_id || null;
      if (nextReviewer !== (task.reviewer_id || null)) {
        patch.reviewer_id = nextReviewer;
        parts.push(
          `reviewer ${task.reviewer_id ? nameFor(task.reviewer_id) : "none"} → ${nextReviewer ? nameFor(nextReviewer) : "none"}`,
        );
      }

      if (form.priority !== task.priority) {
        patch.priority = form.priority;
        parts.push(`priority ${task.priority} → ${form.priority}`);
      }

      const nextDesc = form.description?.trim() || null;
      if (nextDesc !== (task.description || null)) {
        patch.description = nextDesc;
        parts.push("description updated");
      }

      // Record links are part of the diff, so re-pointing a task at a different
      // resident or home shows up on the timeline like any other edit. Names,
      // not ids, go in the audit line — and a home is named, never numbered.
      const nextResident = form.resident_id || null;
      if (nextResident !== (task.resident_id || null)) {
        patch.resident_id = nextResident;
        parts.push(
          `resident ${residentNameFor(task.resident_id) || "none"} → ${residentNameFor(nextResident) || "none"}`,
        );
      }

      const nextFacility = form.facility_id || null;
      if (nextFacility !== (task.facility_id || null)) {
        patch.facility_id = nextFacility;
        parts.push(
          `home ${facilityNameFor(task.facility_id) || "none"} → ${facilityNameFor(nextFacility) || "none"}`,
        );
      }

      // Approval requests only: correcting a mistyped category or amount before
      // an exec acts. task_type itself is NOT editable — a task cannot become an
      // approval request (or stop being one) after its routing has already
      // fired, so the create-time choice is locked in the edit dialog.
      if (isApprovalRequest(task)) {
        const nextCategory = form.approval_category || null;
        if (nextCategory !== (task.approval_category || null)) {
          patch.approval_category = nextCategory;
          parts.push(
            `category ${approvalCategoryLabel(task.approval_category)} → ${approvalCategoryLabel(nextCategory)}`,
          );
        }
        const nextAmount = parseApprovalAmount(form.approval_amount);
        if (nextAmount !== null && Number(nextAmount) !== Number(task.approval_amount)) {
          patch.approval_amount = nextAmount;
          parts.push(
            `amount ${formatApprovalAmount(task.approval_amount)} → ${formatApprovalAmount(nextAmount)}`,
          );
        }
        if (rateUnitReady && isRateIncrease(nextCategory)) {
          const nextUnit = form.approval_rate_unit || DEFAULT_RATE_UNIT;
          if (nextUnit !== (task.approval_rate_unit || null)) {
            patch.approval_rate_unit = nextUnit;
            parts.push(`increase ${rateUnitLabel(task.approval_rate_unit) || "(no unit)"} → ${rateUnitLabel(nextUnit)}`);
          }
        }
        // Recurrence and the named approver are the TERMS the request was
        // routed on, so they freeze the moment it stops being pending: once a
        // decision is recorded, changing them would rewrite what was approved
        // and who it was aimed at, after the fact.
        if (task.status === "pending") {
          // A null recurrence on an older row reads as one-time, so compare
          // through the same defaulting the UI shows — otherwise simply opening
          // and saving a legacy request would log a phantom
          // "One-time → One-time".
          const nextRecurrence = form.approval_recurrence || DEFAULT_RECURRENCE;
          if (nextRecurrence !== (task.approval_recurrence || DEFAULT_RECURRENCE)) {
            patch.approval_recurrence = nextRecurrence;
            parts.push(
              `recurrence ${recurrenceLabel(task.approval_recurrence)} → ${recurrenceLabel(nextRecurrence)}`,
            );
          }
          const nextApprover = form.requested_approver_id || null;
          if (nextApprover !== (task.requested_approver_id || null)) {
            patch.requested_approver_id = nextApprover;
            parts.push(
              `approver ${task.requested_approver_id ? nameFor(task.requested_approver_id) : "any executive"} → ${nextApprover ? nameFor(nextApprover) : "any executive"}`,
            );
          }
          // Who it is about + holiday pay: only while the request still waits
          // (the database refuses a change to the pay fields once approved).
          const nextRegarding = regardingPayload(form);
          // Clearing every extra worker sends nulls, but only once the row carries the columns.
          if ("approval_pay_staff_ids" in task && !("approval_pay_staff_ids" in nextRegarding)) {
            nextRegarding.approval_pay_staff_ids = null;
            nextRegarding.approval_pay_staff_rates = null;
          }
          const sameDates = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
          if (
            nextRegarding.regarding_kind !== (task.regarding_kind || null) ||
            nextRegarding.regarding_staff_id !== (task.regarding_staff_id || null) ||
            nextRegarding.regarding_user_id !== (task.regarding_user_id || null) ||
            Number(nextRegarding.approval_day_rate ?? -1) !== Number(task.approval_day_rate ?? -1) ||
            !sameDates(nextRegarding.approval_pay_dates, task.approval_pay_dates) ||
            !sameDates(nextRegarding.approval_pay_staff_ids ?? null, task.approval_pay_staff_ids ?? null) ||
            !sameDates(nextRegarding.approval_pay_staff_rates?.map(Number) ?? null, task.approval_pay_staff_rates?.map(Number) ?? null)
          ) {
            Object.assign(patch, nextRegarding);
            parts.push("who it is about / holiday pay updated");
          }
        }
      }

      // Error Found only: the three descriptive fields. task_type itself is
      // locked for the same reason as an approval request — its routing
      // already fired.
      if (isErrorFound(task)) {
        const nextWrong = form.error_what_wrong?.trim() || null;
        if (nextWrong !== (task.error_what_wrong || null)) {
          patch.error_what_wrong = nextWrong;
          parts.push("what was wrong updated");
        }
        const nextAffected = form.error_what_affected?.trim() || null;
        if (nextAffected !== (task.error_what_affected || null)) {
          patch.error_what_affected = nextAffected;
          parts.push("what it affected updated");
        }
        // "Who made the error?" — record-keeping only. An Operations editor's
        // change stamps the confirmation; the reporter's change is a fresh
        // guess and clears any earlier confirmation (errorMadeByEditPatch).
        const madeBy = errorMadeByEditPatch({
          task,
          madeBy: form.error_made_by,
          mayConfirm: mayCloseErrors,
          editorId: user?.id,
          nowIso,
          nameFor,
        });
        if (madeBy) {
          Object.assign(patch, madeBy.patch);
          parts.push(madeBy.detail);
        }
        // Type: the reporter while the report is open; Operations always.
        const type = errorReviewReady && errorTypeEditPatch({
          task,
          errorType: form.error_type,
          mayEdit: canEditErrorType({ task, mayClose: mayCloseErrors, userId: user?.id }),
        });
        if (type) {
          Object.assign(patch, type.patch);
          parts.push(type.detail);
        }
      }

      if (parts.length === 0) return { changed: false, assigneeChanged: false };

      await base44.entities.Task.update(task.id, { ...patch, last_activity_at: nowIso, ...CLEAR_SNOOZE });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: "edited",
        actorId: user?.id,
        detail: parts.join("; "),
      });

      if (assigneeChanged) {
        // The old assignee's actionable alerts are void — resolve them FIRST so
        // the ASSIGNED context_key guard is clear, then raise a fresh ASSIGNED
        // alert on the new person (which is what fires their "new task" email).
        // The old assignee gets no email.
        await resolveTaskAlerts(base44, task.id, {
          types: [
            TASK_ALERT_TYPES.ASSIGNED,
            TASK_ALERT_TYPES.REWORK,
            TASK_ALERT_TYPES.OVERDUE,
            TASK_ALERT_TYPES.REMINDER,
            TASK_ALERT_TYPES.REASSIGN_REQUESTED,
          ],
          resolvedBy: user?.email,
        });
        await createTaskAlert(base44, {
          task: { ...task, ...patch },
          alertType: TASK_ALERT_TYPES.ASSIGNED,
          severity: "info",
          assignedToUserId: nextAssignee,
          actorName: displayName(user),
        });
        // An exec reassigning through Edit while the assignee's request is
        // open resolves that request too — the record must not show a
        // "pending" request on a task that has already moved.
        const pending = pendingRequestFor(reassignRequests, task.id);
        if (pending) {
          const { claimed } = await claimReassignmentDecision(supabase, {
            requestId: pending.id,
            patch: {
              status: REASSIGN_STATUS_REASSIGNED,
              resolved_by: user?.id || null,
              resolved_at: nowIso,
              new_assignee_id: nextAssignee,
            },
          });
          if (claimed && pending.requested_by && pending.requested_by !== nextAssignee) {
            await createTaskAlert(base44, {
              task: { ...task, ...patch, reassign_new_assignee_name: nameFor(nextAssignee) },
              alertType: TASK_ALERT_TYPES.REASSIGNED,
              severity: "info",
              assignedToUserId: pending.requested_by,
              actorName: displayName(user),
              contextKeySuffix: pending.id,
            });
          }
        }
      }
      return { changed: true, assigneeChanged };
    },
    onSuccess: (res, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      if (res?.assigneeChanged) qc.invalidateQueries({ queryKey: ["task-reassignment-requests"] });
      toast({
        title: res?.changed ? "Task updated" : "No changes",
        description: res?.assigneeChanged ? "The new assignee has been notified." : undefined,
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Snooze ────────────────────────────────────────────────────────────────
  // "Not now" — NOT "done". It writes ONE column, snoozed_until, and touches
  // nothing else: not the status, not the due date, not the assignee, not
  // last_activity_at (a snooze is the absence of activity, and stamping it
  // would hide the task from the silence marker too).
  //
  // The task stays open and stays owed; it is only hidden from the lists until
  // the date passes, and "Show snoozed" reveals it at any time. Every other
  // mutation on this page spreads CLEAR_SNOOZE, so the first real action on a
  // task cancels its snooze — see src/lib/taskSnooze.js.
  const snoozeMutation = useMutation({
    mutationFn: async ({ task, until }) => {
      await base44.entities.Task.update(task.id, { snoozed_until: until || null });
      await writeTaskEvent(base44, {
        taskId: task.id,
        event: until ? "snoozed" : "unsnoozed",
        actorId: user?.id,
        detail: until ? `hidden until ${until}` : "snooze cleared",
      });
    },
    onSuccess: (_d, { task, until }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      toast({
        title: until ? `Snoozed until ${formatSnoozeDate(until)}` : "Snooze cleared",
        description: until
          ? "It is still open and still due — just out of your queue until then."
          : undefined,
      });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Cancel = the soft, preferred close. History is kept; no email goes out.
  const cancelMutation = useMutation({
    mutationFn: async ({ task, reason }) => {
      // A task a walkthrough made is cancelled only by leadership, and only through the database function, which does the status, the
      // history entry and the alerts in one step (a direct status change is refused for everyone). Nothing else is written from here.
      if (isWalkthroughItemTask(task)) {
        const res = await cancelWalkthroughTask(task.id, reason);
        if (!res.ok) throw new Error(res.error);
        return;
      }
      const nowIso = new Date().toISOString();
      await base44.entities.Task.update(task.id, {
        status: "cancelled",
        closed_at: nowIso,
        last_activity_at: nowIso,
        ...CLEAR_SNOOZE,
      });
      await writeTaskEvent(base44, {
        taskId: task.id, event: "cancelled",
        fromStatus: task.status, toStatus: "cancelled", actorId: user?.id, detail: reason,
      });
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
    },
    onSuccess: (_d, { task }) => {
      invalidateAll();
      qc.invalidateQueries({ queryKey: ["task-thread", task.id] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      toast({ title: "Task cancelled" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Hard delete — the escape hatch for a task filed by mistake. Alerts are
  // resolved BEFORE the row goes, so no system_alert is left pointing at a task
  // that no longer exists. task_comment / task_event carry ON DELETE CASCADE on
  // task_id, so the thread cleans itself up — never delete those by hand.
  const deleteMutation = useMutation({
    mutationFn: async (task) => {
      // Checked BEFORE the alerts are resolved, so a refused delete leaves the
      // copy and its alerts exactly as they were.
      if (isRecurringTask(task)) throw new Error(RECURRING_DELETE_REFUSED);
      await resolveTaskAlerts(base44, task.id, { resolvedBy: user?.email });
      await base44.entities.Task.delete(task.id);
    },
    onSuccess: () => {
      setDetailTaskId(null);
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["task-metrics"] });
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      toast({ title: "Task deleted" });
    },
    onError: (e) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // ── Derived views ─────────────────────────────────────────────────────────
  // My Queue and Review Inbox both widen by exactly one clause: a task whose
  // assignee (resp. reviewer) is someone I am actively covering for. The task
  // itself is untouched — it still belongs to them.
  const myQueueAll = useMemo(
    () =>
      tasks.filter(
        (t) =>
          ((t.assigned_to === user?.id || coveredIds.has(t.assigned_to)) &&
            ["pending", "rework"].includes(t.status)) ||
          // A licensing review task sits in every Licensing seat's queue
          // (`tasks` already holds none for any other seat).
          inSharedLicensingQueue(t) ||
          // A permit review task likewise sits in every Permits & Projects
          // seat's queue (`tasks` already holds none for any other seat).
          inSharedPermitQueue(t) ||
          // A lawsuit review task has no assignee: it sits in the queue of
          // EVERY canViewLawsuits seat at once (one row, shared).
          inSharedLegalQueue(t, canSeeLawsuits),
      ),
    [tasks, user?.id, coveredIds, canSeeLawsuits],
  );
  const reviewInboxAll = useMemo(
    () =>
      tasks.filter(
        (t) =>
          (t.reviewer_id === user?.id || coveredIds.has(t.reviewer_id)) &&
          t.status === "submitted",
      ),
    [tasks, user?.id, coveredIds],
  );
  // A snoozed task is hidden — from the lists, from the counts, and from the
  // tab badges — until its date passes or "Show snoozed" is switched on. It is
  // never dropped from the underlying data, so nothing can be lost behind one.
  const myQueue = useMemo(
    () => filterTasksByHome(filterSnoozed(myQueueAll, { showSnoozed }), homeFilter),
    [myQueueAll, showSnoozed, homeFilter],
  );
  const reviewInbox = useMemo(
    () => filterTasksByHome(filterSnoozed(reviewInboxAll, { showSnoozed }), homeFilter),
    [reviewInboxAll, showSnoozed, homeFilter],
  );
  const hiddenSnoozedCount = useMemo(
    () => (showSnoozed ? 0 : snoozedCount(myQueueAll) + snoozedCount(reviewInboxAll)),
    [myQueueAll, reviewInboxAll, showSnoozed],
  );
  // The viewer's own approved / cancelled rows, for the queue's "Show finished" switch. Picked out of `tasks` (already
  // permission-filtered); no second fetch. Rules: src/lib/taskQueueGrouping.js.
  const finishedMine = useMemo(
    () => filterTasksByHome(finishedForQueue({ tasks, userId: user?.id, coveredIds }), homeFilter),
    [tasks, user?.id, coveredIds, homeFilter],
  );

  // ── Recently decided (approval outcomes for the requester) ─────────────────
  // The requester's own approval requests that were DECIDED in the last 14 days,
  // newest first. Approve stamps status='approved' + closed_at; decline sends it
  // back as status='rework' with a review_note and NO closed_at (the repo
  // convention stamps closed_at only on 'approved'/'cancelled' — see the task
  // reminders migration), so the decision time is closed_at ?? reviewed_at. Both
  // execs and staff see their OWN decided requests here; assigned_to is the
  // requester on an approval task (that is who the GRANTED/DECLINED alert goes
  // to). It reads from `tasks`, which always includes the viewer's own tasks.
  const recentlyDecided = useMemo(() => {
    const cutoff = Date.now() - RECENTLY_DECIDED_DAYS * 24 * 60 * 60 * 1000;
    return tasks
      .filter(
        (t) =>
          isApprovalRequest(t) &&
          t.assigned_to === user?.id &&
          (t.status === "approved" || t.status === "rework"),
      )
      .map((t) => ({ task: t, decidedMs: decisionTimeMs(t) }))
      .filter((r) => r.decidedMs != null && r.decidedMs >= cutoff)
      .sort((a, b) => b.decidedMs - a.decidedMs)
      .map((r) => r.task);
  }, [tasks, user?.id]);

  // Comment counts for the recently-decided rows, so each shows "💬 N". The page
  // never loads all comments (the detail dialog fetches per task), so this reads
  // just the handful of decided tasks. Keyed on the sorted id list so it refetches
  // when the set changes but not on every render.
  const recentlyDecidedIdsKey = useMemo(
    () => recentlyDecided.map((t) => t.id).sort().join(","),
    [recentlyDecided],
  );
  const { data: recentlyDecidedCommentCounts = {} } = useQuery({
    queryKey: ["task-decided-comment-counts", recentlyDecidedIdsKey],
    enabled: recentlyDecided.length > 0,
    staleTime: 5000,
    queryFn: async () => {
      const ids = recentlyDecidedIdsKey ? recentlyDecidedIdsKey.split(",") : [];
      if (ids.length === 0) return {};
      const rows = await base44.entities.TaskComment
        .filter({ task_id: { $in: ids } }, "created_at", 5000)
        .catch(() => []);
      const counts = {};
      for (const r of Array.isArray(rows) ? rows : []) {
        counts[r.task_id] = (counts[r.task_id] || 0) + 1;
      }
      return counts;
    },
  });

  // Is this user in the GENERAL tier — the people who work the whole pending
  // queue (canActOnApproval, unchanged: executive_director / app_manager)? Two
  // different populations reach the Approvals tab and they see different lists,
  // so this is resolved once and reused.
  const isApprovalGeneralTier = canActOnApproval(functionalRole);

  // The approval requests this user may work.
  //
  //   • GENERAL tier      — every pending request, as today. A named approver
  //     changes the ORDER, never the membership: requests aimed at me float to
  //     the top, but everything stays visible so a targeted request is never
  //     stranded when that person is out.
  //   • NAMED approver only — EXCLUSIVELY the requests naming them. Being handed
  //     one approval is not admission to the general queue.
  const pendingApprovals = useMemo(() => {
    const pending = tasks.filter((t) => isApprovalRequest(t) && t.status === "pending");
    const targetsMe = (t) => !!user?.id && t.requested_approver_id === user.id;
    const visible = isApprovalGeneralTier ? pending : pending.filter(targetsMe);
    return visible.sort((a, b) => {
      const aMine = targetsMe(a);
      const bMine = targetsMe(b);
      if (aMine !== bMine) return aMine ? -1 : 1;
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
  }, [tasks, user?.id, isApprovalGeneralTier]);

  // Whether this user may see the Approvals tab at all: the general tier by
  // role, OR anyone with at least one pending request pointed at them. For a
  // named-only approver `pendingApprovals` IS that targeted set, so a non-empty
  // list is exactly that second condition — and the tab disappears again once
  // they have cleared it.
  //
  // Seeing the tab is not authority to decide: each card gates its own
  // Approve/Decline on canDecideApproval (see below).
  //
  // NOTE this is a DIFFERENT signal from mayManageCoverage above, which reads the
  // platform role (admin/user). The two tabs are gated independently and a user
  // may qualify for one, the other, both, or neither — see the PR notes.
  const mayApprove = isApprovalGeneralTier || pendingApprovals.length > 0;

  // Approval history: every approval request this person can see (task
  // visibility rules above), decided or not, with filters. Shown whenever there
  // is at least one, or the person approves / reads money approvals.
  const historyApprovals = useMemo(() => approvalHistoryRows(tasks), [tasks]);
  const showApprovalHistory = historyApprovals.length > 0 || isApprovalGeneralTier || moneyApprovalReader;
  const staffNameFor = useApprovalStaffNames(showApprovalHistory);

  // The Error Found reports waiting on Operations. Visible on the Errors tab
  // to whoever may close them (mayCloseErrors); everyone else sees their own
  // reports on My Queue (read-only card) and on All Tasks.
  const openErrors = useMemo(
    () =>
      tasks
        .filter((t) => isErrorFound(t) && t.status === "pending")
        .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || ""))),
    [tasks],
  );
  React.useEffect(() => {
    if (tab === "errors" && !mayCloseErrors) setTab("queue");
  }, [tab, mayCloseErrors]);
  // The Reassignments tab is Operations' / the exec tier's (mayReassign).
  React.useEffect(() => {
    if (tab === "reassignments" && !mayReassign) setTab("queue");
  }, [tab, mayReassign]);

  // The Approvals gate is now DYNAMIC for a named-only approver: it opens when a
  // request names them and closes again once they have decided their last one.
  // Without this the tab and its panel would unmount while still selected,
  // leaving a blank page under a TabsList with nothing highlighted.
  React.useEffect(() => {
    if (tab === "approvals" && !mayApprove) setTab("queue");
  }, [tab, mayApprove]);

  // May this user decide THIS request? The general tier may decide any of them;
  // a named approver may decide only the one pointed at them. Every
  // Approve/Decline control and both approval mutations gate on this — public.task
  // RLS is a blanket authenticated policy, so this is the enforcement point.
  const mayDecideApproval = (task) =>
    canDecideApproval({ task, functionalRole, userId: user?.id });

  // Reimbursement requests can point at the requester's own earlier APPROVED purchase approval.
  const priorApprovalsForReimbursement = useMemo(
    () => (allTasks || []).filter((t) => t.task_type === TASK_TYPE_APPROVAL && t.status === "approved"
      && t.assigned_to === user?.id && t.approval_category !== REIMBURSEMENT_CATEGORY && t.approval_category !== "task_extension"),
    [allTasks, user?.id],
  );

  const queueCounts = {
    open: myQueue.length,
    late: myQueue.filter(isOverdue).length,
    sentBack: myQueue.filter((t) => t.status === "rework").length,
  };

  // Passive oversight visibility (from day zero, no alert/email/escalation
  // needed): overdue tasks belonging to OTHER people that the current user
  // reviews or assigned. View only.
  // Only the sees-all tier gets the passive oversight banner. For everyone else
  // the screen shows their own work only, so a banner about OTHER people's
  // overdue tasks (ones they assigned or review) has no place — it would be the
  // one spot a regular staffer still saw another person's task.
  const overseenOverdue = useMemo(
    () =>
      (canSeeAllTasks
        ? filterSnoozed(
          tasks.filter(
            (t) =>
              (t.reviewer_id === user?.id || t.assigned_by === user?.id) &&
              t.assigned_to !== user?.id &&
              isOverdue(t),
          ),
          { showSnoozed },
        )
        : []),
    [tasks, user?.id, showSnoozed, canSeeAllTasks],
  );

  if (tasksLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <TaskLinkNames.Provider value={linkNames}>
    <div>
      <PageHeader title="Tasks" description="Assign work, track it to done, and review before close.">
        <Button size="sm" onClick={() => openCreateDialog()} className="gap-1.5">
          <Plus className="w-4 h-4" /> New Task
        </Button>
      </PageHeader>

      {!isReadOnly && <div className="mt-2"><PhoneNotificationsCard hideWhenOn /></div>}

      {myCoverage.map((c) => (
        <div
          key={c.id}
          className="w-full mt-2 flex items-start gap-3 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-3"
        >
          <UserCheck className="w-5 h-5 text-indigo-600 flex-shrink-0 mt-0.5" />
          <div className="text-sm">
            <span className="font-semibold text-indigo-800">
              You are covering for {nameFor(c.covered_user_id)}
              {c.ends_on ? ` until ${formatCoverageDate(c.ends_on)}` : " until further notice"}.
            </span>
            <span className="text-indigo-700">
              {" "}Their open tasks are in your queue and their reviews are in your inbox.
              Anything you do is recorded under your name.
            </span>
            {c.note && <p className="text-xs text-indigo-700 mt-1">{c.note}</p>}
          </div>
        </div>
      ))}

      {overseenOverdue.length > 0 && (
        <button
          type="button"
          onClick={() => setTab("all")}
          className="w-full text-left mt-2 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 hover:bg-amber-100 transition-colors"
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0" />
          <div className="text-sm">
            <span className="font-semibold text-amber-800">
              {overseenOverdue.length} overdue {overseenOverdue.length === 1 ? "task" : "tasks"}
            </span>
            <span className="text-amber-700"> assigned by you or awaiting your review — view in All Tasks.</span>
          </div>
        </button>
      )}

      {/* Error Found routing is only healthy with EXACTLY ONE active holder of
          the operations token. Shown to whoever can fix it (platform admins)
          and whoever works the reports, so a broken route is never just an
          event row nobody reads. Same check as System Health. */}
      {(seesRoutingWarning || seesTaskRoutingWarning) && (
        <PhoneCollapse
          tone={seesRoutingWarning ? "red" : "amber"}
          summary={`Task routing needs attention (${(seesRoutingWarning ? 1 : 0) + (seesTaskRoutingWarning ? routingRowIssues.length : 0)})`}
        >
        <>
      {seesRoutingWarning && (
        <div className="w-full mt-2 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
          <Bug className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
          <div className="text-sm">
            <span className="font-semibold text-red-800">Possible-correction routing needs attention. </span>
            <span className="text-red-700">{routingWarning}</span>
          </div>
        </div>
      )}

      {/* Department / insurance routing: a seat that is unset or points at an
          inactive user. New tasks for it fall back to the platform owner; this
          says so to whoever can fix it. Same check as System Health. */}
      {seesTaskRoutingWarning && (
        <div className="w-full mt-2 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
          <Building2 className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="text-sm space-y-0.5">
            <span className="font-semibold text-amber-800">Task routing needs attention. </span>
            {routingRowIssues.map((r) => (
              <p key={r.key} className="text-amber-700">{taskRoutingIssueMessage(r)}</p>
            ))}
          </div>
        </div>
      )}

        </>
        </PhoneCollapse>
      )}

      {/* One switch for the whole page. Off (the default), a snoozed task is
          hidden from every list, count and badge here; on, it comes back with a
          "Snoozed until …" mark so it is obvious why it is in the list. */}
      <div className="flex items-center justify-end gap-3 mt-2 flex-wrap">
        <div className="flex items-center gap-2" data-testid="tasks-home-filter">
          <Label className="text-xs">Home</Label>
          <Select value={homeFilter} onValueChange={setHomeFilter}>
            <SelectTrigger className="w-56 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={HOME_FILTER_ALL}>All homes</SelectItem>
              {homeFilterOptions(tasks, facilities).map((f) => (
                <SelectItem key={f.id} value={f.id}>{f.home_number ? `#${f.home_number} ` : ""}{facilityLabel(f)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <input
            type="checkbox"
            className="w-3.5 h-3.5"
            checked={showSnoozed}
            onChange={(e) => setShowSnoozed(e.target.checked)}
          />
          Show snoozed
          {hiddenSnoozedCount > 0 && (
            <span className="text-muted-foreground">({hiddenSnoozedCount} hidden)</span>
          )}
        </label>
      </div>

      <ExtensionInboxCard />

      <Tabs value={tab} onValueChange={setTab} className="mt-2">
        <TabsList>
          <TabsTrigger value="queue" className="gap-1.5">
            <ListChecks className="w-4 h-4" /> My Queue
            {myQueue.length > 0 && <Badge className="ml-1 bg-primary/10 text-primary border-0">{myQueue.length}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="review" className="gap-1.5">
            <Inbox className="w-4 h-4" /> Review Inbox
            {reviewInbox.length > 0 && <Badge className="ml-1 bg-indigo-100 text-indigo-700 border-0">{reviewInbox.length}</Badge>}
          </TabsTrigger>
          {/* The general tier by role, OR anyone named on a pending request.
              Independent of the Coverage gate below, which reads the PLATFORM
              role. */}
          {mayApprove && (
            <TabsTrigger value="approvals" className="gap-1.5">
              <ShieldCheck className="w-4 h-4" /> Approvals
              {pendingApprovals.length > 0 && (
                <Badge className="ml-1 bg-amber-100 text-amber-700 border-0">{pendingApprovals.length}</Badge>
              )}
            </TabsTrigger>
          )}
          {showApprovalHistory && (
            <TabsTrigger value="approval-history" className="gap-1.5">
              <ShieldCheck className="w-4 h-4" /> Approval history
            </TabsTrigger>
          )}
          {/* Operations seat (or the platform owner) only — the people who
              close Error Found reports. */}
          {mayCloseErrors && (
            <TabsTrigger value="errors" className="gap-1.5">
              <Bug className="w-4 h-4" /> Possible corrections
              {openErrors.length > 0 && (
                <Badge className="ml-1 bg-red-100 text-red-700 border-0">{openErrors.length}</Badge>
              )}
            </TabsTrigger>
          )}
          {/* Operations seat or the exec tier — the people who may move a
              task. Pending requests from assignees land here. */}
          {mayReassign && (
            <TabsTrigger value="reassignments" className="gap-1.5">
              <Shuffle className="w-4 h-4" /> Reassignments
              {openReassignRequests.length > 0 && (
                <Badge className="ml-1 bg-amber-100 text-amber-700 border-0">{openReassignRequests.length}</Badge>
              )}
            </TabsTrigger>
          )}
          <TabsTrigger value="created" className="gap-1.5">
            <ListChecks className="w-4 h-4" /> Created by me
          </TabsTrigger>
          <TabsTrigger value="all" className="gap-1.5">
            <ListChecks className="w-4 h-4" /> All Tasks
          </TabsTrigger>
          {/* Month-to-date Anthem verification: counts + the month's rows. */}
          <TabsTrigger value="insurance" className="gap-1.5">
            <ClipboardCheck className="w-4 h-4" /> Insurance
          </TabsTrigger>
          {/* Exec tier only — the same gate RLS enforces on user_coverage writes. */}
          {mayManageCoverage && (
            <TabsTrigger value="coverage" className="gap-1.5">
              <UserCheck className="w-4 h-4" /> Coverage
            </TabsTrigger>
          )}
        </TabsList>

        {/* ── My Queue ─────────────────────────────────────────────────────── */}
        <TabsContent value="queue" className="mt-4">
          <div className="grid grid-cols-3 gap-4 mb-4">
            <CountCard label="Open" value={queueCounts.open} icon={ListChecks} color="text-blue-600" />
            <CountCard label="Late" value={queueCounts.late} icon={AlertTriangle} color="text-red-600" />
            <CountCard label="Sent back" value={queueCounts.sentBack} icon={Undo2} color="text-amber-600" />
          </div>
          {myQueue.length === 0 ? (
            <EmptyState text="Nothing in your queue. 🎉" />
          ) : (
            <GroupedTaskQueue
              tasks={myQueue}
              finishedTasks={finishedMine}
              userId={user?.id}
              focusTaskId={focusTaskId}
              isOverdue={isOverdue}
              onOpen={setDetailTaskId}
              renderCard={(t) => (
                <QueueCard
                  task={t}
                  coveringFor={coveringName(t.assigned_to)}
                  focused={t.id === focusTaskId}
                  daysSinceActivity={daysSinceActivityByTask[t.id]}
                  canAcknowledge={canAcknowledge({ task: t, userId: user?.id, coveredIds })}
                  pendingReassignment={pendingRequestFor(reassignRequests, t.id)}
                  canRequestReassignment={canRequestReassignment({
                    task: t, userId: user?.id, coveredIds, requests: reassignRequests,
                  })}
                  onAcknowledge={() => acknowledgeMutation.mutate(t)}
                  onRequestReassignment={(reason) => requestReassignMutation.mutate({ task: t, reason })}
                  onSubmit={(o) => submitMutation.mutate(filterOutcomeArg(o) ? { task: t, filterOutcome: filterOutcomeArg(o) } : t)}
                  onAttach={(file) => attachMutation.mutate({ task: t, file })}
                  onSnooze={(until) => snoozeMutation.mutate({ task: t, until })}
                  onOpen={() => setDetailTaskId(t.id)}
                  busy={
                    submitMutation.isPending ||
                    attachMutation.isPending ||
                    snoozeMutation.isPending ||
                    acknowledgeMutation.isPending ||
                    requestReassignMutation.isPending
                  }
                />
              )}
            />
          )}

          <RecentlyDecidedSection
            tasks={recentlyDecided}
            nameFor={nameFor}
            commentCounts={recentlyDecidedCommentCounts}
            onOpen={(id) => setDetailTaskId(id)}
          />
        </TabsContent>

        {/* ── Review Inbox ─────────────────────────────────────────────────── */}
        <TabsContent value="review" className="mt-4">
          {reviewInbox.length === 0 ? (
            <EmptyState text="No tasks awaiting your review." />
          ) : (
            <div className="space-y-3">
              {reviewInbox.map((t) => (
                <ReviewCard
                  key={t.id}
                  task={t}
                  assigneeName={nameFor(t.assigned_to)}
                  coveringFor={coveringName(t.reviewer_id)}
                  focused={t.id === focusTaskId}
                  daysSinceActivity={daysSinceActivityByTask[t.id]}
                  onApprove={() => approveMutation.mutate(t)}
                  onSendBack={(note) => sendBackMutation.mutate({ task: t, note })}
                  onAskQuestion={(question) => askQuestionMutation.mutate({ task: t, question })}
                  onOpen={() => setDetailTaskId(t.id)}
                  busy={
                    approveMutation.isPending ||
                    sendBackMutation.isPending ||
                    askQuestionMutation.isPending
                  }
                />
              ))}
            </div>
          )}
        </TabsContent>

        {/* ── Approvals (general tier, or named on a pending request) ──────── */}
        {mayApprove && (
          <TabsContent value="approvals" className="mt-4">
            <ApprovalsQueue
              approvals={pendingApprovals}
              allTasks={tasks}
              generalTier={isApprovalGeneralTier}
              canDecide={mayDecideApproval}
              nameFor={nameFor}
              focusTaskId={focusTaskId}
              onOpen={(id) => setDetailTaskId(id)}
              onApprove={(t) => approveApprovalMutation.mutate(t)}
              onDecline={(t, reason) => declineApprovalMutation.mutate({ task: t, reason })}
              onAskQuestion={(t, question) => askApprovalQuestionMutation.mutate({ task: t, question })}
              busy={
                approveApprovalMutation.isPending ||
                declineApprovalMutation.isPending ||
                askApprovalQuestionMutation.isPending
              }
            />
          </TabsContent>
        )}

        {showApprovalHistory && (
          <TabsContent value="approval-history" className="mt-4">
            <ApprovalHistory
              approvals={historyApprovals}
              nameFor={nameFor}
              staffNameFor={staffNameFor}
              residentNameFor={residentNameFor}
              onOpen={(id) => setDetailTaskId(id)}
            />
          </TabsContent>
        )}

        {/* ── Errors (Operations) ──────────────────────────────────────────── */}
        {mayCloseErrors && (
          <TabsContent value="errors" className="mt-4">
            <ErrorsQueue
              reports={openErrors}
              nameFor={nameFor}
              focusTaskId={focusTaskId}
              onOpen={(id) => setDetailTaskId(id)}
              onConfirmError={(t) => setCorrectionReport(t)}
              onNotAnError={(t) => notAnErrorMutation.mutate({ report: t })}
              madeByUsers={visibleUsers}
              userMap={userMap}
              onConfirmMadeBy={(t, madeBy) => confirmMadeByMutation.mutate({ task: t, madeBy })}
              onSetOutcome={(t, outcome) => setOutcomeMutation.mutate({ task: t, outcome })}
              onSetErrorType={(t, errorType) => setErrorTypeMutation.mutate({ task: t, errorType })}
              reviewReady={errorReviewReady}
              busy={
                confirmCorrectionMutation.isPending || notAnErrorMutation.isPending || confirmMadeByMutation.isPending
                || setOutcomeMutation.isPending || setErrorTypeMutation.isPending
              }
            />
          </TabsContent>
        )}

        {/* ── Reassignments (Operations / exec) ────────────────────────────── */}
        {mayReassign && (
          <TabsContent value="reassignments" className="mt-4">
            <ReassignmentsQueue
              requests={openReassignRequests}
              tasks={tasks}
              nameFor={nameFor}
              assignableUsers={assignableUsers}
              roleFor={roleFor}
              focusTaskId={focusTaskId}
              onOpen={(id) => setDetailTaskId(id)}
              onReassign={(t, request, newAssigneeId) =>
                reassignMutation.mutate({ task: t, request, newAssigneeId })
              }
              onDecline={(t, request, reason) =>
                declineReassignMutation.mutate({ task: t, request, reason })
              }
              busy={reassignMutation.isPending || declineReassignMutation.isPending}
            />
          </TabsContent>
        )}

        {/* ── Created by me ────────────────────────────────────────────────── */}
        <TabsContent value="created" className="mt-4">
          <AllTasksTable
            tasks={createdByMeTasks}
            activeUsers={allTasksAssignees}
            nameFor={nameFor}
            residentNameFor={residentNameFor}
            metrics={visibleMetrics}
            focusTaskId={focusTaskId}
            daysSinceActivityByTask={daysSinceActivityByTask}
            reassignRequests={reassignRequests}
            onOpen={(id) => setDetailTaskId(id)}
            showSnoozed={showSnoozed}
            onShowSnoozedChange={setShowSnoozed}
            mayCloseErrors={mayCloseErrors}
          />
        </TabsContent>

        {/* ── All Tasks ────────────────────────────────────────────────────── */}
        <TabsContent value="all" className="mt-4">
          <AllTasksTable
            tasks={ownTasks}
            activeUsers={allTasksAssignees}
            nameFor={nameFor}
            residentNameFor={residentNameFor}
            metrics={visibleMetrics}
            focusTaskId={focusTaskId}
            daysSinceActivityByTask={daysSinceActivityByTask}
            reassignRequests={reassignRequests}
            onOpen={(id) => setDetailTaskId(id)}
            showSnoozed={showSnoozed}
            onShowSnoozedChange={setShowSnoozed}
            mayCloseErrors={mayCloseErrors}
          />
        </TabsContent>

        {/* ── Insurance verification (month-to-date) ───────────────────────── */}
        <TabsContent value="insurance" className="mt-4">
          <InsuranceVerificationTab
            tasks={ownTasks}
            nameFor={nameFor}
            residentNameFor={residentNameFor}
            defaultAssigneeRow={routingRows.find((r) => r.seat === "default assignee")}
            onOpen={(id) => setDetailTaskId(id)}
          />
        </TabsContent>

        {/* ── Coverage (exec only) ─────────────────────────────────────────── */}
        {mayManageCoverage && (
          <TabsContent value="coverage" className="mt-4">
            <p className="text-sm text-muted-foreground mb-4">
              Coverage lets a designated backup see and work someone&rsquo;s task queue while
              they&rsquo;re out. It never reassigns a task, and every action the backup takes is
              recorded under the backup&rsquo;s own name.
            </p>
            <CoveragePanel
              rows={coverageRows}
              users={assignableUsers}
              nameFor={nameFor}
              createdById={actualUser?.id}
            />
          </TabsContent>
        )}
      </Tabs>

      <CreateTaskDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        activeUsers={assignableUsers}
        roleFor={roleFor}
        approverOptions={approverOptions}
        residents={residents}
        facilities={facilities}
        facilityForResident={facilityForResident}
        seed={createSeed}
        onSubmit={(form) => createMutation.mutate(form)}
        submitting={createMutation.isPending}
        routingWarning={routingWarning}
        departmentPreview={departmentPreview}
        errorMadeByUsers={visibleUsers}
        priorApprovals={priorApprovalsForReimbursement}
        showErrorType={errorReviewReady}
      />

      <PermitTaskDialog
        task={tasks.find((t) => t.id === detailTaskId && isPermitTask(t)) || null}
        open={!!detailTaskId && tasks.some((t) => t.id === detailTaskId && isPermitTask(t))}
        onOpenChange={(v) => {
          if (v) return;
          setDetailTaskId(null);
          if (searchParams.get("task")) {
            const next = new URLSearchParams(searchParams);
            next.delete("task");
            setSearchParams(next, { replace: true });
          }
        }}
      />
      <LicensingTaskDialog
        task={tasks.find((t) => t.id === detailTaskId && isLicensingTask(t)) || null}
        open={!!detailTaskId && tasks.some((t) => t.id === detailTaskId && isLicensingTask(t))}
        onOpenChange={(v) => {
          if (v) return;
          setDetailTaskId(null);
          if (searchParams.get("task")) {
            const next = new URLSearchParams(searchParams);
            next.delete("task");
            setSearchParams(next, { replace: true });
          }
        }}
      />
      <TaskDetailDialog
        siblingTasks={tasks}
        legalNameFor={legalNameFor}
        task={tasks.find((t) => t.id === detailTaskId && !isPermitTask(t) && !isLicensingTask(t)) || null}
        open={!!detailTaskId && !tasks.some((t) => t.id === detailTaskId && (isPermitTask(t) || isLicensingTask(t)))}
        onOpenChange={(v) => {
          if (v) return;
          setDetailTaskId(null);
          // Drop ?task so the focus effect above doesn't reopen the dialog we
          // just closed (and so a refresh doesn't reopen it either).
          if (searchParams.get("task")) {
            const next = new URLSearchParams(searchParams);
            next.delete("task");
            setSearchParams(next, { replace: true });
          }
        }}
        currentUser={user}
        functionalRole={functionalRole}
        nameFor={nameFor}
        assignableUsers={assignableUsers}
        userMap={userMap}
        roleFor={roleFor}
        approverOptions={approverOptions}
        residents={residents}
        facilities={facilities}
        facilityForResident={facilityForResident}
        daysSinceActivity={detailTaskId ? daysSinceActivityByTask[detailTaskId] : undefined}
        coveredIds={coveredIds}
        mayReassign={mayReassign}
        reassignRequests={reassignRequests}
        onAcknowledge={() => acknowledgeMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        onRequestReassignment={(reason) =>
          requestReassignMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), reason })
        }
        onReassign={(newAssigneeId, request) =>
          reassignMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), newAssigneeId, request })
        }
        onDeclineReassignment={(request, reason) =>
          declineReassignMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), request, reason })
        }
        onRecordOutcome={(outcome, note) =>
          recordOutcomeMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), outcome, note })
        }
        // Approval request decision controls (same gate + mutations as the
        // Approvals tab card).
        mayDecideApproval={mayDecideApproval}
        onApproveApproval={(t) => approveApprovalMutation.mutate(t)}
        onDeclineApproval={(t, reason) => declineApprovalMutation.mutate({ task: t, reason })}
        onAskApprovalQuestion={(t, question) => askApprovalQuestionMutation.mutate({ task: t, question })}
        onPostUpdate={(body, attachments) =>
          postUpdateMutation.mutateAsync({
            task: tasks.find((t) => t.id === detailTaskId),
            body,
            attachments,
          })
        }
        onEditComment={(comment, body) =>
          editCommentMutation.mutateAsync({ comment, body, taskId: detailTaskId })
        }
        onSubmit={(o) => {
          const t = tasks.find((x) => x.id === detailTaskId);
          submitMutation.mutate(filterOutcomeArg(o) ? { task: t, filterOutcome: filterOutcomeArg(o) } : t);
        }}
        onApprove={() => approveMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        onSendBack={(note) =>
          sendBackMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), note })
        }
        onAskQuestion={(question) =>
          askQuestionMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), question })
        }
        onRequestChange={(request) =>
          requestChangeMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), request })
        }
        onReopenTask={() => reopenMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        mayCloseErrors={mayCloseErrors}
        errorReviewReady={errorReviewReady}
        onConfirmError={() => setCorrectionReport(tasks.find((t) => t.id === detailTaskId) || null)}
        onNotAnError={() => notAnErrorMutation.mutate({ report: tasks.find((t) => t.id === detailTaskId) })}
        correctionStatusOf={(id) => tasks.find((t) => t.id === id)?.status ?? null}
        errorMadeByUsers={visibleUsers}
        onConfirmMadeBy={(madeBy) =>
          confirmMadeByMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), madeBy })
        }
        onSetErrorOutcome={(outcome) =>
          setOutcomeMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), outcome })
        }
        onSetErrorType={(errorType) =>
          setErrorTypeMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), errorType })
        }
        onEscalate={() => escalateMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        onSnooze={(until) =>
          snoozeMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), until })
        }
        onAttachToTask={(file) =>
          attachMutation.mutate({ task: tasks.find((t) => t.id === detailTaskId), file })
        }
        onEditTask={(form) =>
          editMutation.mutateAsync({ task: tasks.find((t) => t.id === detailTaskId), form })
        }
        onCancelTask={(reason) =>
          cancelMutation.mutateAsync({ task: tasks.find((t) => t.id === detailTaskId), reason })
        }
        onDeleteTask={() => deleteMutation.mutate(tasks.find((t) => t.id === detailTaskId))}
        busy={
          postUpdateMutation.isPending ||
          editCommentMutation.isPending ||
          submitMutation.isPending ||
          approveMutation.isPending ||
          sendBackMutation.isPending ||
          askQuestionMutation.isPending ||
          requestChangeMutation.isPending ||
          reopenMutation.isPending ||
          escalateMutation.isPending ||
          snoozeMutation.isPending ||
          attachMutation.isPending ||
          editMutation.isPending ||
          cancelMutation.isPending ||
          deleteMutation.isPending ||
          confirmCorrectionMutation.isPending ||
          notAnErrorMutation.isPending ||
          confirmMadeByMutation.isPending ||
          acknowledgeMutation.isPending ||
          requestReassignMutation.isPending ||
          reassignMutation.isPending ||
          declineReassignMutation.isPending ||
          recordOutcomeMutation.isPending ||
          approveApprovalMutation.isPending ||
          declineApprovalMutation.isPending ||
          askApprovalQuestionMutation.isPending
        }
      />
      {/* "Confirmed error" dialog — Operations only. The header shows who
          reported it and who made the error; neither is copied into the task. */}
      {mayCloseErrors && correctionReport && (
        <ConfirmCorrectionDialog
          open
          onOpenChange={(v) => { if (!v) setCorrectionReport(null); }}
          report={correctionReport}
          users={assignableUsers}
          nameFor={nameFor}
          userLabel={displayName}
          rolesFor={rolesForRouting}
          reporterName={nameFor(correctionReport.assigned_to)}
          madeByName={errorMadeByDisplay(correctionReport, nameFor)?.name}
          busy={confirmCorrectionMutation.isPending}
          onConfirm={(payload) => confirmCorrectionMutation.mutate(payload)}
        />
      )}
    </div>
    </TaskLinkNames.Provider>
  );
}

// ── Small building blocks ───────────────────────────────────────────────────
function CountCard({ label, value, icon: Icon, color }) {
  return (
    <Card>
      <CardContent className="pt-6 text-center">
        <Icon className={`w-5 h-5 mx-auto mb-1 ${color}`} />
        <p className="text-3xl font-bold">{value}</p>
        <p className="text-xs text-muted-foreground mt-1">{label}</p>
      </CardContent>
    </Card>
  );
}

function EmptyState({ text }) {
  return (
    <Card className="border-emerald-200 bg-emerald-50">
      <CardContent className="p-8 text-center">
        <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
        <p className="text-sm font-semibold text-emerald-700">{text}</p>
      </CardContent>
    </Card>
  );
}

// `task` is optional — pass it wherever it is on hand so an approval request
// reads "Awaiting approval" / "Declined" instead of the generic task wording.
function StatusBadge({ task, status }) {
  const st = status ?? task?.status;
  return (
    <Badge className={`border-0 ${STATUS_BADGE[st] || "bg-slate-100 text-slate-600"}`}>
      {statusLabelFor(task || { status: st })}
    </Badge>
  );
}

// The distinct marker for an approval request: what kind, and for how much.
// Renders nothing on an ordinary task.
function ApprovalBadge({ task }) {
  if (!isApprovalRequest(task)) return null;
  return (
    <>
      <Badge className="border-0 bg-purple-100 text-purple-700 gap-1 inline-flex items-center">
        <ShieldCheck className="w-3 h-3" /> Approval request
      </Badge>
      <Badge className="border-0 bg-purple-50 text-purple-700">
        {approvalCategoryLabel(task.approval_category)} ·{" "}
        {formatApprovalAsk(task)}
      </Badge>
    </>
  );
}

// The distinct marker for an Error Found report. Renders nothing on any other task.
function ErrorFoundBadge({ task }) {
  if (!isErrorFound(task)) return null;
  return (
    <>
      <Badge className="border-0 bg-red-100 text-red-700 gap-1 inline-flex items-center">
        <Bug className="w-3 h-3" /> Possible correction
      </Badge>
      {/* No Corrected / Not corrected badge: the reporter is never told the
          outcome, and Operations reads "Fixed" off the correction task. */}
    </>
  );
}

// "Correction needed" — the label on the fixer's card. The task is otherwise an
// ordinary task; the chip is plain text and links nowhere (it must never fetch
// or open the source report).
function CorrectionNeededChip({ task }) {
  if (!isCorrectionNeededTask(task)) return null;
  return (
    <Badge className="border-0 bg-red-100 text-red-700 gap-1 inline-flex items-center">
      <Bug className="w-3 h-3" /> {CORRECTION_NEEDED_LABEL}
    </Badge>
  );
}

// Read-receipt state. Renders nothing where no receipt is owed (the creator
// is the assignee, or the task is closed) — the control and the mark are
// hidden entirely for a task someone created for themselves.
function AckBadge({ task }) {
  if (!needsAcknowledgment(task)) return null;
  if (isAcknowledged(task)) {
    return (
      <Badge className="border-0 bg-emerald-50 text-emerald-700 gap-1 inline-flex items-center" title="The assignee has seen this task">
        <Eye className="w-3 h-3" /> Acknowledged
      </Badge>
    );
  }
  if (!isUnacknowledged(task)) return null;
  return (
    <Badge className="border-0 bg-slate-100 text-slate-600 gap-1 inline-flex items-center" title="The assignee has not acknowledged this task yet">
      <Eye className="w-3 h-3" /> Not acknowledged
    </Badge>
  );
}

// The routing record for a task that arrived through a department. Stays on
// the task for life, whoever it is redirected to later.
function DepartmentChip({ task }) {
  if (!task?.department) return null;
  return (
    <Badge
      className="border-0 bg-cyan-100 text-cyan-800 gap-1 inline-flex items-center"
      title={`Handed to the ${departmentLabel(task.department)} department and routed to its default assignee`}
    >
      <Building2 className="w-3 h-3" /> {departmentLabel(task.department)}
    </Badge>
  );
}

// "The assignee has asked for this to move." Shown while a request is open.
function ReassignPendingBadge({ request }) {
  if (!request) return null;
  return (
    <Badge className="border-0 bg-amber-100 text-amber-800 gap-1 inline-flex items-center" title={`Reassignment requested: ${request.reason}`}>
      <Shuffle className="w-3 h-3" /> Reassignment requested
    </Badge>
  );
}

// The distinct marker for a monthly insurance verification, plus its outcome
// once one is recorded. Renders nothing on any other task.
function VerificationBadge({ task }) {
  if (!isInsuranceVerification(task)) return null;
  const outcome = task.verification_outcome;
  const tone =
    outcome === "active" ? "bg-emerald-50 text-emerald-700"
      : outcome === "lapsed" ? "bg-red-100 text-red-700"
        : outcome ? "bg-amber-50 text-amber-700" : null;
  return (
    <>
      <Badge className="border-0 bg-sky-100 text-sky-800 gap-1 inline-flex items-center">
        <ClipboardCheck className="w-3 h-3" /> Insurance verification
        {task.verification_period ? ` · ${periodLabel(task.verification_period)}` : ""}
      </Badge>
      {tone && <Badge className={`border-0 ${tone}`}>{outcomeLabel(outcome)}</Badge>}
    </>
  );
}

// The permanent record that Operations closed an error report. Shown on any
// closed report; a reopen clears error_closed_by, so nothing renders then.
function ErrorClosedByLine({ task, nameFor }) {
  if (!isErrorFound(task) || !task.error_closed_by || task.status !== "approved") return null;
  return (
    <p className="text-xs text-emerald-700 mt-0.5">
      Closed by {nameFor(task.error_closed_by)} on {fmtApprovalWhen(task.closed_at || task.reviewed_at)}
    </p>
  );
}

// The permanent record that the approval existed. Shown on any granted request;
// a decline leaves approved_by null, so nothing renders.
//
// The year is deliberately included (fmtWhen, used everywhere else on this page,
// omits it): this line outlives the current month and is the thing someone reads
// back a year later to establish that the approval happened.
function ApprovedByLine({ task, nameFor }) {
  // status is checked too, not just the column: a reopened request has its
  // approved_by cleared (see reopenMutation), and this makes the display correct
  // even for a row where that cleanup did not happen.
  if (!isApprovalRequest(task) || !task.approved_by || task.status !== "approved") return null;
  return (
    <p className="text-xs font-medium text-emerald-700 mt-1">
      Approved by {nameFor(task.approved_by)} on {fmtApprovalWhen(task.closed_at || task.reviewed_at)}
    </p>
  );
}

function PriorityBadge({ priority }) {
  return (
    <Badge className={`border-0 ${PRIORITY_BADGE[priority] || PRIORITY_BADGE.normal}`}>
      {priority}
    </Badge>
  );
}

// Route to view a single source record, or null when the app has no
// id-addressable route for that entity type yet.
//
//  • billing_profile — a billing profile has no route of its own; it lives on
//    the resident's billing tab. The link therefore needs the TASK (for
//    resident_id), not just the source id, and it opens the authorization
//    editor directly so an auth_renewal task is one click from the field it is
//    asking someone to fill in.
//  • timecard — there is still no per-timecard record route
//    (/timecard-approval is a review queue, not a single-timecard view), so
//    this returns null and the chip renders as a plain label.
//  • birthday_report — the Monday "Send weekly birthday list" task. Its source
//    id is only a per-week key, so the week comes from the due date: due
//    Friday → the report for the Monday after it.
function sourceEntityRoute(type, _id, task) {
  if (type === "billing_profile") return billingAuthorizationHref(task?.resident_id);
  if (type === "birthday_report") {
    const week = weekForTaskDueDate(task?.due_date);
    return week ? `${BIRTHDAY_REPORT_PATH}?week=${week}` : BIRTHDAY_REPORT_PATH;
  }
  if (type === "check_deposit") return _id ? `${CHECK_DEPOSITS_PATH}?id=${_id}` : CHECK_DEPOSITS_PATH;
  // A civil penalty: accounting seats open it on Civil Penalties, everyone else on the home's visits tab.
  if (type === "facility_visit_civil_penalty") {
    if (task?.__canPayPenalties) return _id ? `${CIVIL_PENALTIES_PATH}?id=${_id}` : CIVIL_PENALTIES_PATH;
    return task?.facility_id ? `/care-home?facility_id=${task.facility_id}&tab=visits` : null;
  }
  return null;
}

// Display-only chip naming where a source-linked task came from. It surfaces
// the linkage the migration adds — it does NOT create source-linked tasks (that
// flow lives in the origin lane).
const SOURCE_CHIP_LABEL = {
  timecard: { label: "From timecard", linked: "Open the source timecard", plain: "Raised from a timecard" },
  billing_profile: {
    label: "From billing profile",
    linked: "Open this resident's billing profile authorization",
    plain: "Raised from a billing profile",
  },
  birthday_report: {
    label: "Birthday report",
    linked: "Open the Weekly Birthday Report for this task's week",
    plain: "Weekly birthday list task",
  },
  check_deposit: {
    label: "Check deposit",
    linked: "Open this check in Check Deposits",
    plain: "Mobile deposit a posted check",
  },
  facility_visit_civil_penalty: {
    label: "Civil penalty",
    linked: "Open this civil penalty",
    plain: "Civil penalty from a licensing visit",
  },
};

function SourceChip({ task }) {
  const { functionalRole, additionalRoles = [] } = useAuth();
  const copy = SOURCE_CHIP_LABEL[task?.source_entity_type];
  if (!copy) return null;
  // Never offer a link straight into an Access Denied panel.
  const to = (task.source_entity_type === "birthday_report" && !canViewBirthdayReport(functionalRole))
    || (task.source_entity_type === "check_deposit" && !canUseCheckDeposits(functionalRole, additionalRoles))
    ? null
    : sourceEntityRoute(task.source_entity_type, task.source_entity_id,
      { ...task, __canPayPenalties: canPayCivilPenalties(functionalRole, additionalRoles) });
  const cls = "border-0 bg-violet-100 text-violet-700 gap-1 inline-flex items-center";
  const inner = (
    <>
      <Link2 className="w-3 h-3" /> {copy.label}
    </>
  );
  if (to) {
    return (
      <Link to={to} className="no-underline" onClick={(e) => e.stopPropagation()}>
        <Badge className={`${cls} hover:bg-violet-200`} title={copy.linked}>{inner}</Badge>
      </Link>
    );
  }
  return <Badge className={cls} title={copy.plain}>{inner}</Badge>;
}

// Humanise a detector's alert_type for the "Auto" chip tooltip:
// 'ach_enrollment_gap' -> 'ACH enrollment gap'. Generic on purpose — a detector
// added later gets a readable tooltip without anyone editing this file.
const DETECTOR_ACRONYMS = { ach: "ACH", llc: "LLC", pcp: "PCP", sba: "SBA" };
export function humaniseAlertType(alertType) {
  const raw = String(alertType || "").trim();
  if (!raw) return "";
  const words = raw.split("_").filter(Boolean).map((w) => DETECTOR_ACRONYMS[w.toLowerCase()] || w);
  if (words.length === 0) return "";
  const [first, ...rest] = words;
  const head = DETECTOR_ACRONYMS[first.toLowerCase()] ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return [head, ...rest].join(" ");
}

// Where an auto-raised task's work is actually done, when the app has a screen
// dedicated to it.
//
// ACH enrollment gaps are the case that matters: the work belongs on ACH
// Setups, and triggers on staff_llc_ach_enrollment keep the task in step with
// what happens there. The task is only a NOTIFICATION that the screen was
// missed — so this is a POINTER and nothing else. The chip deliberately gains
// no action of its own; adding one would make the task a second place to do
// the same job, which is exactly what was being fixed.
//
// Since Sep 2026 the database keeps ONE rollup task (ach_enrollment_gap_rollup)
// covering every open gap, so the pointer is simply the ACH Setups screen. The
// older per-worker tasks (ach_enrollment_gap) are all closed but still render
// in history, and point at the same screen.
function autoTaskWorkHref(task) {
  if (task?.task_type === "ach_enrollment_gap_rollup") return ACH_SETUP_PATH;
  if (task?.task_type === "ach_enrollment_gap") return ACH_SETUP_PATH;
  return null;
}

// "Auto" chip for a task the system raised from a system_alert, rather than a
// person typing it in. The detector's alert_type rides along on task_type (set by
// promote_alerts_to_tasks), so naming the detector costs no extra query.
//
// Why it matters on screen: these tasks appear in someone's list overnight with
// nobody's name attached to the decision. The chip is the answer to "where did
// this come from?", and the tooltip says which check produced it.
function AutoChip({ task }) {
  const { user } = useAuth();
  // 'system_alert' is what promote_alerts_to_tasks writes; 'auto' is what the
  // ACH rollup maintainer (sync_ach_setup_rollup_task) writes. Both are the
  // system, not a person.
  if (task?.source !== "system_alert" && task?.source !== "auto") return null;
  const detector = humaniseAlertType(task?.task_type);
  const base = "border-0 bg-amber-100 text-amber-800 gap-1 inline-flex items-center";
  const inner = (
    <>
      <Bot className="w-3 h-3" /> Auto
    </>
  );

  // Gated on the same predicate that guards the route itself, so the chip never
  // offers a seat a link straight into an Access Denied panel.
  const href = canAccessAchSetup(user?.role) ? autoTaskWorkHref(task) : null;
  if (href) {
    return (
      <Link to={href} className="no-underline" onClick={(e) => e.stopPropagation()}>
        <Badge className={`${base} hover:bg-amber-200`} title="Open ACH Setups — the screen where this is actioned">
          {inner}
        </Badge>
      </Link>
    );
  }

  return (
    <Badge
      className={base}
      title={detector ? `Raised automatically by the ${detector} check` : "Raised automatically by a system check"}
    >
      {inner}
    </Badge>
  );
}

// Linked-record chips for a task's optional resident_id / facility_id. Each
// navigates to the record it names. A home is shown by NAME ("Golden
// Residence") — never "#21", never its LLC code. Names come from the page-level
// resolvers via TaskLinkNames, so no card has to carry the lookup maps.
// "Who's fixing this?" on a hand-made Maintenance request, for Maintenance members and leadership (the database checks again).
function MaintenanceRequestRouting({ taskId }) {
  const { access } = useOverseerAccess({ enabled: true });
  return <RequestRoutingPanel taskId={taskId} canRoute={canSeeRepairQueue(access)} />;
}

function TaskLinkChips({ task }) {
  const { residentNameFor, facilityNameFor, canOpenResident, canOpenFacility } =
    React.useContext(TaskLinkNames);
  // Maintenance members and leadership pick who fixes a walkthrough repair (and make vendor work orders)
  // in the Repairs list on the care-home Today tab; this chip takes them straight to this repair there.
  // Only walkthrough tasks that went to Maintenance are repairs; resident files (LIC 602 / 603A / 625), caregiver lists and the other
  // walkthrough follow-ups stay with the overseer and get no Maintenance chips.
  const isRepairTask = useIsRepairTask(task?.facility_id ? task : null);
  const isWalkthroughRepairLink = !!(task?.facility_id && task?.task_type === "walkthrough_item" && isRepairTask);
  // A hand-made Maintenance request with a home is in the same Repairs list.
  const isRequestLink = !!(task?.facility_id && task?.task_type === "maintenance_request");
  const { access: repairAccess } = useOverseerAccess({ enabled: isWalkthroughRepairLink || isRequestLink });
  if (!task?.resident_id && !task?.facility_id) return null;
  // A link whose record hasn't loaded (or was deleted) still renders — the chip
  // is the evidence the task IS linked, so it never silently disappears.
  const residentName = residentNameFor(task.resident_id) || "Resident";
  const facilityName = facilityNameFor(task.facility_id) || "Home";
  return (
    <>
      {task.resident_id && (
        <LinkChip
          to={canOpenResident ? `/residents/${task.resident_id}` : null}
          tone="bg-sky-100 text-sky-700"
          hoverTone="hover:bg-sky-200"
          title={canOpenResident ? "Open this resident" : "Linked to this resident"}
        >
          <User className="w-3 h-3" /> {residentName}
        </LinkChip>
      )}
      {task.facility_id && (
        <LinkChip
          to={canOpenFacility ? `/facilities/${task.facility_id}` : null}
          tone="bg-teal-100 text-teal-700"
          hoverTone="hover:bg-teal-200"
          title={canOpenFacility ? "Open this home" : "Linked to this home"}
        >
          <Home className="w-3 h-3" /> {facilityName}
        </LinkChip>
      )}
      {isWalkthroughRepairLink && (
        <LinkChip to={maintenanceTabUrl(task.facility_id)} tone="bg-amber-100 text-amber-800" hoverTone="hover:bg-amber-200" title="Open this home's Maintenance tab">
          <Wrench className="w-3 h-3" /> Maintenance tab
        </LinkChip>
      )}
      {(isWalkthroughRepairLink || isRequestLink) && canSeeRepairQueue(repairAccess) && (
        <LinkChip to={repairReviewUrl(task.facility_id, task.id)} tone="bg-orange-100 text-orange-800" hoverTone="hover:bg-orange-200" title="Pick who fixes this repair, or add it to a vendor work order">
          <Wrench className="w-3 h-3" /> Who's fixing this?
        </LinkChip>
      )}
    </>
  );
}

// A chip that becomes a link only when `to` is set — the same shape SourceChip
// uses for an entity with no route. No `to` → a plain, non-clickable badge.
function LinkChip({ to, tone, hoverTone, title, children }) {
  const base = `border-0 gap-1 inline-flex items-center ${tone}`;
  if (!to) return <Badge className={base} title={title}>{children}</Badge>;
  return (
    <Link to={to} className="no-underline" onClick={(e) => e.stopPropagation()}>
      <Badge className={`${base} ${hoverTone}`} title={title}>{children}</Badge>
    </Link>
  );
}

// The descriptive fields on an Error Found report. Shown on the queue card,
// the Errors tab card and the detail dialog; the text fields render only when
// set (they are optional). "Made by" renders on the Errors tab card and the
// detail dialog (where `nameFor` is passed), as "Not specified" when blank.
// The type renders when set. The review outcome renders ONLY with
// `showOutcome` (Operations) — the reporter never sees it on screen.
function ErrorFacts({ task, nameFor, showOutcome = false, correction = null }) {
  if (!isErrorFound(task)) return null;
  // "Made by" always renders (as "Not specified" when blank) wherever a name
  // resolver is supplied, so Operations can see at a glance whether it is set.
  const madeBy = nameFor ? errorMadeByDisplay(task, nameFor) : null;
  const typeLabel = errorTypeLabel(task.error_type);
  if (!task.error_what_wrong && !task.error_what_affected && !madeBy && !typeLabel && !showOutcome) return null;
  return (
    <div className="text-xs mt-1 space-y-0.5">
      {showOutcome && (
        <p>
          <span className="font-medium">Review:</span> {errorReviewOutcomeLabel(errorReviewOutcome(task))}
          {task.error_review_decided_by && nameFor && (
            <span className="text-muted-foreground">
              {" "}· by {nameFor(task.error_review_decided_by)} on {fmtApprovalWhen(task.error_review_decided_at)}
            </span>
          )}
        </p>
      )}
      {showOutcome && correction && (
        <p><span className="font-medium">Correction:</span> {correction}</p>
      )}
      {typeLabel && (
        <p><span className="font-medium">Type:</span> {typeLabel}</p>
      )}
      {task.error_what_wrong && (
        <p><span className="font-medium">What was wrong:</span> {task.error_what_wrong}</p>
      )}
      {task.error_what_affected && (
        <p><span className="font-medium">What it affected:</span> {task.error_what_affected}</p>
      )}
      {madeBy && (
        <p>
          <span className="font-medium">Made by:</span>{" "}
          <span className={madeBy.specified ? "" : "text-muted-foreground"}>{madeBy.name}</span>
          <span className="text-muted-foreground">
            {/* "confirmed by X" is Operations' record; the reporter never sees it. */}
            {showOutcome && madeBy.confirmed ? ` · confirmed by ${madeBy.confirmedBy}` : madeBy.specified && !madeBy.confirmed ? " · reporter's guess" : ""}
          </span>
        </p>
      )}
    </div>
  );
}

// Operations' review panel on a possible correction.
//
// OPEN report: the two decisions. "Confirmed error" opens the correction
// dialog (it closes the report and creates the fixer's task); "Not an error"
// closes it and creates nothing. Both are first-wins in the database.
// CLOSED report (closed before correction tracking): the Part A record-keeping
// buttons, unchanged — they close nothing and create nothing.
// Rendered ONLY for canCloseErrorFound — the caller gates it.
function ErrorReviewControls({ task, onSetOutcome, onSetErrorType, busy, open = false, onConfirmError, onNotAnError }) {
  const outcome = errorReviewOutcome(task);
  const decided = outcome !== ERROR_REVIEW_NEEDS_REVIEW;
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
      {open ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium">Review:</span>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => onConfirmError?.()}
            title="A real error. Opens a form to create the correction task and close this report."
          >
            Confirmed error
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onNotAnError?.()}
            title="Not an error. Closes this report and creates nothing."
          >
            Not an error
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium">Review:</span>
          <Button
            size="sm"
            variant={outcome === ERROR_REVIEW_CONFIRMED ? "default" : "outline"}
            disabled={busy || outcome === ERROR_REVIEW_CONFIRMED}
            onClick={() => onSetOutcome?.(ERROR_REVIEW_CONFIRMED)}
            title="Record that this was a real error. This does not close the report."
          >
            Confirmed error
          </Button>
          <Button
            size="sm"
            variant={outcome === ERROR_REVIEW_NOT_AN_ERROR ? "default" : "outline"}
            disabled={busy || outcome === ERROR_REVIEW_NOT_AN_ERROR}
            onClick={() => onSetOutcome?.(ERROR_REVIEW_NOT_AN_ERROR)}
            title="Record that this was not an error. This does not close the report."
          >
            Not an error
          </Button>
          {decided && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onSetOutcome?.(ERROR_REVIEW_NEEDS_REVIEW)}
              className="text-xs text-muted-foreground hover:text-foreground underline"
            >
              Back to needs review
            </button>
          )}
        </div>
      )}
      {onSetErrorType && (
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium">Type:</span>
          <Select
            value={task.error_type || "__none__"}
            onValueChange={(v) => onSetErrorType(v === "__none__" ? "" : v)}
            disabled={busy}
          >
            <SelectTrigger className="h-8 text-xs w-72"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">Not set</SelectItem>
              {ERROR_TYPE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

// "Who made the error?" picker on an open report, for Operations. Save confirms
// (or changes) the person via onConfirmMadeBy and does NOT close the report.
// There is no "Corrected?" switch and no Close button any more: an open report
// is decided with Confirmed error / Not an error (ErrorReviewControls).
function ErrorCloseControls({ task, canClose, busy, madeByUsers = [], onConfirmMadeBy }) {
  const [madeBy, setMadeBy] = useState(task.error_made_by || "");
  React.useEffect(() => setMadeBy(task.error_made_by || ""), [task.id, task.error_made_by]);
  const madeByDirty = madeBy !== (task.error_made_by || "");
  const madeByConfirmed = !!(task.error_made_by_confirmed_by && task.error_made_by_confirmed_at);
  if (!canClose || !onConfirmMadeBy) return null;
  return (
    <div className="space-y-2 rounded-md border border-red-200 bg-red-50 px-3 py-2">
      <div>
        <Label className="text-xs">Who made the error? <span className="text-muted-foreground">(optional)</span></Label>
        <div className="flex items-center gap-2 mt-1">
          <div className="flex-1 min-w-0">
            <StaffCombobox users={madeByUsers} value={madeBy} onChange={setMadeBy} disabled={busy} />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || (!madeByDirty && madeByConfirmed)}
            onClick={() => onConfirmMadeBy(madeBy)}
            title="Record who made the error. This does not close the report."
          >
            {madeByDirty ? "Save" : "Confirm"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// Error Found reports per month, for reporting. OPERATIONS ONLY — the caller
// renders it only for canCloseErrorFound. Computed from the rows already on the
// page. Fixed comes from the correction task's status. Fixed + Fix in progress
// + Confirmed (closed before correction tracking) always equals Confirmed.
function ErrorsByMonth({ tasks }) {
  const rows = useMemo(() => errorFoundByMonth(tasks), [tasks]);
  if (rows.length === 0) return null;
  return (
    <Card className="mb-4">
      <CardContent className="pt-5">
        <p className="text-xs font-semibold text-muted-foreground mb-2 inline-flex items-center gap-1.5">
          <Bug className="w-3.5 h-3.5" /> Corrections found by month
        </p>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead className="text-right">Reported</TableHead>
                <TableHead className="text-right">Confirmed</TableHead>
                <TableHead className="text-right">Fixed</TableHead>
                <TableHead className="text-right">Fix in progress</TableHead>
                <TableHead className="text-right">{ERROR_STAGE_LABELS.before_tracking}</TableHead>
                <TableHead className="text-right">Not an error</TableHead>
                <TableHead className="text-right">Needs review</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.month}>
                  <TableCell className="text-sm">{monthLabel(r.month)}</TableCell>
                  <TableCell className="text-sm text-right">{r.reported}</TableCell>
                  <TableCell className="text-sm text-right">{r.confirmed}</TableCell>
                  <TableCell className="text-sm text-right">{r.fixed}</TableCell>
                  <TableCell className="text-sm text-right">{r.inProgress}</TableCell>
                  <TableCell className="text-sm text-right">{r.beforeTracking}</TableCell>
                  <TableCell className="text-sm text-right">{r.notAnError}</TableCell>
                  <TableCell className="text-sm text-right">{r.needsReview}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

// "Corrections by person" — OPERATIONS ONLY (the caller gates it). Counts
// CONFIRMED errors only, by the person who made the error and by type.
function CorrectionsByPerson({ tasks, nameFor }) {
  const data = useMemo(() => errorFoundByPerson(tasks), [tasks]);
  if (data.confirmed === 0) return null;
  const typeName = (t) => (t === "not_set" ? "Type not set" : errorTypeLabel(t) || t);
  return (
    <Card className="mb-4" data-testid="corrections-by-person">
      <CardContent className="pt-5">
        <p className="text-xs font-semibold text-muted-foreground mb-2 inline-flex items-center gap-1.5">
          <Bug className="w-3.5 h-3.5" /> Corrections by person
        </p>
        <p className="text-xs text-muted-foreground mb-2">
          Confirmed errors only, by the person who made the error.
        </p>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead className="text-right">Confirmed</TableHead>
                <TableHead>By type</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.people.map((r) => (
                <TableRow key={r.personId || "none"}>
                  <TableCell className="text-sm">
                    {r.personId ? nameFor(r.personId) : "Not specified"}
                    {r.beforeTracking > 0 && (
                      <div className="text-xs text-muted-foreground">
                        {r.beforeTracking} {ERROR_STAGE_LABELS.before_tracking.toLowerCase()}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-right">{r.confirmed}</TableCell>
                  <TableCell className="text-xs">
                    {Object.entries(r.byType).map(([t, n]) => `${typeName(t)}: ${n}`).join(" · ")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-muted-foreground mt-2">
          By type: {Object.entries(data.byType).map(([t, n]) => `${typeName(t)} ${n}`).join(" · ")}
        </p>
      </CardContent>
    </Card>
  );
}

// "Recently decided" — the requester's own approval requests decided in the last
// 14 days (approved or denied). A record, so an outcome stays visible after its
// alert is cleared. Each row opens the task's detail (and its comment thread).
// "Denied" is the repo's status='rework' outcome of a decline; the decliner is
// not stored on the row, so only approvals show a "by …" attribution.
function RecentlyDecidedSection({ tasks, nameFor, commentCounts = {}, onOpen }) {
  if (!tasks || tasks.length === 0) return null;
  const fmtDecided = (iso) => {
    try {
      return iso ? format(new Date(iso), "MMM d, yyyy") : "";
    } catch {
      return "";
    }
  };
  return (
    <div className="mt-6">
      <p className="text-xs font-semibold text-muted-foreground mb-2 inline-flex items-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5" /> Recently decided
      </p>
      <div className="space-y-2">
        {tasks.map((t) => {
          const approved = t.status === "approved";
          const deciderName = approved && t.approved_by ? nameFor(t.approved_by) : null;
          const amount =
            t.approval_amount == null ? null : formatApprovalAsk({ ...t, approval_recurrence: null });
          const decidedAt = fmtDecided(t.closed_at || t.reviewed_at);
          const count = commentCounts[t.id] || 0;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onOpen?.(t.id)}
              className="w-full text-left rounded-lg border border-border bg-background px-4 py-3 hover:bg-muted/50 transition-colors flex items-center gap-3 flex-wrap"
            >
              <Badge
                className={
                  approved
                    ? "bg-emerald-100 text-emerald-700 border-0"
                    : "bg-red-100 text-red-700 border-0"
                }
              >
                {approved ? "Approved" : "Denied"}
              </Badge>
              <span className="font-medium">{t.title}</span>
              {amount && <span className="text-sm text-muted-foreground">{amount}</span>}
              <div className="flex-1" />
              {deciderName && (
                <span className="text-xs text-muted-foreground">by {deciderName}</span>
              )}
              {decidedAt && (
                <span className="text-xs text-muted-foreground">{decidedAt}</span>
              )}
              <span
                className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                title={`${count} comment${count === 1 ? "" : "s"}`}
              >
                <MessageSquare className="w-3.5 h-3.5" /> {count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AttachmentsRow({ task }) {
  const files = Array.isArray(task.attachments) ? task.attachments : [];
  if (files.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 mt-2">
      {files.map((f, i) => (
        <TaskAttachmentLink
          key={i}
          file={f}
          className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline bg-blue-50 rounded px-2 py-1"
        >
          <Paperclip className="w-3 h-3" /> {f.name || "attachment"}
        </TaskAttachmentLink>
      ))}
    </div>
  );
}

// Quiet "no update in N days" marker. Display only — no alert, no email, no
// escalation. Shown for open (non-terminal) tasks whose Postgres-derived
// days_since_activity is >= 3.
function SilenceMarker({ status, daysSinceActivity }) {
  const terminal = status === "approved" || status === "cancelled";
  if (terminal || daysSinceActivity == null || daysSinceActivity < 3) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title="No comment or status change recently">
      <Clock className="w-3 h-3" /> no update in {daysSinceActivity} day{daysSinceActivity === 1 ? "" : "s"}
    </span>
  );
}

// Card footer: attach a file, open the discussion thread, and put the task down
// until a date (snooze). Snooze is offered only where a handler is passed.
function CardFooterActions({ task, onAttach, onOpen, onSnooze, busy, children }) {
  return (
    <div className="flex flex-wrap items-center gap-3 mt-3">
      <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground">
        <Paperclip className="w-3.5 h-3.5" /> Attach
        <input
          type="file"
          accept={TASK_ATTACHMENT_ACCEPT}
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onAttach(file);
            e.target.value = "";
          }}
        />
      </label>
      <button
        type="button"
        onClick={onOpen}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <MessageSquare className="w-3.5 h-3.5" /> Open thread / post update
      </button>
      {onSnooze && <SnoozeMenu task={task} onSnooze={onSnooze} busy={busy} variant="link" />}
      {children}
    </div>
  );
}

/**
 * Marks a card that only reached this queue through a coverage window. It is
 * deliberately loud: the viewer is acting on someone else's work, and every
 * action they take will be recorded under their own name.
 */
function CoveringBadge({ coveringFor }) {
  if (!coveringFor) return null;
  return (
    <Badge className="bg-indigo-100 text-indigo-700 border-0 gap-1">
      <UserCheck className="w-3 h-3" /> Covering for {coveringFor}
    </Badge>
  );
}

function QueueCard({
  task, coveringFor, focused, daysSinceActivity, onSubmit, onAttach, onSnooze, onOpen, busy,
  canAcknowledge: mayAck = false, onAcknowledge,
  pendingReassignment = null, canRequestReassignment: mayRequestReassign = false, onRequestReassignment,
}) {
  if (isLicensingTask(task)) return <LicensingQueueCard task={task} focused={focused} onOpen={onOpen} />;
  if (isPermitTask(task)) return <PermitQueueCard task={task} focused={focused} onOpen={onOpen} />;
  if (isLegalTask(task)) return <LegalQueueCard task={task} focused={focused} onOpen={onOpen} />;
  return (
    <StandardQueueCard
      task={task} coveringFor={coveringFor} focused={focused} daysSinceActivity={daysSinceActivity}
      onSubmit={onSubmit} onAttach={onAttach} onSnooze={onSnooze} onOpen={onOpen} busy={busy}
      canAcknowledge={mayAck} onAcknowledge={onAcknowledge}
      pendingReassignment={pendingReassignment} canRequestReassignment={mayRequestReassign}
      onRequestReassignment={onRequestReassignment}
    />
  );
}

// A lawsuit review task in My Queue: shared by the executive team, worked from
// the Lawsuits page. No submit / acknowledge / reassign / snooze — Log update
// moves its date; Resolve closes it.
function LegalQueueCard({ task, focused, onOpen }) {
  const overdue = isOverdue(task);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onOpen} className="font-semibold hover:underline text-left">{task.title}</button>
              <Badge variant="secondary">Shared · executive team</Badge>
              {overdue && (
                <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                  <Clock className="w-3 h-3" /> Overdue
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {task.assigned_to
                ? `Due ${task.due_date || "—"} · worked from the Licensing page`
                : `Next review ${task.due_date || "—"} · any one update moves it for everyone`}
            </p>
          </div>
          <Button size="sm" asChild className="gap-1.5 self-start">
            <Link to={legalCaseHref(task, { log: true })}>Log update</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// A permit review task in My Queue: shared by the executive team, worked from
// the Permits & Projects page. Log update moves its date; Resolve / Remove
// close it.
function PermitQueueCard({ task, focused, onOpen }) {
  const overdue = isOverdue(task);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onOpen} className="font-semibold hover:underline text-left">{task.title}</button>
              <Badge variant="secondary">Permit / project · shared</Badge>
              {overdue && (
                <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                  <Clock className="w-3 h-3" /> Overdue
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {task.assigned_to
                ? `Due ${task.due_date || "—"} · worked from the Licensing page`
                : `Next review ${task.due_date || "—"} · any one update moves it for everyone`}
            </p>
          </div>
          <Button size="sm" asChild className="gap-1.5 self-start">
            <Link to={permitItemHref(task, { log: true })}>Log update</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// A licensing review task in My Queue: shared by everyone with Licensing
// access, worked from the Licensing page. Log update moves its date; Resolve /
// Remove close it.
function LicensingQueueCard({ task, focused, onOpen }) {
  const overdue = isOverdue(task);
  const qc = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const [marking, setMarking] = React.useState(false);
  const canMarkDone = canMarkLicensingTaskDone(task, user?.id);
  const markDone = async () => {
    setMarking(true);
    try {
      await markDatedTaskDone(task.id);
      qc.invalidateQueries({ queryKey: ["tasks"] });
      toast({ title: "Marked done" });
    } catch (e) {
      toast({ title: "Could not mark it done", description: e?.message || "Try again.", variant: "destructive" });
    } finally {
      setMarking(false);
    }
  };
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onOpen} className="font-semibold hover:underline text-left">{task.title}</button>
              <Badge variant="secondary">{task.assigned_to ? "Licensing · assigned" : "Licensing · shared"}</Badge>
              {overdue && (
                <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                  <Clock className="w-3 h-3" /> Overdue
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {task.assigned_to
                ? `Due ${task.due_date || "—"} · worked from the Licensing page`
                : `Next review ${task.due_date || "—"} · any one update moves it for everyone`}
            </p>
          </div>
          <div className="flex gap-2 self-start">
            {canMarkDone && (
              <Button size="sm" onClick={markDone} disabled={marking} className="gap-1.5">
                {marking ? "Saving..." : "Mark done"}
              </Button>
            )}
            <Button size="sm" variant={canMarkDone ? "outline" : "default"} asChild className="gap-1.5">
              <Link to={licensingItemHref(task, { log: true })}>Log update</Link>
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function StandardQueueCard({
  task, coveringFor, focused, daysSinceActivity, onSubmit, onAttach, onSnooze, onOpen, busy,
  canAcknowledge: mayAck = false, onAcknowledge,
  pendingReassignment = null, canRequestReassignment: mayRequestReassign = false, onRequestReassignment,
}) {
  const overdue = isOverdue(task);
  // Inline "where does this belong?" input for a reassignment request.
  const [requesting, setRequesting] = useState(false);
  const [reassignReason, setReassignReason] = useState("");
  // An insurance verification is worked from the detail dialog (outcome +
  // note); the queue card only points there.
  const verification = isInsuranceVerification(task);
  // An approval request has no reviewer, and submitMutation treats "no reviewer"
  // as self-close — so an unguarded button here would set status='approved' with
  // no exec involved. Suppressed for EVERYONE who can reach this card: the
  // requester and, under a coverage window, their backup. Closing one is the
  // Approvals tab's job alone.
  const approval = isApprovalRequest(task);
  // An Error Found report sits on the reporter's list read-only for the same
  // reason: it has no reviewer, and only Operations closes it.
  const errorReport = isErrorFound(task);
  // Reviewer = assignee: "Mark done" closes it outright (no review round trip).
  const selfCloses = selfClosesOnSubmit(task);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5 max-md:p-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col">
          <div className="min-w-0 max-md:w-full">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={onOpen}
                className="font-semibold hover:underline text-left"
              >
                {task.title}
              </button>
              <PriorityBadge priority={task.priority} />
              <StatusBadge task={task} />
              <ApprovalBadge task={task} />
              <ErrorFoundBadge task={task} />
              <CorrectionNeededChip task={task} />
              <VerificationBadge task={task} />
              <DepartmentChip task={task} />
              <SourceChip task={task} />
              <AutoChip task={task} />
              <TaskLinkChips task={task} />
              <CoveringBadge coveringFor={coveringFor} />
              <AckBadge task={task} />
              <ReassignPendingBadge request={pendingReassignment} />
              <SnoozedBadge task={task} />
              {overdue && (
                <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                  <Clock className="w-3 h-3" /> Overdue
                </Badge>
              )}
              <SilenceMarker status={task.status} daysSinceActivity={daysSinceActivity} />
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
            </p>
            {task.description && (
              <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">{task.description}</p>
            )}
            <WalkthroughTaskPhotos task={task} />
            {isFilterTask(task) && task.status === "approved" && task.review_note && (
              <p className="text-xs text-emerald-700 mt-1">✓ {task.review_note}</p>
            )}
            {task.task_type === "birthday_report" && task.status === "approved" && task.review_note && (
              <p className="text-xs text-emerald-700 mt-1">✓ {task.review_note}</p>
            )}
            {task.status === "rework" && task.review_note && (
              <p className="text-xs text-red-600 mt-1">
                {approval ? "✕ Declined: " : "↩ Reviewer: "}
                {task.review_note}
              </p>
            )}
            {/* The reviewer is optional, so the hint says how THIS task closes:
                no reviewer → Mark done closes it (src/lib/taskCloseHint.js). */}
            <p className="text-xs text-muted-foreground mt-1">
              Due {task.due_date || "—"}
              {taskCloseHint(task, { approval, errorReport, verification, selfCloses })}
            </p>
            {pendingReassignment && (
              <p className="text-xs text-amber-700 mt-1">
                Reassignment requested — awaiting Operations. This stays with you, and stays due, until they act.
              </p>
            )}
            {errorReport && <ErrorFacts task={task} />}
            <AttachmentsRow task={task} />
          </div>
          <div className="flex flex-col gap-2 flex-shrink-0 items-end max-md:w-full max-md:flex-row max-md:flex-wrap max-md:items-stretch max-md:[&>*]:flex-1">
            {task.task_type === "placement_approval" && (
              <Button size="sm" onClick={onOpen} className="gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> Review &amp; decide
              </Button>
            )}
            {isFilterTask(task) && !approval && !errorReport && !verification && (
              <>
                <Button size="sm" onClick={() => onSubmit("replaced")} disabled={busy} className="gap-1.5">
                  <CheckCircle2 className="w-4 h-4" /> {FILTER_OUTCOMES.replaced}
                </Button>
                <Button size="sm" variant="outline" onClick={() => onSubmit("not_needed")} disabled={busy} className="gap-1.5">
                  {FILTER_OUTCOMES.not_needed}
                </Button>
              </>
            )}
            {task.task_type === "civil_penalty_payment" && (
              <Button size="sm" asChild className="gap-1.5">
                <Link to={task.source_entity_id ? `${CIVIL_PENALTIES_PATH}?id=${task.source_entity_id}` : CIVIL_PENALTIES_PATH}>
                  <CheckCircle2 className="w-4 h-4" /> Record payment
                </Link>
              </Button>
            )}
            {!isFilterTask(task) && !approval && !errorReport && !verification && task.task_type !== "placement_approval"
              && task.task_type !== "civil_penalty_payment" && (
              <Button size="sm" onClick={onSubmit} disabled={busy} className="gap-1.5">
                {task.reviewer_id && !selfCloses ? (
                  <>
                    <Send className="w-4 h-4" /> Submit
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" /> Mark done
                  </>
                )}
              </Button>
            )}
            {verification && (
              <Button size="sm" onClick={onOpen} disabled={busy} className="gap-1.5">
                <ClipboardCheck className="w-4 h-4" /> Record outcome
              </Button>
            )}
            {/* One click, no dialog. A read receipt — it unlocks nothing and
                blocks nothing. Hidden where the creator is the assignee. */}
            {mayAck && (
              <Button size="sm" variant="outline" onClick={onAcknowledge} disabled={busy} className="gap-1.5"
                title="Let the creator know you have seen this. Changes nothing else.">
                <Eye className="w-4 h-4" /> Acknowledge
              </Button>
            )}
          </div>
        </div>
        <CardFooterActions
          task={task}
          onAttach={onAttach}
          onOpen={onOpen}
          onSnooze={onSnooze}
          busy={busy}
        >
          {mayRequestReassign && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setRequesting((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              title="Ask Operations to move this task. It stays with you until they do."
            >
              <Shuffle className="w-3.5 h-3.5" /> Request reassignment
            </button>
          )}
        </CardFooterActions>
        {mayRequestReassign && requesting && (
          <div className="mt-3 space-y-1">
            <div className="flex items-center gap-2">
              <Input
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                placeholder="Where do you think this belongs, and why? (required)"
                className="h-9 text-sm"
              />
              <Button
                size="sm"
                disabled={busy || !reassignReason.trim()}
                onClick={() => {
                  onRequestReassignment?.(reassignReason.trim());
                  setReassignReason("");
                  setRequesting(false);
                }}
              >
                Send request
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Goes to Operations. Nothing moves until they reassign it — the task stays on your
              list with its current due date.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ReviewCard({
  task, assigneeName, coveringFor, focused, daysSinceActivity,
  onApprove, onSendBack, onAskQuestion, onOpen, busy,
}) {
  const [note, setNote] = useState("");
  const [sendingBack, setSendingBack] = useState(false);
  // "Ask a question" uses the same inline-input pattern as "Send back", and the
  // two are mutually exclusive so only one input is ever open.
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5 max-md:p-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col">
          <div className="min-w-0 max-md:w-full">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={onOpen}
                className="font-semibold hover:underline text-left"
              >
                {task.title}
              </button>
              <PriorityBadge priority={task.priority} />
              <SourceChip task={task} />
              <AutoChip task={task} />
              <TaskLinkChips task={task} />
              <CoveringBadge coveringFor={coveringFor} />
              <SnoozedBadge task={task} />
              {task.rework_count > 0 && (
                <Badge className="bg-amber-100 text-amber-700 border-0">rework ×{task.rework_count}</Badge>
              )}
              <SilenceMarker status={task.status} daysSinceActivity={daysSinceActivity} />
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
            </p>
            {task.description && (
              <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">{task.description}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              Submitted by {assigneeName} · due {task.due_date || "—"}
            </p>
            <AttachmentsRow task={task} />
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground mt-2"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Open thread / post update
            </button>
          </div>
          <div className="flex flex-col gap-2 flex-shrink-0 max-md:w-full max-md:flex-row max-md:flex-wrap max-md:[&>*]:flex-1">
            <Button size="sm" onClick={onApprove} disabled={busy} className="gap-1.5 bg-emerald-600 hover:bg-emerald-700">
              <CheckCircle2 className="w-4 h-4" /> Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => { setSendingBack((v) => !v); setAsking(false); }}
              className="gap-1.5"
            >
              <Undo2 className="w-4 h-4" /> Send back
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => { setAsking((v) => !v); setSendingBack(false); }}
              className="gap-1.5"
              title="Ask the assignee something without sending the task back"
            >
              <MessageSquare className="w-4 h-4" /> Ask a question
            </Button>
          </div>
        </div>
        {sendingBack && (
          <div className="mt-3 flex items-center gap-2">
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why is this going back? (required)"
              className="h-9 text-sm"
            />
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || !note.trim()}
              onClick={() => onSendBack(note.trim())}
            >
              Send back
            </Button>
          </div>
        )}
        {asking && (
          <div className="mt-3 space-y-1">
            <div className="flex items-center gap-2">
              <Input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="What do you need to know? (required)"
                className="h-9 text-sm"
              />
              <Button
                size="sm"
                disabled={busy || !question.trim()}
                onClick={() => {
                  onAskQuestion(question.trim());
                  setQuestion("");
                  setAsking(false);
                }}
              >
                Send question
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              This is not a rework — it does not count against the assignee.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Per-person cycle-time rollups, computed from the v_task_metrics view: average
// days to close, on-time %, rework rate, and count currently overdue. Read-only.
function PerPersonRollup({ metrics, nameFor }) {
  const rows = useMemo(() => {
    const byPerson = new Map();
    for (const m of metrics) {
      const id = m.assignee;
      if (!id) continue;
      if (!byPerson.has(id)) byPerson.set(id, []);
      byPerson.get(id).push(m);
    }
    const out = [];
    for (const [id, list] of byPerson) {
      const closed = list.filter((m) => m.closed_at != null && m.days_to_close != null);
      const avgClose = closed.length
        ? closed.reduce((s, m) => s + Number(m.days_to_close || 0), 0) / closed.length
        : null;
      const onTime = closed.length
        ? Math.round((100 * closed.filter((m) => Number(m.days_late || 0) === 0).length) / closed.length)
        : null;
      const reworkRate = list.length
        ? Math.round((100 * list.filter((m) => Number(m.rework_count || 0) > 0).length) / list.length)
        : 0;
      const overdue = list.filter((m) => m.is_overdue === true).length;
      out.push({
        id,
        name: nameFor(id),
        total: list.length,
        avgClose: avgClose == null ? null : Math.round(avgClose * 10) / 10,
        onTime,
        reworkRate,
        overdue,
      });
    }
    return out.sort((a, b) => b.overdue - a.overdue || a.name.localeCompare(b.name));
  }, [metrics, nameFor]);

  if (rows.length === 0) return null;

  return (
    <Card className="mb-4">
      <CardContent className="pt-5">
        <p className="text-sm font-semibold mb-3">Per-person performance</p>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead className="text-right">Tasks</TableHead>
                <TableHead className="text-right">Avg days to close</TableHead>
                <TableHead className="text-right">On-time %</TableHead>
                <TableHead className="text-right">Rework rate</TableHead>
                <TableHead className="text-right">Overdue now</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.name}</TableCell>
                  <TableCell className="text-right text-sm">{r.total}</TableCell>
                  <TableCell className="text-right text-sm">{r.avgClose == null ? "—" : r.avgClose}</TableCell>
                  <TableCell className="text-right text-sm">{r.onTime == null ? "—" : `${r.onTime}%`}</TableCell>
                  <TableCell className="text-right text-sm">{r.reworkRate}%</TableCell>
                  <TableCell className={`text-right text-sm ${r.overdue > 0 ? "text-red-600 font-semibold" : ""}`}>
                    {r.overdue}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Approvals queue ─────────────────────────────────────────────────────────
// The pending approval requests this user may work, oldest first. Two different
// lists reach this component:
//   • general tier      — every pending request, targeted ones floated to top
//   • named approver    — only the requests naming them
// Either way the first Approve or Decline resolves a request for everyone (the
// conditional update in claimApprovalDecision is what makes that safe — see the
// mutations above), and `canDecide` decides per row whether the controls render.
// The Errors tab — every open Error Found report, oldest first, for the
// Operations seat. Deciding one (Confirmed error / Not an error) is first-wins
// in the database.
function ErrorsQueue({
  reports, nameFor, focusTaskId, onOpen, onConfirmError, onNotAnError, busy,
  madeByUsers = [], userMap, onConfirmMadeBy, onSetOutcome, onSetErrorType, reviewReady = false,
}) {
  if (reports.length === 0) {
    return <EmptyState text="No possible corrections waiting. 🎉" />;
  }
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Possible corrections submitted by the team, waiting for Operations to review. Choose
        &ldquo;Confirmed error&rdquo; to create the correction task, or &ldquo;Not an error&rdquo; to close it.
      </p>
      {reports.map((t) => (
        <ErrorReportCard
          key={t.id}
          task={t}
          reporterName={nameFor(t.assigned_to)}
          focused={t.id === focusTaskId}
          onOpen={() => onOpen?.(t.id)}
          onConfirmError={() => onConfirmError?.(t)}
          onNotAnError={() => onNotAnError?.(t)}
          nameFor={nameFor}
          madeByUsers={withCurrentUser(madeByUsers, userMap, t.error_made_by)}
          onConfirmMadeBy={(madeBy) => onConfirmMadeBy?.(t, madeBy)}
          onSetOutcome={(outcome) => onSetOutcome?.(t, outcome)}
          onSetErrorType={(errorType) => onSetErrorType?.(t, errorType)}
          reviewReady={reviewReady}
          busy={busy}
        />
      ))}
    </div>
  );
}

function ErrorReportCard({
  task, reporterName, focused, onOpen, onConfirmError, onNotAnError, busy,
  nameFor, madeByUsers = [], onConfirmMadeBy, onSetOutcome, onSetErrorType, reviewReady = false,
}) {
  const age = approvalAgeDays(task);
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onOpen} className="font-semibold hover:underline text-left">
                {task.title}
              </button>
              <ErrorFoundBadge task={task} />
              <PriorityBadge priority={task.priority} />
              <TaskLinkChips task={task} />
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              reported by <span className="font-medium text-foreground">{reporterName}</span>
              {age == null ? "" : ` · ${age === 0 ? "today" : `${age} day${age === 1 ? "" : "s"} ago`}`}
              {task.due_date ? ` · due ${task.due_date}` : ""}
            </p>
            <ErrorFacts task={task} nameFor={nameFor} showOutcome={reviewReady} />
            {task.description && (
              <p className="text-sm mt-2 whitespace-pre-wrap">{task.description}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
            </p>
            <AttachmentsRow task={task} />
            <div className="mt-3">
              <ErrorReviewControls
                task={task}
                open
                onConfirmError={onConfirmError}
                onNotAnError={onNotAnError}
                onSetOutcome={onSetOutcome}
                onSetErrorType={reviewReady ? onSetErrorType : undefined}
                busy={busy}
              />
            </div>
            <div className="mt-2">
              <ErrorCloseControls
                task={task}
                canClose
                busy={busy}
                madeByUsers={madeByUsers}
                onConfirmMadeBy={onConfirmMadeBy}
              />
            </div>
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground mt-2"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Open thread
            </button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Reassignment requests (Operations / exec) ───────────────────────────────
// Every open request, oldest first. Deciding one is first-wins
// (claimReassignmentDecision). The task itself is untouched until "Reassign".
function ReassignmentsQueue({
  requests, tasks, nameFor, assignableUsers, roleFor, focusTaskId,
  onOpen, onReassign, onDecline, busy,
}) {
  const taskById = useMemo(() => Object.fromEntries((tasks || []).map((t) => [t.id, t])), [tasks]);
  if (requests.length === 0) {
    return <EmptyState text="No reassignment requests waiting. 🎉" />;
  }
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Assignees asking for a task to be moved. Nothing has moved yet: each task is still with
        the person who asked, still due when it was due. Reassign it, or decline with a reason —
        either way they are told.
      </p>
      {requests.map((r) => {
        const t = taskById[r.task_id];
        if (!t) return null;
        return (
          <ReassignmentRequestCard
            key={r.id}
            request={r}
            task={t}
            nameFor={nameFor}
            assignableUsers={assignableUsers}
            roleFor={roleFor}
            focused={t.id === focusTaskId}
            onOpen={() => onOpen?.(t.id)}
            onReassign={(newAssigneeId) => onReassign(t, r, newAssigneeId)}
            onDecline={(reason) => onDecline(t, r, reason)}
            busy={busy}
          />
        );
      })}
    </div>
  );
}

function ReassignmentRequestCard({
  request, task, nameFor, assignableUsers, roleFor, focused, onOpen, onReassign, onDecline, busy,
}) {
  const age = approvalAgeDays({ created_at: request.requested_at });
  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5">
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" onClick={onOpen} className="font-semibold hover:underline text-left">
            {task.title}
          </button>
          <PriorityBadge priority={task.priority} />
          <StatusBadge task={task} />
          <DepartmentChip task={task} />
          <TaskLinkChips task={task} />
          {isOverdue(task) && (
            <Badge className="bg-red-100 text-red-700 border-0 gap-1">
              <Clock className="w-3 h-3" /> Overdue
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          Currently with <span className="font-medium text-foreground">{nameFor(task.assigned_to)}</span>
          {" · requested by "}
          <span className="font-medium text-foreground">{nameFor(request.requested_by)}</span>
          {age == null ? "" : ` · ${age === 0 ? "today" : `${age} day${age === 1 ? "" : "s"} ago`}`}
          {task.due_date ? ` · due ${task.due_date}` : ""}
        </p>
        <p className="text-sm mt-2">
          <span className="font-medium">Where they think it belongs:</span> {request.reason}
        </p>
        <p className="text-xs text-muted-foreground mt-1">
          <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
        </p>
        <div className="mt-3">
          <ReassignDecisionControls
            task={task}
            nameFor={nameFor}
            assignableUsers={assignableUsers}
            roleFor={roleFor}
            busy={busy}
            onReassign={onReassign}
            onDecline={onDecline}
          />
        </div>
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground mt-2"
        >
          <MessageSquare className="w-3.5 h-3.5" /> Open thread
        </button>
      </CardContent>
    </Card>
  );
}

// Reassign-to picker + decline-with-reason. `onDecline` is optional: without
// a pending request (plain reassignment / department redirect from the detail
// dialog) there is nothing to decline and only the picker renders.
function ReassignDecisionControls({ task, nameFor, assignableUsers, roleFor, busy, onReassign, onDecline }) {
  const [target, setTarget] = useState("");
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const options = (assignableUsers || []).filter((u) => u.id !== task.assigned_to);
  return (
    <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger className="h-9 w-64 text-sm"><SelectValue placeholder="Reassign to…" /></SelectTrigger>
          <SelectContent>
            {options.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                <div className="flex flex-col">
                  <span>{displayName(u)}</span>
                  <span className="text-xs text-muted-foreground">{roleFor?.(u)}</span>
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          disabled={busy || !target}
          onClick={() => { onReassign?.(target); setTarget(""); }}
          className="gap-1.5"
        >
          <Shuffle className="w-4 h-4" /> Reassign
        </Button>
        {onDecline && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining((v) => !v)} className="gap-1.5">
            <ThumbsDown className="w-4 h-4" /> Decline
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          Currently with {nameFor(task.assigned_to)}.
        </span>
      </div>
      {onDecline && declining && (
        <div className="flex items-center gap-2">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is it staying where it is? (required — the requester is told)"
            className="h-9 text-sm"
          />
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || !reason.trim()}
            onClick={() => { onDecline(reason.trim()); setReason(""); setDeclining(false); }}
          >
            Decline
          </Button>
        </div>
      )}
    </div>
  );
}

// Detail-dialog reassignment section. Three audiences, one panel:
//   • the requester (or anyone) sees the open request and that it is waiting;
//   • Operations / exec decide it, or reassign outright with no request;
//   • the assignee files a request when none is open.
function ReassignmentPanel({
  task, request, nameFor, assignableUsers, userMap, roleFor,
  canDecide, canRequest, busy, onRequest, onReassign, onDecline,
}) {
  const [reason, setReason] = useState("");
  const [showRequest, setShowRequest] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  // The picker is the assignable set plus whoever holds the task now (so a
  // since-excluded holder still resolves by name in "Currently with").
  const pickerUsers = useMemo(() => {
    const list = [...(assignableUsers || [])];
    const id = task?.assigned_to;
    if (id && userMap?.[id] && !list.some((u) => u.id === id)) list.push(userMap[id]);
    return list;
  }, [assignableUsers, userMap, task?.assigned_to]);

  return (
    <div className="space-y-2 max-md:flex max-md:flex-col max-md:items-start max-md:gap-3 max-md:space-y-0 max-md:[&>div]:w-full">
      {request && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
          <p className="font-medium text-amber-900 inline-flex items-center gap-1.5">
            <Shuffle className="w-4 h-4" /> Reassignment requested by {nameFor(request.requested_by)} on {fmtWhen(request.requested_at)}
          </p>
          <p className="text-amber-900 mt-1">{request.reason}</p>
          <p className="text-xs text-amber-800 mt-1">
            The task is still with {nameFor(task.assigned_to)} and still due {task.due_date || "—"}. It moves only when Operations reassigns it.
          </p>
        </div>
      )}
      {request && canDecide && (
        <ReassignDecisionControls
          task={task}
          nameFor={nameFor}
          assignableUsers={pickerUsers}
          roleFor={roleFor}
          busy={busy}
          onReassign={onReassign}
          onDecline={onDecline}
        />
      )}
      {!request && canDecide && (
        showReassign ? (
          <ReassignDecisionControls
            task={task}
            nameFor={nameFor}
            assignableUsers={pickerUsers}
            roleFor={roleFor}
            busy={busy}
            onReassign={onReassign}
          />
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowReassign(true)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            title={task.department ? "Redirect this department task to someone else" : "Move this task to someone else"}
          >
            <Shuffle className="w-3.5 h-3.5" /> {task.department ? "Redirect to someone else" : "Reassign"}
          </button>
        )
      )}
      {!request && canRequest && (
        showRequest ? (
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Where do you think this belongs, and why? (required)"
                className="h-9 text-sm"
              />
              <Button
                size="sm"
                disabled={busy || !reason.trim()}
                onClick={() => { onRequest?.(reason.trim()); setReason(""); setShowRequest(false); }}
              >
                Send request
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Goes to Operations. Nothing moves until they reassign it — the task stays on your list
              with its current due date.
            </p>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowRequest(true)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            title="Ask Operations to move this task. It stays with you until they do."
          >
            <Shuffle className="w-3.5 h-3.5" /> Request reassignment
          </button>
        )
      )}
    </div>
  );
}

// ── Insurance verification ──────────────────────────────────────────────────
// Outcome + note. Recording it closes the task (recordOutcomeMutation); the
// trigger refuses a close without it, so this is the only door.
function VerificationOutcomePanel({ task, busy, onRecord }) {
  const [outcome, setOutcome] = useState("");
  const [note, setNote] = useState("");
  const noteRequired = !!outcome && outcome !== VERIFICATION_OUTCOME_ACTIVE;
  const canRecord = !!outcome && !busy && (!noteRequired || note.trim());
  return (
    <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-3 space-y-2">
      <p className="text-sm font-medium text-sky-900 inline-flex items-center gap-1.5">
        <ClipboardCheck className="w-4 h-4" /> Record the Anthem verification outcome
        {task.verification_period ? ` for ${periodLabel(task.verification_period)}` : ""}
      </p>
      <div className="flex flex-wrap gap-3">
        {VERIFICATION_OUTCOMES.map((o) => (
          <label key={o.value} className="inline-flex items-center gap-1.5 text-sm cursor-pointer" title={o.hint}>
            <input
              type="radio"
              name={`verification-outcome-${task.id}`}
              value={o.value}
              checked={outcome === o.value}
              onChange={() => setOutcome(o.value)}
              disabled={busy}
            />
            {o.label}
          </label>
        ))}
      </div>
      <Textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={noteRequired ? "What did Anthem say? (required for this outcome)" : "Note (optional) — e.g. confirmation number, who you spoke to."}
        rows={2}
        className="text-sm bg-white"
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!canRecord} onClick={() => onRecord?.(outcome, note.trim())} className="gap-1.5">
          <CheckCircle2 className="w-4 h-4" /> Record and close
        </Button>
        <span className="text-xs text-muted-foreground">
          Recording the outcome closes this task. There is no other way to close it.
        </span>
      </div>
    </div>
  );
}

// Month-to-date view: verified / outstanding / lapsed counts, and the month's
// rows. The COUNTS come from insurance_verification_month_summary() (SECURITY
// DEFINER — correct even when the viewer cannot see every row); the ROW LIST
// is whatever this viewer can read. Pre-migration the rpc fails and the
// client-side rollup (verificationRollup) carries the counts instead.
function InsuranceVerificationTab({ tasks, nameFor, residentNameFor, defaultAssigneeRow, onOpen }) {
  const { canOpenResident } = React.useContext(TaskLinkNames);
  const periods = useMemo(() => verificationPeriods(tasks), [tasks]);
  const currentPeriod = periodOf();
  const [period, setPeriod] = useState(currentPeriod);
  const periodOptions = useMemo(
    () => (periods.includes(currentPeriod) ? periods : [currentPeriod, ...periods]),
    [periods, currentPeriod],
  );
  const local = useMemo(() => verificationRollup(tasks, period), [tasks, period]);

  const { data: summary } = useQuery({
    queryKey: ["insurance-verification-summary", period],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("insurance_verification_month_summary", { p_period: period });
      if (error) throw error;
      return Array.isArray(data) ? data[0] || null : data || null;
    },
    staleTime: 15000,
    retry: false,
  });

  const n = (server, fallback) => (summary && server != null ? Number(server) : fallback);
  const raised = n(summary?.raised, local.raised);
  const verified = n(summary?.verified_active, local.verifiedActive);
  const lapsed = n(summary?.lapsed, local.lapsed);
  const unable = n(summary?.unable_to_verify, local.unableToVerify);
  const outstanding = n(summary?.outstanding, local.outstanding);
  const targets = summary?.targets != null ? Number(summary.targets) : null;
  const notYetRaised = targets != null && period === currentPeriod ? Math.max(0, targets - raised) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground flex-1 min-w-[16rem]">
          Anthem requires monthly confirmation that coverage is still active. One task per affected
          MasterCare billing profile is raised automatically, spread over the first five business
          days of the month, and closes when its outcome is recorded.
        </p>
        <div className="flex items-center gap-2">
          <Label className="text-xs">Month</Label>
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-44 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {periodOptions.map((p) => (
                <SelectItem key={p} value={p}>{periodLabel(p)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {defaultAssigneeRow && defaultAssigneeRow.status !== "ok" && (
        <p className="text-xs text-red-600">{taskRoutingIssueMessage(defaultAssigneeRow)}</p>
      )}
      {defaultAssigneeRow?.status === "ok" && (
        <p className="text-xs text-muted-foreground">
          New verification tasks go to {displayName(defaultAssigneeRow.user)} (Admin Users → Task routing).
        </p>
      )}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <CountCard label="Verified active" value={verified} icon={CheckCircle2} color="text-emerald-600" />
        <CountCard label="Outstanding" value={outstanding} icon={Clock} color="text-amber-600" />
        <CountCard label="Lapsed" value={lapsed} icon={AlertTriangle} color="text-red-600" />
        <CountCard label="Unable to verify" value={unable} icon={HelpCircle} color="text-slate-600" />
        <CountCard
          label={notYetRaised != null ? `Raised (${notYetRaised} still to come)` : "Raised"}
          value={raised}
          icon={ClipboardCheck}
          color="text-sky-600"
        />
      </div>

      {local.rows.length === 0 ? (
        <EmptyState text={period === currentPeriod ? "No verification tasks raised yet this month." : "No verification tasks for this month."} />
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Resident</TableHead>
                <TableHead>Assignee</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Note</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {local.rows.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="text-sm">
                    <button type="button" onClick={() => onOpen?.(t.id)} className="font-medium hover:underline text-left">
                      {residentNameFor?.(t.resident_id) || t.client_name || "Resident"}
                    </button>
                    {t.resident_id && canOpenResident && (
                      <div>
                        <Link to={`/residents/${t.resident_id}?tab=insurance`} className="text-xs text-blue-600 hover:underline">
                          Insurance tab
                        </Link>
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{nameFor(t.assigned_to)}</TableCell>
                  <TableCell className={`text-sm ${isOverdue(t) ? "text-red-600 font-medium" : ""}`}>{t.due_date || "—"}</TableCell>
                  <TableCell><StatusBadge task={t} /></TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-xs truncate" title={t.verification_note || ""}>
                    {t.verification_note || "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}

function ApprovalsQueue({
  approvals, allTasks = [], generalTier = true, canDecide, nameFor, focusTaskId,
  onOpen, onApprove, onDecline, onAskQuestion, busy,
}) {
  if (approvals.length === 0) {
    return <EmptyState text="No approval requests waiting. 🎉" />;
  }
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {generalTier
          ? "Every executive sees this list. The first decision closes the request — whoever gets here second will be told it was already actioned."
          : "These requests were sent to you by name. The first decision closes the request — if someone gets here first you will be told it was already actioned."}
      </p>
      {approvals.map((t) => (
        <ApprovalRequestCard
          key={t.id}
          task={t}
          duplicates={duplicateReimbursements(t, allTasks)}
          requesterName={nameFor(t.assigned_to)}
          targetedApproverName={t.requested_approver_id ? nameFor(t.requested_approver_id) : null}
          canDecide={canDecide ? canDecide(t) : true}
          focused={t.id === focusTaskId}
          onOpen={() => onOpen?.(t.id)}
          onApprove={() => onApprove(t)}
          onDecline={(reason) => onDecline(t, reason)}
          onAskQuestion={(question) => onAskQuestion?.(t, question)}
          busy={busy}
        />
      ))}
    </div>
  );
}

function ApprovalRequestCard({
  task, duplicates = [], requesterName, targetedApproverName, canDecide = true, focused,
  onOpen, onApprove, onDecline, onAskQuestion, busy,
}) {
  const age = approvalAgeDays(task);

  return (
    <Card className={focused ? "ring-2 ring-primary" : ""}>
      <CardContent className="pt-5 max-md:p-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col">
          <div className="min-w-0 max-md:w-full">
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={onOpen} className="font-semibold hover:underline text-left">
                {task.title}
              </button>
              <ApprovalBadge task={task} />
              <QuestionPendingBadge task={task} />
              <PriorityBadge priority={task.priority} />
              <TaskLinkChips task={task} />
            </div>

            <p className="text-2xl font-bold mt-2">
              {formatApprovalAsk(task)}
            </p>

            <p className="text-xs text-muted-foreground mt-1">
              {approvalCategoryLabel(task.approval_category)}
              {" · requested by "}
              <span className="font-medium text-foreground">{requesterName}</span>
              {age == null ? "" : ` · ${age === 0 ? "today" : `${age} day${age === 1 ? "" : "s"} old`}`}
              {task.due_date ? ` · needed by ${task.due_date}` : ""}
            </p>

            {duplicates.length > 0 && (
              <p className="text-xs text-amber-700 mt-1" data-testid="reimbursement-duplicate-warning">
                Heads up: {duplicates.length === 1 ? "another reimbursement request points" : `${duplicates.length} other reimbursement requests point`} at
                the same earlier purchase approval ({duplicates.map((d) => d.title).join("; ")}). Check this is not a double claim.
              </p>
            )}

            {/* Who the requester asked for. A named request is THEIRS to
                decide; the general tier still sees it here and may also act. */}
            {targetedApproverName && (
              <p className="text-xs text-muted-foreground">
                For: <span className="font-medium text-foreground">{targetedApproverName}</span>
              </p>
            )}

            {task.description ? (
              <p className="text-sm mt-2 whitespace-pre-wrap">{task.description}</p>
            ) : (
              <p className="text-sm text-muted-foreground italic mt-2">No details given.</p>
            )}

            <p className="text-xs text-muted-foreground mt-1">
              <span className="font-medium text-foreground">Done when:</span> {task.acceptance_criteria}
            </p>

            <AttachmentsRow task={task} />

            <button
              type="button"
              onClick={onOpen}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground mt-2"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Open thread
            </button>
          </div>
        </div>

        {/* No controls for a viewer who may not decide THIS request — the
            named-approver seat is scoped to the one request pointed at them,
            so a request they can see but not decide shows read-only. */}
        {canDecide && (
          <ApprovalDecisionControls
            onApprove={onApprove}
            onDecline={onDecline}
            onAskQuestion={onAskQuestion}
            busy={busy}
          />
        )}
      </CardContent>
    </Card>
  );
}

// "Question pending" — an approver asked something the requester has not yet
// answered. Display only: Approve and Decline stay available while it shows.
function QuestionPendingBadge({ task }) {
  if (!isQuestionPending(task)) return null;
  return (
    <Badge
      className="border-0 bg-amber-100 text-amber-800 gap-1 inline-flex items-center"
      title={`Asked ${fmtWhen(task.question_pending_since)} — waiting on the requester's reply`}
    >
      <HelpCircle className="w-3 h-3" /> Question pending
    </Badge>
  );
}

// Approve / Decline / Ask a question for ONE approval request. Shared by the
// Approvals tab card and the task detail dialog so the two can never drift.
// Decline and Ask each open a required text box; a question is NOT a decision
// (see src/lib/approvalQuestions.js) and leaves the request open.
function ApprovalDecisionControls({ onApprove, onDecline, onAskQuestion, busy }) {
  const [mode, setMode] = useState(null); // null | 'decline' | 'question'
  const [text, setText] = useState("");
  const toggle = (m) => {
    setMode((cur) => (cur === m ? null : m));
    setText("");
  };
  const send = () => {
    const value = text.trim();
    if (!value) return;
    if (mode === "decline") onDecline(value);
    else if (mode === "question") onAskQuestion?.(value);
    setText("");
    setMode(null);
  };

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={onApprove}
          disabled={busy}
          className="gap-1.5 bg-emerald-600 hover:bg-emerald-700"
        >
          <CheckCircle2 className="w-4 h-4" /> Approve
        </Button>
        <Button
          size="sm"
          variant={mode === "decline" ? "secondary" : "outline"}
          disabled={busy}
          onClick={() => toggle("decline")}
          className="gap-1.5"
        >
          <ThumbsDown className="w-4 h-4" /> Decline
        </Button>
        {onAskQuestion && (
          <Button
            size="sm"
            variant={mode === "question" ? "secondary" : "outline"}
            disabled={busy}
            onClick={() => toggle("question")}
            className="gap-1.5"
          >
            <HelpCircle className="w-4 h-4" /> Ask a question
          </Button>
        )}
      </div>

      {/* A decline REQUIRES a reason — it is what the requester is told. */}
      {mode === "decline" && (
        <div className="flex items-center gap-2">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Why is this being declined? (required)"
            className="h-9 text-sm"
            autoFocus
          />
          <Button size="sm" variant="destructive" disabled={busy || !text.trim()} onClick={send}>
            Decline
          </Button>
        </div>
      )}

      {/* A question REQUIRES text. Sending it does not decide the request. */}
      {mode === "question" && (
        <div className="space-y-1.5">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="What do you need to know before deciding? (required)"
            rows={2}
            className="text-sm"
            autoFocus
          />
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              The request stays open — you can still approve or decline it.
            </p>
            <Button size="sm" disabled={busy || !text.trim()} onClick={send} className="gap-1.5">
              <Send className="w-4 h-4" /> Send
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function AllTasksTable({ tasks, activeUsers, nameFor, residentNameFor, metrics = [], focusTaskId, daysSinceActivityByTask = {}, reassignRequests = [], onOpen, showSnoozed, onShowSnoozedChange, mayCloseErrors = false }) {
  // Same rule as the chips: the Resident cell is a link only for a viewer whose
  // role can actually open /residents/:id.
  const { canOpenResident } = React.useContext(TaskLinkNames);
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [residentFilter, setResidentFilter] = useState("all");
  // "Assigned but not acknowledged" is the lever this filter exists for.
  const [ackFilter, setAckFilter] = useState(ACK_FILTER_ALL);
  const [sortBy, setSortBy] = useState("due_date");
  const [sortDir, setSortDir] = useState("asc");

  // The dropdown lists only residents that actually appear on a task — a picker
  // of every resident in the directory would be unusable next to the handful
  // that are linked. "Not linked" is the lever for finding tasks still missing
  // a resident.
  const residentFilterOptions = useMemo(() => {
    const ids = new Set(tasks.map((t) => t.resident_id).filter(Boolean));
    return [...ids]
      .map((id) => ({ id, name: residentNameFor?.(id) || "Unknown resident" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks, residentNameFor]);

  const hiddenSnoozed = showSnoozed ? 0 : snoozedCount(tasks);

  const rows = useMemo(() => {
    // Snoozed tasks are hidden here exactly as they are on the queue tabs —
    // one rule, one switch, so the same task cannot be visible on one tab and
    // missing from another.
    let r = filterSnoozed(tasks, { showSnoozed });
    if (assigneeFilter !== "all") r = r.filter((t) => t.assigned_to === assigneeFilter);
    if (statusFilter !== "all") r = r.filter((t) => t.status === statusFilter);
    // By BUCKET, not raw task_type: a null (pre-backfill) or detector-name
    // task_type is an ordinary task — see taskTypeBucket.
    if (typeFilter !== "all") r = r.filter((t) => taskTypeBucket(t) === typeFilter);
    if (residentFilter === "none") r = r.filter((t) => !t.resident_id);
    else if (residentFilter !== "all") r = r.filter((t) => t.resident_id === residentFilter);
    if (ackFilter !== ACK_FILTER_ALL) r = r.filter((t) => ackFilterMatches(t, ackFilter));
    // resident_id sorts by the NAME shown in the column, not by the raw uuid —
    // a uuid ordering would look random to the reader.
    const sortValue = (t) =>
      sortBy === "resident_id" ? (residentNameFor?.(t.resident_id) || "") : (t[sortBy] || "");
    r.sort((a, b) => {
      const cmp = String(sortValue(a)).localeCompare(String(sortValue(b)));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return r;
  }, [tasks, showSnoozed, assigneeFilter, statusFilter, typeFilter, residentFilter, ackFilter, residentNameFor, sortBy, sortDir]);

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortBy(col);
      setSortDir("asc");
    }
  };
  const SortHead = ({ col, children }) => (
    <TableHead className="cursor-pointer select-none" onClick={() => toggleSort(col)}>
      {children} {sortBy === col ? (sortDir === "asc" ? "▲" : "▼") : ""}
    </TableHead>
  );

  return (
    <div>
      <PerPersonRollup metrics={metrics} nameFor={nameFor} />
      {/* Operations only: counts of confirmed errors and who made them. */}
      {mayCloseErrors && <ErrorsByMonth tasks={tasks} />}
      {mayCloseErrors && <CorrectionsByPerson tasks={tasks} nameFor={nameFor} />}

      <div className="flex flex-wrap gap-3 items-center mb-4">
        <div className="flex items-center gap-2">
          <Label className="text-xs">Assignee</Label>
          <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
            <SelectTrigger className="w-44 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All assignees</SelectItem>
              {activeUsers.map((u) => (
                <SelectItem key={u.id} value={u.id}>{displayName(u)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs">Status</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {["pending", "submitted", "approved", "rework", "cancelled"].map((s) => (
                <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs">Type</Label>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-40 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {/* The FILTER list: the creatable types plus the system-raised
                  buckets (insurance verification). */}
              {TASK_TYPE_FILTER_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs">Acknowledgment</Label>
          <Select value={ackFilter} onValueChange={setAckFilter}>
            <SelectTrigger className="w-52 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ACK_FILTER_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-xs">Resident</Label>
          <Select value={residentFilter} onValueChange={setResidentFilter}>
            <SelectTrigger className="w-48 h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All residents</SelectItem>
              <SelectItem value="none">Not linked to a resident</SelectItem>
              {residentFilterOptions.map((r) => (
                <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <input
            type="checkbox"
            className="w-3.5 h-3.5"
            checked={!!showSnoozed}
            onChange={(e) => onShowSnoozedChange?.(e.target.checked)}
          />
          Show snoozed
          {hiddenSnoozed > 0 && <span>({hiddenSnoozed} hidden)</span>}
        </label>
      </div>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <SortHead col="title">Title</SortHead>
              <SortHead col="assigned_to">Assignee</SortHead>
              <SortHead col="resident_id">Resident</SortHead>
              <SortHead col="priority">Priority</SortHead>
              <SortHead col="due_date">Due</SortHead>
              <SortHead col="status">Status</SortHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                  No tasks match these filters.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((t) => (
                <TableRow key={t.id} className={t.id === focusTaskId ? "bg-primary/5" : ""}>
                  <TableCell>
                    <button
                      type="button"
                      onClick={() => onOpen?.(t.id)}
                      className="font-medium hover:underline text-left"
                    >
                      {t.title}
                    </button>
                    <div className="text-xs text-muted-foreground line-clamp-1">{t.acceptance_criteria}</div>
                    {(isApprovalRequest(t) || isErrorFound(t) || isCorrectionNeededTask(t) || isInsuranceVerification(t) || t.department || isSnoozed(t) || pendingRequestFor(reassignRequests, t.id)) && (
                      <div className="flex items-center gap-1.5 flex-wrap mt-1">
                        <ApprovalBadge task={t} />
                        <ErrorFoundBadge task={t} />
                        <CorrectionNeededChip task={t} />
                        <VerificationBadge task={t} />
                        <DepartmentChip task={t} />
                        <ReassignPendingBadge request={pendingRequestFor(reassignRequests, t.id)} />
                        <SnoozedBadge task={t} />
                      </div>
                    )}
                    <ApprovedByLine task={t} nameFor={nameFor} />
                    <ErrorClosedByLine task={t} nameFor={nameFor} />
                    <div className="mt-0.5">
                      <SilenceMarker status={t.status} daysSinceActivity={daysSinceActivityByTask[t.id]} />
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">
                    {nameFor(t.assigned_to)}
                    {isApprovalRequest(t) && (
                      <div className="text-xs text-muted-foreground">requester</div>
                    )}
                    {isErrorFound(t) && (
                      <div className="text-xs text-muted-foreground">reporter</div>
                    )}
                    {/* The receipt, where one is owed. */}
                    {needsAcknowledgment(t) && (
                      <div className={`text-xs ${isAcknowledged(t) ? "text-emerald-700" : isUnacknowledged(t) ? "text-amber-700" : "text-muted-foreground"}`}>
                        {isAcknowledged(t)
                          ? `acknowledged ${fmtDay(t.acknowledged_at)}`
                          : isUnacknowledged(t) ? "not acknowledged" : ""}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    {!t.resident_id ? (
                      <span className="text-muted-foreground">—</span>
                    ) : canOpenResident ? (
                      <Link to={`/residents/${t.resident_id}`} className="text-blue-600 hover:underline">
                        {residentNameFor?.(t.resident_id) || "Resident"}
                      </Link>
                    ) : (
                      residentNameFor?.(t.resident_id) || "Resident"
                    )}
                  </TableCell>
                  <TableCell><PriorityBadge priority={t.priority} /></TableCell>
                  <TableCell className={`text-sm ${isOverdue(t) ? "text-red-600 font-medium" : ""}`}>
                    {t.due_date || "—"}
                  </TableCell>
                  <TableCell><StatusBadge task={t} /></TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

export const EMPTY_TASK_FORM = {
  task_type: "task",
  assigned_to: "",
  title: "",
  due_date: "",
  acceptance_criteria: "",
  reviewer_id: "",
  priority: "normal",
  description: "",
  // Optional record links — "" means "not linked" and is stored as NULL.
  resident_id: "",
  facility_id: "",
  // Approval requests only. "" on requested_approver_id means "any executive"
  // and is stored as NULL.
  approval_category: "",
  approval_amount: "",
  approval_recurrence: DEFAULT_RECURRENCE,
  approval_rate_unit: DEFAULT_RATE_UNIT,
  requested_approver_id: "",
  // Reimbursement requests only: the earlier purchase approval (task id) or "urgent, bought without one".
  prior_approval_id: "",
  reimb_urgent: false,
  // Approval requests only: who it is about, and holiday / special day pay.
  // "" / [] are stored as NULL (regardingPayload in src/lib/approvalHistory.js).
  regarding_kind: "",
  regarding_staff_id: "",
  regarding_user_id: "",
  approval_day_rate: "",
  approval_pay_dates: [],
  approval_pay_extra: [],
  // Error Found only. All optional; "" / false are stored as NULL / false.
  error_what_wrong: "",
  error_what_affected: "",
  // "" = not specified / not a person — stored as NULL. Record-keeping only.
  error_made_by: "",
  // "" = no type picked — stored as NULL. One of ERROR_TYPE_OPTIONS otherwise.
  error_type: "",
  // Create only: File objects from the attachment picker. Never written as a
  // column — createMutation uploads them and stores task.attachments entries.
  attachment_files: [],
};

// The typed fields of a task form. Selects (type, priority, assignee, ...) alone are not worth a "Discard?" prompt.
const TASK_TYPED_FIELDS = ["title", "description", "acceptance_criteria", "approval_amount", "error_what_wrong", "error_what_affected"];
function taskFormTyped(form) {
  return TASK_TYPED_FIELDS.some((k) => String(form?.[k] ?? "").trim() !== "");
}
// An edit counts as changed when any typed field differs from the saved task.
function taskFormChanged(form, task) {
  if (!task) return false;
  return TASK_TYPED_FIELDS.some((k) => String(form?.[k] ?? "").trim() !== String(task?.[k] ?? "").trim());
}

// Required for EVERY task: title, due date, acceptance criteria. The
// acceptance-criteria gate is the whole point of the module — save is blocked
// without it.
// ONE predicate shared by create and edit so the two can never drift.
//
// The remaining requirements depend on the type:
//   • task              → an assignee. The REVIEWER is optional (owner decision,
//                         recurring tasks Part 1): with one, the task closes on
//                         the reviewer's approval; with none, the assignee's
//                         Mark done closes it (submitMutation's no-reviewer
//                         branch).
//   • approval_request  → a category AND an amount, and NEITHER an assignee nor
//                         a reviewer. It is not handed to one person, and its
//                         reviewer is the exec tier as a group — naming one
//                         would be wrong, so requiring one would be too.
//   • error_found       → nothing beyond the three common fields. Its three
//                         descriptive fields are optional by design, and like an
//                         approval request it has neither an assignee nor a
//                         reviewer — it is routed to Operations, who close it.
// Sentinel for the Reviewer select's "No reviewer" choice (stored as "").
const NO_REVIEWER = "__no_reviewer__";

//   • maintenance_request → nothing more: no assignee is asked for, because the
//                         database names the Maintenance Primary at save time
//                         (maintenance_request_owner). Only the CREATE dialog can
//                         hold this type; an existing one is edited as a task.
export const taskFormValid = (form) => {
  if (!(form.title.trim() && form.due_date && form.acceptance_criteria.trim())) return false;
  if (form.task_type === TASK_TYPE_MAINTENANCE) return true;
  if (form.task_type === TASK_TYPE_APPROVAL) {
    return approvalFormValid(form) && !dayPayFormError({
      rate: form.approval_day_rate, dates: form.approval_pay_dates, staffId: form.regarding_staff_id,
      extra: form.approval_pay_extra,
    });
  }
  if (form.task_type === TASK_TYPE_ERROR_FOUND) return true;
  return !!form.assigned_to;
};

// Searchable resident picker (shadcn Popover + Command). Optional by design —
// "No resident" is always the first entry, so a link can be cleared.
function ResidentCombobox({ residents, value, onChange }) {
  const [open, setOpen] = useState(false);
  const selected = residents.find((r) => r.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          <span className={selected ? "" : "text-muted-foreground"}>
            {selected ? residentDisplayName(selected) : "No resident"}
          </span>
          <ChevronsUpDown className="w-4 h-4 opacity-50 flex-shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[var(--radix-popover-trigger-width)]" align="start">
        <Command>
          <CommandInput placeholder="Search resident by name…" />
          <CommandList>
            <CommandEmpty>No resident found.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__none__ no resident clear"
                onSelect={() => { onChange(""); setOpen(false); }}
              >
                <Check className={`w-4 h-4 mr-2 ${value ? "opacity-0" : "opacity-100"}`} />
                <span className="text-muted-foreground">No resident</span>
              </CommandItem>
              {residents.map((r) => (
                <CommandItem
                  key={r.id}
                  // The id is part of the search value so two residents sharing
                  // a name still resolve to distinct rows.
                  value={`${residentDisplayName(r)} ${r.id}`}
                  onSelect={() => { onChange(r.id); setOpen(false); }}
                >
                  <Check className={`w-4 h-4 mr-2 ${r.id === value ? "opacity-100" : "opacity-0"}`} />
                  {residentDisplayName(r)}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Searchable staff picker for "Who made the error?" — same Popover + Command
// shape as ResidentCombobox. Optional: "Not sure / not a person" is always the
// first entry and saves NULL. A stored id that is no longer in `users` (e.g.
// the person was deactivated) still shows as selected instead of blanking out.
function StaffCombobox({ users, value, onChange, nameFor = displayName, disabled = false, noneLabel = "Not sure / not a person" }) {
  const [open, setOpen] = useState(false);
  const selected = users.find((u) => u.id === value);
  const triggerLabel = selected
    ? nameFor(selected)
    : value
      ? "Former / inactive staff member"
      : noneLabel;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal bg-background"
        >
          <span className={value ? "" : "text-muted-foreground"}>{triggerLabel}</span>
          <ChevronsUpDown className="w-4 h-4 opacity-50 flex-shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[var(--radix-popover-trigger-width)]" align="start">
        <Command>
          <CommandInput placeholder="Search staff by name…" />
          <CommandList>
            <CommandEmpty>No staff member found.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="__none__ not sure not a person clear"
                onSelect={() => { onChange(""); setOpen(false); }}
              >
                <Check className={`w-4 h-4 mr-2 ${value ? "opacity-0" : "opacity-100"}`} />
                <span className="text-muted-foreground">{noneLabel}</span>
              </CommandItem>
              {users.map((u) => (
                <CommandItem
                  key={u.id}
                  // The id is part of the search value so two people sharing a
                  // name still resolve to distinct rows.
                  value={`${nameFor(u)} ${u.id}`}
                  onSelect={() => { onChange(u.id); setOpen(false); }}
                >
                  <Check className={`w-4 h-4 mr-2 ${u.id === value ? "opacity-100" : "opacity-0"}`} />
                  {nameFor(u)}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// The task field layout, shared verbatim by CreateTaskDialog and EditTaskDialog:
// a task is edited through exactly the form it was created with.
// `lockTaskType` is set by the edit dialog: a task cannot become an approval
// request (or stop being one) after it was created, because its routing and
// alerts have already gone out to a different audience.
export function TaskFormFields({
  form, set, activeUsers, roleFor, approverOptions = [],
  residents = [], facilities = [], facilityForResident, lockTaskType = false,
  routingWarning = null,
  // Create only: offer the three departments alongside people. A department
  // resolves to its default assignee at save time (createMutation).
  allowDepartments = false, departmentPreview = null,
  // Edit only: true for everyone outside canReassignTask — the select shows
  // the current assignee and cannot be changed (see EditTaskDialog).
  assigneeLocked = false,
  // Error Found only: who may be named in "Who made the error?". The page's
  // visibleUsers (NOT assignableUsers) so caregivers can be picked.
  errorMadeByUsers = [],
  priorApprovals = [],
  // Edit only: true when the editor may not change the type (canEditErrorType).
  errorTypeLocked = false,
  // False until task.error_type exists in the database (the page's probe).
  showErrorType = false,
}) {
  const acCritEmpty = !form.acceptance_criteria.trim();
  const isApproval = form.task_type === TASK_TYPE_APPROVAL;
  const isError = form.task_type === TASK_TYPE_ERROR_FOUND;
  // Create only: the edit dialog locks the type and always seeds an existing
  // maintenance task as an ordinary task, so its assignee select stays.
  const isMaintenance = form.task_type === TASK_TYPE_MAINTENANCE && !lockTaskType;
  const chosenDepartment = allowDepartments ? parseDepartmentValue(form.assigned_to) : null;
  const departmentRoute = chosenDepartment && departmentPreview ? departmentPreview(chosenDepartment) : null;
  // Two categories (policy exception, other) routinely have no dollar figure, so
  // the Amount field's asterisk, red border and error text are all driven off
  // the CATEGORY rather than being unconditional. When the amount is optional a
  // blank is fine — but something typed and unparseable is still invalid, which
  // is why this checks a non-empty value rather than just the required flag.
  const amountRequired = approvalAmountRequired(form.approval_category);
  const rateIncrease = isRateIncrease(form.approval_category);
  const amountTyped = String(form.approval_amount ?? "").trim() !== "";
  const amountUnusable = parseApprovalAmount(form.approval_amount) === null;
  const amountInvalid =
    isApproval && amountUnusable && (amountRequired || amountTyped);

  // The person named as approver, for the note under Task type. "" means the
  // whole tier.
  const targetedApprover = approverOptions.find((u) => u.id === form.requested_approver_id);

  // Only residents who are still here can be newly linked — PLUS whoever is
  // already on the task, so editing a task whose resident has since been
  // discharged doesn't silently blank the link out of the picker.
  const residentOptions = useMemo(() => {
    const list = residents.filter(
      (r) => !isInactiveResident(r.status) || r.id === form.resident_id,
    );
    return list.sort((a, b) =>
      residentDisplayName(a).localeCompare(residentDisplayName(b)),
    );
  }, [residents, form.resident_id]);

  const facilityOptions = useMemo(
    () => [...pickableFacilities(facilities, [form.facility_id])].sort((a, b) => facilityLabel(a).localeCompare(facilityLabel(b))),
    [facilities, form.facility_id],
  );

  // Picking a resident fills in the home from their CURRENT placement
  // (Assignment → Bed → Room → Facility). It is a starting point, not a lock:
  // the home select below stays freely editable, and clearing the resident
  // leaves the home alone.
  const onResidentChange = (residentId) => {
    set("resident_id", residentId);
    if (!residentId) return;
    const facilityId = facilityForResident?.(residentId);
    if (facilityId) set("facility_id", facilityId);
  };
  return (
    <div className="space-y-4">
      {/* Task type — drives the whole shape of the form below */}
      <div>
        <Label>Task type</Label>
        <Select value={form.task_type} onValueChange={(v) => set("task_type", v)} disabled={lockTaskType}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {/* Order is fixed: Task, Approval request, Error Found. */}
            {TASK_TYPE_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isApproval && (
          <p className="text-xs text-muted-foreground mt-1">
            {targetedApprover
              ? `Goes to ${displayName(targetedApprover)} alone — this request is theirs to decide. You stay on it as the requester.`
              : "Goes to every executive at once — the first one to decide closes it. You stay on it as the requester."}
          </p>
        )}
        {isError && (
          <p className="text-xs text-muted-foreground mt-1">
            Goes to Operations, who review and close it. You stay on it as the reporter.
          </p>
        )}
        {isError && routingWarning && (
          <p className="text-xs text-red-600 mt-1">{routingWarning}</p>
        )}
        {isMaintenance && (
          <p className="text-xs text-muted-foreground mt-1">Goes to the Maintenance Primary</p>
        )}
      </div>

      {/* Assign to (required) — hidden for an approval request or an error
          report, neither of which is handed to one person, and for a
          Maintenance task, which always goes to the Maintenance Primary. */}
      {!isApproval && !isError && !isMaintenance && (
        <div>
          <Label>Assign to <span className="text-red-500">*</span></Label>
          <Select value={form.assigned_to} onValueChange={(v) => set("assigned_to", v)} disabled={assigneeLocked}>
            <SelectTrigger><SelectValue placeholder={allowDepartments ? "Choose a person or a department" : "Choose a person"} /></SelectTrigger>
            <SelectContent>
              {allowDepartments ? (
                <>
                  {/* People first, then the three departments. A department
                      is not a queue: it resolves to one named person on save,
                      and that person is shown below before anything is
                      written. */}
                  <SelectGroup>
                    <SelectLabel>People</SelectLabel>
                    {activeUsers.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        <div className="flex flex-col">
                          <span>{displayName(u)}</span>
                          <span className="text-xs text-muted-foreground">{roleFor(u)}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                  <SelectGroup>
                    <SelectLabel>Departments</SelectLabel>
                    {DEPARTMENTS.map((d) => (
                      <SelectItem key={d.key} value={departmentAssigneeValue(d.key)}>
                        <div className="flex flex-col">
                          <span className="inline-flex items-center gap-1.5">
                            <Building2 className="w-3.5 h-3.5 text-cyan-700" /> {d.label}
                          </span>
                          <span className="text-xs text-muted-foreground">department → its {d.seat}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </>
              ) : (
                activeUsers.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    <div className="flex flex-col">
                      <span>{displayName(u)}</span>
                      <span className="text-xs text-muted-foreground">{roleFor(u)}</span>
                    </div>
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
          {assigneeLocked && (
            <p className="text-xs text-muted-foreground mt-1">
              Only Operations or an Executive can change the assignee. Everything else here is yours to edit.
            </p>
          )}
          {chosenDepartment && departmentRoute && (
            departmentRoute.user && !departmentRoute.fallback ? (
              <p className="text-xs text-muted-foreground mt-1">
                {departmentRoute.recipients?.length > 1 ? (
                  <>
                    Goes to everyone who holds this role:{" "}
                    <span className="font-medium text-foreground">{departmentRoute.recipients.map((u) => displayName(u)).join(", ")}</span>.
                    Each gets a copy; the first person to finish it closes it for everyone.
                  </>
                ) : (
                  <>
                    Goes to <span className="font-medium text-foreground">{displayName(departmentRoute.user)}</span>,
                    the {departmentByKey(chosenDepartment)?.seat}. It becomes an ordinary task on their list the
                    moment it is saved; only Operations or an Executive can redirect it.
                  </>
                )}
              </p>
            ) : (
              <p className="text-xs text-red-600 mt-1">
                {departmentLabel(chosenDepartment)} has no active default assignee.{" "}
                {departmentRoute.user
                  ? `This task will go to the platform owner (${displayName(departmentRoute.user)}) instead, and System Health will flag it.`
                  : "There is no platform owner to fall back to, so it cannot be saved this way — assign a person."}
              </p>
            )
          )}
        </div>
      )}

      {/* Category, Amount, Recurrence, Approver — approval requests only */}
      {isApproval && (
        <>
          <div>
            <Label>Category <span className="text-red-500">*</span></Label>
            <Select
              value={form.approval_category || undefined}
              onValueChange={(v) => set("approval_category", v)}
            >
              <SelectTrigger><SelectValue placeholder="What is being approved?" /></SelectTrigger>
              <SelectContent>
                {/* Grouped so nineteen options read as four short sections
                    instead of one wall. The values are unchanged. */}
                {APPROVAL_CATEGORY_GROUPS.map((g) => (
                  <SelectGroup key={g.group}>
                    <SelectLabel>{g.group}</SelectLabel>
                    {g.items.map((c) => (
                      <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
            {!form.approval_category && <p className="text-xs text-red-500 mt-1">Required.</p>}
          </div>

          <div>
            {/* A policy exception or a catch-all "other" ask often has no dollar
                figure at all, so the asterisk and the error follow the category
                rather than being permanent. */}
            <Label>
              {rateIncrease ? "Increase by" : "Amount"}{amountRequired && <span className="text-red-500"> *</span>}
            </Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={form.approval_amount}
              onChange={(e) => set("approval_amount", e.target.value)}
              placeholder="0.00"
              className={amountInvalid ? "border-red-300 focus-visible:ring-red-400" : ""}
            />
            {amountInvalid ? (
              <p className="text-xs text-red-500 mt-1">
                {amountRequired
                  ? "Required — enter the dollar amount being approved."
                  : "Enter a usable dollar amount, or leave this blank."}
              </p>
            ) : (
              rateIncrease ? (
                <p className="text-xs text-muted-foreground mt-1">
                  Only how much more you are asking for, not the current rate.
                </p>
              ) : (
                !amountRequired && (
                  <p className="text-xs text-muted-foreground mt-1">Optional for this category.</p>
                )
              )
            )}
          </div>

          {rateIncrease ? (
          <div>
            <Label>Per</Label>
            <Select
              value={form.approval_rate_unit || DEFAULT_RATE_UNIT}
              onValueChange={(v) => set("approval_rate_unit", v)}
            >
              <SelectTrigger aria-label="Increase per"><SelectValue /></SelectTrigger>
              <SelectContent>
                {RATE_UNITS.map((u) => (
                  <SelectItem key={u.value} value={u.value}>{u.label.replace(/^per /, "Per ")}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              Approving this does not change anyone's pay by itself.
            </p>
          </div>
          ) : (
          <div>
            <Label>Recurrence</Label>
            <Select
              value={form.approval_recurrence || DEFAULT_RECURRENCE}
              onValueChange={(v) => set("approval_recurrence", v)}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {APPROVAL_RECURRENCES.map((r) => (
                  <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              How often this cost repeats. A $98/year membership is Annual.
            </p>
          </div>
          )}

          <div>
            {/* The PICKER tier (approverOptions in taskApprovals.js):
                executive directors plus home directors. System roles are never
                listed. The list is the live functional-role join, never a
                hardcoded set of names. */}
            <Label>Approver (optional)</Label>
            <Select
              value={form.requested_approver_id || "any"}
              onValueChange={(v) => set("requested_approver_id", v === "any" ? "" : v)}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any executive</SelectItem>
                {approverOptions.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    <div className="flex flex-col">
                      <span>{displayName(u)}</span>
                      <span className="text-xs text-muted-foreground">{u.approver_role || roleFor(u)}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              Leave on Any executive to send it to the whole executive tier.
              Naming someone sends it to them alone and the request becomes
              theirs to decide — a home director can be named this way even
              though they never see the general approvals queue.
            </p>
          </div>

          {form.approval_category === REIMBURSEMENT_CATEGORY && (
            <div className="space-y-2" data-testid="reimbursement-fields">
              <div>
                <Label>Earlier purchase approval</Label>
                <Select
                  value={form.prior_approval_id || "none"}
                  onValueChange={(v) => set("prior_approval_id", v === "none" ? "" : v)}
                >
                  <SelectTrigger aria-label="Earlier purchase approval"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None (urgent purchase)</SelectItem>
                    {priorApprovals.map((t) => (
                      <SelectItem key={t.id} value={t.id}>{t.title}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!form.prior_approval_id && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={!!form.reimb_urgent} onChange={(e) => set("reimb_urgent", e.target.checked)} />
                  Urgent purchase, made without asking first
                </label>
              )}
              <p className="text-xs text-muted-foreground">
                Attach the receipt below. Approving this records the decision only; no payment is sent from it.
              </p>
            </div>
          )}

          <ApprovalRegardingFields
            form={form}
            set={set}
            activeUsers={activeUsers}
            residentSelected={!!form.resident_id}
            StaffPicker={StaffCombobox}
          />
        </>
      )}

      {/* What was wrong / what it affected / corrected — Error Found only.
          All three are optional: a quick report with just a title is better
          than one that never gets filed. */}
      {isError && (
        <>
          {showErrorType && (
          <div>
            <Label>Type <span className="text-muted-foreground text-xs">(optional)</span></Label>
            <Select
              value={form.error_type || "__none__"}
              onValueChange={(v) => set("error_type", v === "__none__" ? "" : v)}
              disabled={errorTypeLocked}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Not sure / none of these</SelectItem>
                {ERROR_TYPE_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errorTypeLocked && (
              <p className="text-xs text-muted-foreground mt-1">Only Operations can change the type now.</p>
            )}
          </div>
          )}
          <div>
            <Label>What was wrong <span className="text-muted-foreground text-xs">(optional)</span></Label>
            <Textarea
              value={form.error_what_wrong}
              onChange={(e) => set("error_what_wrong", e.target.value)}
              placeholder="e.g. Payment posted to the wrong invoice."
              rows={2}
            />
          </div>
          <div>
            <Label>What it affected <span className="text-muted-foreground text-xs">(optional)</span></Label>
            <Textarea
              value={form.error_what_affected}
              onChange={(e) => set("error_what_affected", e.target.value)}
              placeholder="e.g. The resident's September statement."
              rows={2}
            />
          </div>
          <div>
            <Label>Who made the error? <span className="text-muted-foreground text-xs">(optional)</span></Label>
            <StaffCombobox
              users={errorMadeByUsers}
              value={form.error_made_by || ""}
              onChange={(v) => set("error_made_by", v)}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Leave blank if you don&rsquo;t know. Operations will confirm.
            </p>
          </div>
        </>
      )}

      {/* Title (required) */}
      <div>
        <Label>Title <span className="text-red-500">*</span></Label>
        <Input value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Short summary" />
      </div>

      {/* Due date (required) */}
      <div>
        <Label>Due date <span className="text-red-500">*</span></Label>
        <Input type="date" value={form.due_date} onChange={(e) => set("due_date", e.target.value)} />
      </div>

      {/* Acceptance criteria (required) — the core of the module */}
      <div>
        <Label>This is done when… <span className="text-red-500">*</span></Label>
        <Textarea
          value={form.acceptance_criteria}
          onChange={(e) => set("acceptance_criteria", e.target.value)}
          placeholder="Describe exactly what 'done' looks like."
          rows={3}
          className={acCritEmpty ? "border-red-300 focus-visible:ring-red-400" : ""}
        />
        {acCritEmpty && (
          <p className="text-xs text-red-500 mt-1">
            Required — a task without a clear definition of done can't be saved.
          </p>
        )}
      </div>

      {/* Reviewer (optional). With a reviewer the task closes on their
          approval; with "No reviewer" the assignee's Mark done closes it (the
          no-reviewer branch in submitMutation). Radix Select can't hold an
          empty value, so "No reviewer" is the NO_REVIEWER sentinel, stored as "".

          HIDDEN for an approval request: its reviewer is the exec tier as a
          GROUP, so naming one person would be wrong. That is not a hole in the
          rule above — an approval request can never self-close either (see
          canCloseFromAssigneeSeat and the guard in submitMutation).

          HIDDEN for an Error Found report for the same reason: Operations is
          its reviewer, as a group, and it never self-closes either. */}
      {!isApproval && !isError && (
        <div>
          <Label>Reviewer (optional)</Label>
          <Select
            value={form.reviewer_id || NO_REVIEWER}
            onValueChange={(v) => set("reviewer_id", v === NO_REVIEWER ? "" : v)}
          >
            <SelectTrigger><SelectValue placeholder="No reviewer" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_REVIEWER}>No reviewer: Mark done closes it</SelectItem>
              {activeUsers.map((u) => (
                <SelectItem key={u.id} value={u.id}>{displayName(u)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Priority */}
      <div>
        <Label>Priority</Label>
        <Select value={form.priority} onValueChange={(v) => set("priority", v)}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="low">Low</SelectItem>
            <SelectItem value="normal">Normal</SelectItem>
            <SelectItem value="high">High</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Related resident (optional) — searchable by name */}
      <div>
        <Label>Related resident <span className="text-muted-foreground text-xs">(optional)</span></Label>
        <ResidentCombobox
          residents={residentOptions}
          value={form.resident_id}
          onChange={onResidentChange}
        />
      </div>

      {/* Related home (optional) — pre-filled from the resident's current
          placement, overridable. Homes are listed by NAME, never by number. */}
      <div>
        <Label>Related home <span className="text-muted-foreground text-xs">(optional)</span></Label>
        <Select
          value={form.facility_id || "none"}
          onValueChange={(v) => set("facility_id", v === "none" ? "" : v)}
        >
          <SelectTrigger><SelectValue placeholder="No home" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No home</SelectItem>
            {facilityOptions.map((f) => (
              <SelectItem key={f.id} value={f.id}>{facilityLabel(f)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {form.resident_id && (
          <p className="text-xs text-muted-foreground mt-1">
            Filled in from the resident's current placement — change it if the work
            belongs to a different home.
          </p>
        )}
      </div>

      {/* Description (optional) */}
      <div>
        <Label>Description <span className="text-muted-foreground text-xs">(optional)</span></Label>
        <Textarea
          value={form.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="Any extra context."
          rows={2}
        />
      </div>
    </div>
  );
}

function CreateTaskDialog({
  open, onOpenChange, activeUsers, roleFor, approverOptions,
  residents, facilities, facilityForResident, seed,
  onSubmit, submitting, routingWarning = null, departmentPreview = null,
  errorMadeByUsers = [],
  priorApprovals = [],
  // False until task.error_type exists in the database (the page's probe).
  showErrorType = false,
}) {
  const [form, setForm] = useState(EMPTY_TASK_FORM);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const canSubmit = taskFormValid(form) && !submitting;
  const isApproval = form.task_type === TASK_TYPE_APPROVAL;
  const isError = form.task_type === TASK_TYPE_ERROR_FOUND;

  const seedResidentId = seed?.resident_id || "";

  React.useEffect(() => {
    if (!open) return;
    // An approval seed (from a repair) carries the type, category, title and the home NUMBER; the home id is looked up here.
    const seedHome = seed?.home_number
      ? facilities.find((f) => String(f.home_number) === String(seed.home_number))
      : null;
    setForm({
      ...EMPTY_TASK_FORM,
      resident_id: seedResidentId,
      ...(seed?.task_type === TASK_TYPE_APPROVAL
        ? {
            task_type: TASK_TYPE_APPROVAL,
            approval_category: seed.approval_category || "",
            title: seed.title || "",
            facility_id: seedHome?.id || "",
            // Only a walkthrough "Ask to buy" link sets these; otherwise the empty form's values stand.
            ...(seed.description ? { description: seed.description } : {}),
            ...(seed.acceptance_criteria ? { acceptance_criteria: seed.acceptance_criteria } : {}),
            ...(seed.due_date ? { due_date: seed.due_date } : {}),
          }
        : {}),
    });
  }, [open, seedResidentId, seed]);

  // The home list can arrive after the dialog opens (deep link from a repair): fill the seeded home once, without resetting the form.
  React.useEffect(() => {
    if (!open || !seed?.home_number || !facilities?.length) return;
    const seedHome = facilities.find((f) => String(f.home_number) === String(seed.home_number));
    if (seedHome) setForm((f) => (f.facility_id ? f : { ...f, facility_id: seedHome.id }));
  }, [open, seed, facilities]);

  // The attachment picker holds File objects in its own state. A fresh key on
  // every opening empties it, so a cancelled report's files never carry over.
  const { toast } = useToast();
  const pickerRef = React.useRef(null);
  const [pickerKey, setPickerKey] = useState(0);
  React.useEffect(() => {
    if (open) setPickerKey((k) => k + 1);
  }, [open]);

  // A "New task for this resident" deep link carries only the resident, and it
  // arrives before the placement chain has loaded — so the home is seeded here
  // as soon as the chain resolves. Once per opening, and never over a home the
  // user has already chosen.
  const homeSeeded = React.useRef(false);
  React.useEffect(() => {
    if (!open) homeSeeded.current = false;
  }, [open]);
  React.useEffect(() => {
    if (!open || !seedResidentId || homeSeeded.current) return;
    const facilityId = facilityForResident?.(seedResidentId);
    if (!facilityId) return;
    homeSeeded.current = true;
    setForm((f) => (f.facility_id ? f : { ...f, facility_id: facilityId }));
  }, [open, seedResidentId, facilityForResident]);

  // A stray tap outside the box, or Escape, must not throw away what was typed. Only X or Cancel closes it, and
  // it asks "Discard?" first when anything was typed (see DiscardGuard).
  const guard = useDiscardGuard({ dirty: taskFormTyped(form), onDiscard: () => onOpenChange(false) });

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => { if (!v) guard.requestClose(); else onOpenChange(v); }}>
      <DialogContent
        {...BLOCK_OUTSIDE_CLOSE}
        className="max-w-lg max-h-[90vh] overflow-y-auto"
        // Paste a screenshot anywhere in the dialog (text pastes are untouched:
        // handlePaste only swallows the event when it captured an image).
        onPaste={(e) => pickerRef.current?.handlePaste(e)}
      >
        <DialogHeader>
          <DialogTitle>
            {isApproval ? "New Approval Request" : isError ? "Report a possible correction" : "New Task"}
          </DialogTitle>
        </DialogHeader>

        {isError && (
          <p className="text-xs text-muted-foreground -mt-2">
            Problem with the CRM itself? Use <Link to="/support" className="underline">Help &amp; Support</Link>.
          </p>
        )}

        <TaskFormFields
          form={form}
          set={set}
          activeUsers={activeUsers}
          roleFor={roleFor}
          approverOptions={approverOptions}
          residents={residents}
          facilities={facilities}
          facilityForResident={facilityForResident}
          routingWarning={routingWarning}
          allowDepartments
          departmentPreview={departmentPreview}
          errorMadeByUsers={errorMadeByUsers}
          priorApprovals={priorApprovals}
          showErrorType={showErrorType}
        />

        {/* Photos, video and files (all task types except approvals). Drag and drop, the
            Attach button, or paste a screenshot anywhere in this dialog.
            Uploaded on submit (createMutation), same bucket and entry shape
            as the card "Attach" button. 25 MB per file (AttachmentPicker). */}
        {!isApproval && (
          <div>
            <Label>Screenshots and files <span className="text-muted-foreground text-xs">(optional)</span></Label>
            <AttachmentPicker
              key={pickerKey}
              ref={pickerRef}
              className="mt-1"
              disabled={submitting}
              accept={TASK_ATTACHMENT_ACCEPT}
              validate={taskAttachmentProblem}
              onReject={(message) => toast({ title: "File skipped", description: message, variant: "destructive" })}
            />
          </div>
        )}
        {isApproval && form.approval_category === REIMBURSEMENT_CATEGORY && (
          <div>
            <Label>Receipt <span className="text-muted-foreground text-xs">(required)</span></Label>
            <AttachmentPicker
              key={pickerKey}
              ref={pickerRef}
              className="mt-1"
              disabled={submitting}
              accept={TASK_ATTACHMENT_ACCEPT}
              validate={taskAttachmentProblem}
              onReject={(message) => toast({ title: "File skipped", description: message, variant: "destructive" })}
            />
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={guard.requestClose}>Cancel</Button>
          <Button
            disabled={!canSubmit}
            onClick={() => {
              const files = isApproval && form.approval_category !== REIMBURSEMENT_CATEGORY ? [] : pickerRef.current?.getFiles() || [];
              if (isApproval && form.approval_category === REIMBURSEMENT_CATEGORY && files.length === 0) {
                toast({ title: "Attach the receipt", description: "A reimbursement request needs the receipt attached.", variant: "destructive" });
                return;
              }
              onSubmit({ ...form, attachment_files: files });
            }}
          >
            {submitting
              ? isApproval || isError ? "Sending…" : "Creating…"
              : isApproval ? "Send for approval" : isError ? "Submit" : "Create Task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {guard.prompt}
    </>
  );
}

// Edit an existing task. Same fields, same validation as create. The form is
// seeded from the task each time the dialog opens, so an abandoned edit never
// leaks into the next one.
function EditTaskDialog({
  open, onOpenChange, task, activeUsers, userMap, roleFor, approverOptions,
  residents, facilities, facilityForResident, onSave, saving,
  // canReassignTask for the signed-in user. False locks the assignee select;
  // the mutation refuses the write regardless (defence in depth).
  canReassign = false,
  // Error Found: the "Who made the error?" list (the page's visibleUsers).
  errorMadeByUsers = [],
  // canEditErrorType for the signed-in user. False locks the Type select; the
  // mutation refuses the write regardless (defence in depth).
  canEditType = true,
  // False until task.error_type exists in the database (the page's probe).
  showErrorType = false,
}) {
  const [form, setForm] = useState(EMPTY_TASK_FORM);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  React.useEffect(() => {
    if (!open || !task) return;
    setForm({
      // Seeded, never editable — see lockTaskType on TaskFormFields below.
      task_type: isApprovalRequest(task)
        ? TASK_TYPE_APPROVAL
        : isErrorFound(task)
          ? TASK_TYPE_ERROR_FOUND
          : TASK_TYPE_TASK,
      assigned_to: task.assigned_to || "",
      title: task.title || "",
      due_date: task.due_date || "",
      acceptance_criteria: task.acceptance_criteria || "",
      reviewer_id: task.reviewer_id || "",
      priority: task.priority || "normal",
      description: task.description || "",
      resident_id: task.resident_id || "",
      facility_id: task.facility_id || "",
      approval_category: task.approval_category || "",
      approval_amount: task.approval_amount == null ? "" : String(task.approval_amount),
      // A row written before these columns existed has null recurrence, which
      // reads as one-time — seed the select the same way the display does.
      approval_recurrence: task.approval_recurrence || DEFAULT_RECURRENCE,
      approval_rate_unit: task.approval_rate_unit || DEFAULT_RATE_UNIT,
      requested_approver_id: task.requested_approver_id || "",
      regarding_kind: task.regarding_kind || "",
      regarding_staff_id: task.regarding_staff_id || "",
      regarding_user_id: task.regarding_user_id || "",
      approval_day_rate: task.approval_day_rate == null ? "" : String(task.approval_day_rate),
      approval_pay_dates: task.approval_pay_dates || [],
      approval_pay_extra: extraPayRows(task),
      error_what_wrong: task.error_what_wrong || "",
      error_what_affected: task.error_what_affected || "",
      error_made_by: task.error_made_by || "",
      error_type: task.error_type || "",
      attachment_files: [],
    });
  }, [open, task?.id]);

  // The picker list is the normal assignable set, PLUS whoever is already on the
  // task — otherwise reassigning a task held by someone since excluded from task
  // assignment would silently blank their name out of the dropdown.
  const pickerUsers = useMemo(() => {
    const list = [...(activeUsers || [])];
    for (const id of [task?.assigned_to, task?.reviewer_id]) {
      if (id && userMap?.[id] && !list.some((u) => u.id === id)) list.push(userMap[id]);
    }
    return list;
  }, [activeUsers, userMap, task?.assigned_to, task?.reviewer_id]);

  // Same precedent as pickerUsers: the picker tier PLUS whoever is already named
  // on the task. Without this, editing a request whose named approver has since
  // left the tier would show "Any executive" while the stored id is still set.
  const approverPickerOptions = useMemo(() => {
    const list = [...(approverOptions || [])];
    const id = task?.requested_approver_id;
    if (id && userMap?.[id] && !list.some((u) => u.id === id)) list.push(userMap[id]);
    return list;
  }, [approverOptions, userMap, task?.requested_approver_id]);

  // Same precedent as pickerUsers: the "made by" list PLUS whoever is already
  // named, so a person since dropped from the list does not blank out.
  const madeByPickerUsers = useMemo(
    () => withCurrentUser(errorMadeByUsers, userMap, task?.error_made_by),
    [errorMadeByUsers, userMap, task?.error_made_by],
  );

  const editGuard = useDiscardGuard({ dirty: taskFormChanged(form, task), onDiscard: () => onOpenChange(false) });

  if (!task) return null;
  const canSave = taskFormValid(form) && !saving;

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => { if (!v) editGuard.requestClose(); else onOpenChange(v); }}>
      <DialogContent {...BLOCK_OUTSIDE_CLOSE} className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Task</DialogTitle>
        </DialogHeader>

        <TaskFormFields
          form={form}
          set={set}
          activeUsers={pickerUsers}
          roleFor={roleFor}
          approverOptions={approverPickerOptions}
          residents={residents}
          facilities={facilities}
          facilityForResident={facilityForResident}
          lockTaskType
          assigneeLocked={!canReassign}
          errorMadeByUsers={madeByPickerUsers}
          errorTypeLocked={!canEditType}
          showErrorType={showErrorType}
        />

        <p className="text-xs text-muted-foreground">
          {canReassign
            ? "Changing the assignee notifies the new person by email. Any other edit is recorded on the timeline only — nobody is emailed."
            : "Edits are recorded on the timeline only — nobody is emailed."}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={editGuard.requestClose} disabled={saving}>Cancel</Button>
          <Button
            disabled={!canSave}
            onClick={async () => {
              try {
                await onSave(form);
                onOpenChange(false);
              } catch {
                // The mutation's onError already raised a toast — leave the
                // dialog open so the edit isn't silently lost.
              }
            }}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {editGuard.prompt}
    </>
  );
}

// Soft close. A reason is REQUIRED — it becomes the task_event detail, so the
// timeline always says why the work stopped.
function CancelTaskDialog({ open, onOpenChange, task, onConfirm, working }) {
  const [reason, setReason] = useState("");

  React.useEffect(() => {
    if (!open) setReason("");
  }, [open]);

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) onOpenChange(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Ban className="h-5 w-5 text-amber-600" /> Cancel this task?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-left">
              <p className="text-sm text-muted-foreground">
                “{task?.title}” will be marked <span className="font-medium text-foreground">Cancelled</span>{" "}
                and drop out of everyone's queue. The task and its whole comment
                history are kept — nothing is deleted, and no email goes out.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="cancel-reason">Reason <span className="text-red-500">*</span></Label>
          <Textarea
            id="cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this task being cancelled?"
            rows={2}
          />
        </div>

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={working}>
            Keep task
          </Button>
          <Button
            variant="destructive"
            disabled={!reason.trim() || working}
            onClick={async () => {
              try {
                await onConfirm(reason.trim());
                onOpenChange(false);
              } catch {
                // onError toasted — keep the dialog open with the typed reason.
              }
            }}
          >
            {working ? "Cancelling…" : "Cancel task"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// Hard delete — irreversible, executive_director / app_manager only. Typing the
// confirm phrase is the brake; a mis-click can never destroy a thread.
const DELETE_PHRASE = "DELETE";

function DeleteTaskDialog({ open, onOpenChange, task, onConfirm, working }) {
  const [confirmText, setConfirmText] = useState("");

  React.useEffect(() => {
    if (!open) setConfirmText("");
  }, [open]);

  const canDelete = confirmText.trim().toUpperCase() === DELETE_PHRASE && !working;

  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) onOpenChange(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-red-700">
            <Trash2 className="h-5 w-5" /> Delete this task permanently?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left">
              <div className="rounded-md border-l-4 border-red-600 bg-red-50 px-3 py-2">
                <p className="text-sm font-semibold text-red-900">
                  This permanently removes “{task?.title}” and its ENTIRE comment
                  and activity history. This cannot be undone.
                </p>
              </div>
              {task?.status === "approved" && (
                <p className="text-sm font-medium text-amber-700">
                  Heads up: this task was already completed and approved. Deleting it
                  erases the record that the work was done.
                </p>
              )}
              <p className="text-sm text-muted-foreground">
                If you only want it out of the queue, use{" "}
                <span className="font-medium text-foreground">Cancel task</span> instead —
                that keeps the history. To delete anyway, type{" "}
                <span className="font-semibold text-foreground">{DELETE_PHRASE}</span> below.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="task-delete-confirm">Type {DELETE_PHRASE} to confirm</Label>
          <Input
            id="task-delete-confirm"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={DELETE_PHRASE}
            autoComplete="off"
          />
        </div>

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={working}>
            Keep task
          </Button>
          <Button
            className="bg-red-600 text-white hover:bg-red-700"
            disabled={!canDelete}
            onClick={() => { onConfirm(); onOpenChange(false); }}
          >
            {working ? "Deleting…" : "Delete permanently"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── Task detail + unified timeline ──────────────────────────────────────────

// Display an ISO timestamp in Pacific time (standing TZ rule: display formatting
// uses America/Los_Angeles explicitly). Bare timestamps are normalized to UTC
// first (CLAUDE.md §15).
function fmtWhen(iso) {
  if (!iso) return "";
  const hasZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  const norm = hasZone ? iso : `${iso}Z`;
  try {
    return new Date(norm).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

// Date-only Pacific rendering ("Aug 26") for the "Escalated <date>" button
// label. Same normalization rule as fmtWhen.
function fmtDay(iso) {
  if (!iso) return "";
  const hasZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  try {
    return new Date(hasZone ? iso : `${iso}Z`).toLocaleDateString("en-US", {
      timeZone: "America/Los_Angeles", month: "short", day: "numeric",
    });
  } catch {
    return iso;
  }
}

// Same Pacific-time rule as fmtWhen, but WITH the year — for the permanent
// "Approved by X on …" record, which is read back long after the fact.
function fmtApprovalWhen(iso) {
  if (!iso) return "—";
  const hasZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  const norm = hasZone ? iso : `${iso}Z`;
  try {
    return new Date(norm).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short", day: "numeric", year: "numeric",
      hour: "numeric", minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

// Human line for a task_event row. actor_id null = the scheduled sweep (System).
function eventLine(ev, nameOf, { showCorrected = false } = {}) {
  const who = ev.actor_id ? nameOf(ev.actor_id) : "System";
  const selfClosed = (ev.detail || "").includes("self-closed");
  // An action taken under a coverage window still names the ACTOR first — the
  // covered person is shown after it, never in place of it. See src/lib/coverage.js.
  const covering = coveringFromDetail(ev.detail);
  const cov = covering ? ` (covering for ${covering})` : "";
  // The coverage segment is rendered by `cov`; strip it from any detail we echo.
  const detail = detailWithoutCovering(ev.detail);
  switch (ev.event) {
    case "created":
      if ((detail || "").startsWith("error reported")) {
        return `${who} submitted a possible correction${detail ? ` (${detail.replace(/^error reported · /, "")})` : ""}`;
      }
      if ((detail || "").startsWith("department task")) {
        return `${who} created this task for a department (${detail.replace(/^department task · /, "")})`;
      }
      if ((detail || "").startsWith("insurance verification")) {
        return `Raised automatically — ${detail}`;
      }
      return `${who} created this task`;
    // The read receipt. One line, no status change.
    case "acknowledged": return `${who} acknowledged this task${cov}`;
    case "reassignment_requested": return `${who} requested reassignment${cov}${detail ? `: ${detail}` : ""}`;
    case "reassigned": return `${who} reassigned this task${detail ? ` (${detail})` : ""}`;
    case "reassignment_declined": return `${who} declined the reassignment request${detail ? `: ${detail}` : ""}`;
    case "verification_recorded": return `${who} recorded the verification outcome${cov}${detail ? `: ${detail}` : ""}`;
    case "submitted":
      if (!selfClosed) return `${who} submitted for review${cov}`;
      return (detail || "").includes("assignee is the reviewer")
        ? `${who} completed this task (own reviewer — no review step)${cov}`
        : `${who} completed this task (no reviewer)${cov}`;
    case "approved":
      if (selfClosed) return null;
      // Weekly birthday list: one person's Mark done closes the other copies
      // (trg_task_close_birthday_report_siblings). The detail already names
      // who sent it and when — show it as written, not as "X approved this".
      if ((detail || "").startsWith("Closed automatically - sent by ")) return detail;
      // PCP chase copies (trg_task_close_pcp_chase_siblings) close the same way.
      if ((detail || "").startsWith("Closed automatically - done by ")) return detail;
      // A PCP follow-up closed as the home's gap (close_pcp_followup_home_gap).
      if ((detail || "").startsWith("Home did not provide PCP")) return `${who} closed this — ${detail}${cov}`;
      if ((detail || "").startsWith("error closed")) {
        // Reads the same for both outcomes. A report closed before correction
        // tracking carries the old "· corrected / not corrected" suffix in its
        // detail; only Operations is shown it.
        const old = showCorrected && /· (not )?corrected/.test(detail)
          ? (detail.includes("not corrected") ? " — not corrected" : " — corrected")
          : "";
        return `${who} closed this possible correction${cov}${old}`;
      }
      return detail === "approval granted"
        ? `${who} approved this request${cov}`
        : `${who} approved this task${cov}`;
    // Written when an error report could not reach Operations. Kept loud on
    // purpose — it is the record that routing was broken at the time.
    case "routing_warning": return `⚠ Routing warning: ${detail || ev.detail || "unrouted"}`;
    case "declined": return `${who} declined this request${cov}${detail ? `: ${detail}` : ""}`;
    case "sent_back": return `${who} sent it back${cov}${detail ? `: ${detail}` : ""}`;
    // A question is NOT a rework — the wording keeps that distinction visible on
    // the timeline, and no rework_count was touched to produce this line.
    case "question_asked": return `${who} asked a question${cov}${detail ? `: ${detail}` : ""}`;
    case "change_requested": return `${who} requested a change${cov}${detail ? `: ${detail}` : ""}`;
    case "reopened":
      return detail === "approval revoked on reopen"
        ? `${who} reopened this request — the earlier approval no longer stands${cov}`
        : detail === "error report reopened"
          ? `${who} reopened this possible correction${cov}`
          : `${who} reopened this task${cov}`;
    case "edited": return `${who} edited this task${detail ? `: ${detail}` : ""}`;
    case "reminded": return `Reminder sent${ev.detail ? ` (${ev.detail})` : ""}`;
    case "escalated": return `Escalated${ev.detail ? ` (${ev.detail})` : ""}`;
    case "cancelled": return `${who} cancelled this task`;
    // A snooze is not a status change — the wording says "put down", never
    // "closed", because the task is still open and still owed.
    case "snoozed": return `${who} snoozed this task${detail ? ` — ${detail}` : ""}`;
    case "unsnoozed": return `${who} brought this task back into the queue`;
    default: return `${who} · ${ev.event}`;
  }
}

function TaskDetailDialog({
  siblingTasks = [], task, open, onOpenChange, currentUser, functionalRole, nameFor: nameForProp, legalNameFor, assignableUsers, userMap,
  roleFor, approverOptions, residents, facilities, facilityForResident,
  daysSinceActivity, coveredIds, onPostUpdate, onEditComment, onSubmit, onApprove, onSendBack,
  onAskQuestion, onRequestChange, onReopenTask, onEscalate, onSnooze,
  onAttachToTask, onEditTask, onCancelTask, onDeleteTask, busy,
  mayCloseErrors = false, onConfirmError, onNotAnError, correctionStatusOf = () => null,
  errorMadeByUsers = [], onConfirmMadeBy, onSetErrorOutcome, onSetErrorType,
  // False until the review-outcome / type columns exist (the page's probe).
  errorReviewReady = false,
  mayReassign = false, reassignRequests = [],
  onAcknowledge, onRequestReassignment, onReassign, onDeclineReassignment, onRecordOutcome,
  mayDecideApproval, onApproveApproval, onDeclineApproval, onAskApprovalQuestion,
}) {
  const qc = useQueryClient();
  const taskId = task?.id || null;
  const { canOpenResident } = React.useContext(TaskLinkNames);
  // Lawsuit review task (task_type 'legal_case'): a SHARED executive task with
  // no parties. It is worked from the Lawsuits page (Log update / Resolve), so
  // every assignee-seat and admin action below is off for it, and its authors
  // render through the Lawsuits label rule ("CRM Admin" for a system-role
  // author). Every other task keeps nameFor exactly as before.
  const legal = isLegalTask(task);
  const nameFor = legal && legalNameFor ? legalNameFor : nameForProp;

  // The resident's Notes entry that mirrors this approval request (written by
  // the database — see src/lib/approvalQuestions.js). Used only for the
  // "View in resident Notes" deep link.
  const approvalNoteResidentId =
    task && isApprovalRequest(task) && task.resident_id ? task.resident_id : null;
  const { data: approvalNoteId = null } = useQuery({
    queryKey: ["approval-resident-note", taskId, approvalNoteResidentId],
    enabled: !!taskId && open && !!approvalNoteResidentId && canOpenResident,
    staleTime: 30000,
    queryFn: async () => {
      const rows = await base44.entities.ResidentNote.filter({ source_task_id: taskId }, "-created_date", 1);
      const note = Array.isArray(rows) ? rows.find((n) => !n.deleted_at) : null;
      return note?.id || null;
    },
  });
  const [editOpen, setEditOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Thread = task_comment rows + task_event rows for this task, fetched together.
  const { data: thread = { comments: [], events: [] }, isLoading } = useQuery({
    queryKey: ["task-thread", taskId],
    enabled: !!taskId && open,
    staleTime: 3000,
    queryFn: async () => {
      const [comments, events] = await Promise.all([
        filterAll("TaskComment", { task_id: taskId }, "created_at").catch(() => []),
        filterAll("TaskEvent", { task_id: taskId }, "created_at").catch(() => []),
      ]);
      return {
        comments: Array.isArray(comments) ? comments : [],
        events: Array.isArray(events) ? events : [],
      };
    },
  });

  // Opening the thread = the viewer has "seen" it → resolve their unresolved
  // task_comment alert so the next comment re-arms an email (Step 4 throttle).
  React.useEffect(() => {
    if (!open || !taskId || !currentUser?.id) return;
    markTaskCommentsViewed(base44, { taskId, viewerId: currentUser.id }).then(() => {
      qc.invalidateQueries({ queryKey: ["system-alerts"] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
    });
  }, [open, taskId, currentUser?.id, qc]);

  // Merge into ONE chronological timeline, oldest→newest (newest last, chat
  // style). approved-on-self-close returns null from eventLine and is dropped so
  // a self-close reads as a single "completed" line.
  const timeline = useMemo(() => {
    const items = [];
    for (const c of thread.comments) {
      items.push({ kind: "comment", id: `c_${c.id}`, at: c.created_at, comment: c });
    }
    for (const e of thread.events) {
      // A review-outcome line is for Operations only: the reporter's view
      // must read the same whether the report was confirmed or not.
      if (!mayCloseErrors && e.event === "edited" && isErrorReviewEventDetail(e.detail)) continue;
      const line = eventLine(e, nameFor, { showCorrected: mayCloseErrors });
      if (line) items.push({ kind: "event", id: `e_${e.id}`, at: e.created_at, line });
    }
    items.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
    return items;
  }, [thread, nameFor, mayCloseErrors]);

  if (!task) return null;

  // Standing to act. Coverage widens exactly two seats — assignee and reviewer —
  // and nothing else: it does NOT confer edit / cancel / delete over the task
  // (those keep their own tiers below), and it does not change who the task
  // belongs to. Everything done here still records currentUser as the actor.
  const covers = (partyId) => !!partyId && !!coveredIds?.has?.(partyId);
  const isAssignee = currentUser?.id && currentUser.id === task.assigned_to;
  const isReviewer = currentUser?.id && currentUser.id === task.reviewer_id;
  const coveringAssignee = !isAssignee && covers(task.assigned_to);
  const coveringReviewer = !isReviewer && covers(task.reviewer_id);
  const approval = isApprovalRequest(task);
  const errorReport = isErrorFound(task);
  // Closing from the assignee seat. This is the SAME predicate the queue card
  // uses, and it refuses an approval request for EVERYONE — the requester and,
  // under a coverage window, their backup. An approval request has no reviewer,
  // so an unguarded submit here would self-close it to 'approved' with no exec
  // involved. Coverage widens who sits in this seat, never what the seat may do.
  const canSubmit = !legal && canCloseFromAssigneeSeat({
    task,
    userId: currentUser?.id,
    coveredIds,
  });
  const canReview = (isReviewer || coveringReviewer) && task.status === "submitted";
  const coveringFor = coveringAssignee
    ? nameFor(task.assigned_to)
    : coveringReviewer
      ? nameFor(task.reviewer_id)
      : null;

  // Edit / cancel / delete standing. A terminal task (approved / cancelled) is
  // no longer editable or cancellable — for a mis-filed one, delete is the only
  // remaining lever. Users with no standing at all see none of these controls.
  const terminal = task.status === "approved" || task.status === "cancelled";
  const mayEdit = !legal && !terminal && canEditTask(task, currentUser, functionalRole);
  const mayCancel = !legal && !terminal && canCancelTask(task, currentUser, functionalRole);
  // A recurring copy is never deleted (the database guard refuses it for
  // everyone); it is cancelled instead. Same as a lawsuit task: no Delete.
  // An Administrator Overseer may delete only a plain task SHE created (assigned to her at any time, or to someone else while untouched):
  // canOverseerDeleteTask mirrors the database rule public.overseer_can_delete_task(). The thread is passed only once it has loaded.
  const mayDelete =
    !legal &&
    !isRecurringTask(task) &&
    (canDeleteTask(functionalRole) ||
      canOverseerDeleteTask(task, currentUser?.id, functionalRole, isLoading ? null : thread.comments));

  // Reopen is a SEPARATE gate from mayEdit (which is gated on !terminal — a
  // reopen is by definition an action ON a terminal task). Same narrow tier as
  // delete: executive_director / app_manager only, because undoing a sign-off
  // rewrites what the organization already recorded as done.
  //
  // 'approved' ONLY. A cancelled task stays closed — cancellation is a decision
  // that the work is not happening, and restarting it is a NEW task.
  const mayReopen = !legal && canReopenTask(task, functionalRole) && task.status === "approved";

  // Manual escalation: the creator, the reviewer, or the task-admin tier, on
  // live work only. Once escalated, the button stays visible but disabled — the
  // task carries one escalation, exactly as the daily sweep records one.
  const mayEscalate = !legal && !terminal && canEscalateTask(task, currentUser, functionalRole);

  // The assignee can't edit their task, but they can formally ask for a change.
  // This is the assignee SEAT, so coverage widens it exactly as it widens
  // submit — a backup working the queue needs the same voice the person out
  // would have had. Escalate / reopen are NOT widened: those carry their own
  // tiers (canEscalateTask / canDeleteTask), unchanged by coverage.
  const mayRequestChange = !legal && !terminal && !!(isAssignee || coveringAssignee);

  // An Administrator Overseer cannot move the due date of her own task (the database refuses it). Her way to get more time is one
  // request per task (see src/lib/taskExtensions.js). Shown in the same slot as "Request change"; everyone else's screen is unchanged.
  const isOverseerViewer = functionalRole === "home_overseer";
  const mayAskExtensionBase = !legal && !!isAssignee && isOverseerViewer
    && canAskForExtension({ task, userId: currentUser?.id, isOverseer: true, pendingRequest: null });

  // Who may snooze: anyone with a seat on live work — the assignee, the
  // reviewer, either of their backups, or the edit tier (creator / task admin).
  // It is deliberately wider than Edit: a snooze changes no task content, and
  // the person who has to look at the task every morning is the one who knows
  // it cannot be moved this week. Terminal tasks are never snoozed — there is
  // nothing left to hide.
  const maySnooze =
    !legal &&
    !terminal &&
    !!(isAssignee || coveringAssignee || isReviewer || coveringReviewer || mayEdit);

  // The read receipt: assignee seat only, hidden where none is owed.
  const mayAck = !legal && canAcknowledge({ task, userId: currentUser?.id, coveredIds });
  // The open reassignment request on this task, if any.
  const pendingReassign = pendingRequestFor(reassignRequests, task.id);
  const mayRequestReassign = !legal && canRequestReassignment({
    task, userId: currentUser?.id, coveredIds, requests: reassignRequests,
  });
  const verification = isInsuranceVerification(task);
  const mayRecordOutcome = canRecordOutcome({
    task, userId: currentUser?.id, coveredIds, mayEdit,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap pr-6">
            {task.title}
            <PriorityBadge priority={task.priority} />
            <StatusBadge task={task} />
            <ApprovalBadge task={task} />
            <QuestionPendingBadge task={task} />
            <ErrorFoundBadge task={task} />
            <CorrectionNeededChip task={task} />
            <VerificationBadge task={task} />
            <DepartmentChip task={task} />
            <SourceChip task={task} />
            <AutoChip task={task} />
            <TaskLinkChips task={task} />
            <CoveringBadge coveringFor={coveringFor} />
            <AckBadge task={task} />
            <ReassignPendingBadge request={pendingReassign} />
            <SnoozedBadge task={task} />
            {isOverdue(task) && (
              <Badge className="bg-red-100 text-red-700 border-0 gap-1">
                <Clock className="w-3 h-3" /> Overdue
              </Badge>
            )}
            <SilenceMarker status={task.status} daysSinceActivity={daysSinceActivity} />
          </DialogTitle>
          {(mayEdit || mayCancel || mayDelete || mayReopen || mayEscalate || maySnooze || mayAck) && (
            <div className="flex flex-wrap items-center gap-1 pt-1">
              {mayAck && onAcknowledge && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={onAcknowledge} className="h-7 gap-1.5 px-2 text-xs"
                  title="Let the creator know you have seen this. Changes nothing else."
                >
                  <Eye className="w-3.5 h-3.5" /> Acknowledge
                </Button>
              )}
              {maySnooze && onSnooze && (
                <SnoozeMenu task={task} onSnooze={onSnooze} busy={busy} />
              )}
              {mayEdit && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => setEditOpen(true)} className="h-7 gap-1.5 px-2 text-xs"
                >
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </Button>
              )}
              {mayCancel && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => setCancelOpen(true)} className="h-7 gap-1.5 px-2 text-xs"
                >
                  <Ban className="w-3.5 h-3.5" /> Cancel task
                </Button>
              )}
              {mayEscalate && (
                <Button
                  size="sm" variant="ghost"
                  disabled={busy || !!task.escalated_at}
                  onClick={onEscalate}
                  className="h-7 gap-1.5 px-2 text-xs text-amber-700 hover:text-amber-800 hover:bg-amber-50"
                  title={
                    task.escalated_at
                      ? `Already escalated${task.escalated_to ? ` to ${nameFor(task.escalated_to)}` : ""}`
                      : "Raise this to the reviewer / creator now, without waiting for the daily sweep"
                  }
                >
                  <ArrowUpCircle className="w-3.5 h-3.5" />
                  {task.escalated_at ? `Escalated ${fmtDay(task.escalated_at)}` : "Escalate"}
                </Button>
              )}
              {mayReopen && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={onReopenTask}
                  className="h-7 gap-1.5 px-2 text-xs"
                  title="Put this approved task back in the assignee's queue"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reopen
                </Button>
              )}
              {mayDelete && (
                <Button
                  size="sm" variant="ghost" disabled={busy}
                  onClick={() => setDeleteOpen(true)}
                  className="h-7 gap-1.5 px-2 text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </Button>
              )}
            </div>
          )}
        </DialogHeader>

        {/* Task facts */}
        <div className="text-sm space-y-1">
          {approval && (
            <p className="text-lg font-bold">
              {formatApprovalAsk(task)}
              <span className="text-sm font-normal text-muted-foreground">
                {" "}· {approvalCategoryLabel(task.approval_category)}
              </span>
            </p>
          )}
          {approval && duplicateReimbursements(task, siblingTasks).length > 0 && (
            <p className="text-xs text-amber-700" data-testid="reimbursement-duplicate-warning-detail">
              Heads up: another reimbursement request points at the same earlier purchase approval (
              {duplicateReimbursements(task, siblingTasks).map((d) => d.title).join("; ")}). Check this is not a double claim.
            </p>
          )}
          {approval && (
            <ApprovalAboutLine
              task={task}
              nameFor={nameForProp}
              residentNameFor={(id) => {
                const r = (residents || []).find((x) => x.id === id);
                return r ? residentDisplayName(r) : "";
              }}
            />
          )}
          {approval && task.approval_day_rate != null && <DayPayStatus taskId={task.id} />}
          <p><span className="font-medium">Done when:</span> {task.acceptance_criteria}</p>
          {/* Placement approval: the assessments, Approve / Deny and Ask a question, right in the task. */}
          {task.task_type === "placement_approval" && (
            <PlacementApprovalTaskPanel task={task} onPostUpdate={onPostUpdate} busy={busy} />
          )}
          {/* Maintenance repair from a walkthrough: proof photos + approval. Draws nothing unless the server's switch is on and this is a repair. */}
          {task.task_type === "walkthrough_item" && (
            <MaintenanceProofPanel
              taskId={task.id}
              onChanged={() => {
                qc.invalidateQueries({ queryKey: ["tasks"] });
                qc.invalidateQueries({ queryKey: ["task-thread", taskId] });
              }}
            />
          )}
          {task.description && (
            <p className="text-xs text-muted-foreground whitespace-pre-wrap">{task.description}</p>
          )}
          <WalkthroughTaskPhotos task={task} auto />
          {task.task_type === "maintenance_request" && <MaintenanceRequestRouting taskId={task.id} />}
          {legal && (
            <p className="text-xs text-muted-foreground">
              Shared executive review — any one update moves it for everyone.{" "}
              <Link to={legalCaseHref(task, { log: true })} className="text-primary hover:underline">
                Open case &amp; log update
              </Link>
            </p>
          )}
          {!legal && <p className="text-xs text-muted-foreground">
            {approval ? "Requested by: " : errorReport ? "Reported by: " : "Assignee: "}
            {nameFor(task.assigned_to)}
            {approval
              ? " · Decided by: the executive tier (first decision wins)"
              : errorReport
                ? " · Closed by: Operations"
                : ` · Reviewer: ${reviewerLine(task, { nameFor, selfCloses: selfClosesOnSubmit(task) })}`}
            {" · "}Due {task.due_date || "—"}
          </p>}
          {legal && <p className="text-xs text-muted-foreground">Next review {task.due_date || "—"}</p>}
          {/* The read receipt, where one is owed. Display only. */}
          {needsAcknowledgment(task) && (
            <p className={`text-xs ${isAcknowledged(task) ? "text-emerald-700" : "text-muted-foreground"}`}>
              {isAcknowledged(task)
                ? `Acknowledged by ${nameFor(task.acknowledged_by)} on ${fmtWhen(task.acknowledged_at)}`
                : isUnacknowledged(task)
                  ? "Not yet acknowledged by the assignee."
                  : null}
            </p>
          )}
          {/* How a department task arrived, for life. */}
          {task.department && (
            <p className="text-xs text-cyan-800">
              Handed to the {departmentLabel(task.department)} department and routed to its default
              assignee. Only Operations or an Executive can redirect it.
            </p>
          )}
          {errorReport && (
            <ErrorFacts
              task={task}
              nameFor={nameFor}
              showOutcome={mayCloseErrors && errorReviewReady}
              correction={
                mayCloseErrors
                  ? (() => {
                      const c = errorFoundClass(task, correctionStatusOf);
                      return c.stage ? ERROR_STAGE_LABELS[c.stage] : null;
                    })()
                  : null
              }
            />
          )}
          {/* Operations' review panel — decisions on an open report, outcome
              and type on a closed one. Never rendered for the reporter. */}
          {errorReport && mayCloseErrors && (errorReviewReady || task.status === "pending") && (
            <ErrorReviewControls
              task={task}
              open={task.status === "pending"}
              onConfirmError={onConfirmError}
              onNotAnError={onNotAnError}
              onSetOutcome={onSetErrorOutcome}
              onSetErrorType={errorReviewReady ? onSetErrorType : undefined}
              busy={busy}
            />
          )}
          {/* A recorded verification outcome is the permanent record. */}
          {verification && task.verification_outcome && (
            <p className="text-xs font-medium text-foreground">
              Outcome: {outcomeLabel(task.verification_outcome)}
              {task.verification_note ? ` — ${task.verification_note}` : ""}
            </p>
          )}
          {/* The permanent record that the approval existed. */}
          <ApprovedByLine task={task} nameFor={nameFor} />
          {/* …and that Operations closed the error report. */}
          <ErrorClosedByLine task={task} nameFor={nameFor} />
          {approval && task.status === "rework" && task.review_note && (
            <p className="text-xs font-medium text-red-600">Declined: {task.review_note}</p>
          )}
          {/* The request's full history is mirrored to the resident's Notes. */}
          {approval && task.resident_id && canOpenResident && (
            <p className="text-xs">
              <Link
                to={`/residents/${task.resident_id}?tab=notes${approvalNoteId ? `&note=${approvalNoteId}` : ""}`}
                className="text-blue-600 hover:underline"
              >
                View in resident Notes
              </Link>
            </p>
          )}
          <AttachmentsRow task={task} />
          {/* auth_renewal tasks get the authorization's current end date and a
              shortcut straight to the editor. Closing one is the nightly sync's
              job, never a button here — see src/lib/authRenewalTasks.js. */}
          {isAuthRenewalTask(task) && (
            <div className="pt-2">
              <AuthRenewalPanel task={task} />
            </div>
          )}
          {isLapsePauseTask(task) && (
            <div className="pt-2">
              <LapsePausePanel task={task} />
            </div>
          )}
        </div>

        {/* Unified timeline */}
        <div className="border-t pt-3 mt-1">
          <p className="text-xs font-semibold text-muted-foreground mb-2">Activity</p>
          {isLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : timeline.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 text-center">No activity yet. Post the first update below.</p>
          ) : (
            <div className="space-y-3">
              {timeline.map((item) =>
                item.kind === "event" ? (
                  <TimelineEvent key={item.id} when={fmtWhen(item.at)} line={item.line} />
                ) : (
                  <TimelineComment
                    key={item.id}
                    comment={item.comment}
                    authorName={nameFor(item.comment.author_id)}
                    canEdit={canEditComment(item.comment, currentUser?.id)}
                    onEdit={(body) => onEditComment(item.comment, body)}
                    busy={busy}
                  />
                ),
              )}
            </div>
          )}
        </div>

        {coveringFor && (
          <p className="text-xs text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-3 py-2">
            You&rsquo;re acting on this while covering for {coveringFor}. Anything you submit,
            approve, send back, or post is recorded under your name.
          </p>
        )}

        {/* Error Found: Operations' "Who made the error?" picker on an open
            report. The decision itself is in the review panel above. */}
        {errorReport && task.status === "pending" && mayCloseErrors && (
          <ErrorCloseControls
            task={task}
            canClose={mayCloseErrors}
            busy={busy}
            madeByUsers={withCurrentUser(errorMadeByUsers, userMap, task.error_made_by)}
            onConfirmMadeBy={mayCloseErrors ? onConfirmMadeBy : undefined}
          />
        )}

        {/* Reassignment: the open request (for Operations to decide, or for
            the requester to see it is waiting), the assignee's "request"
            form, or — for the narrow tier — a plain reassign control. */}
        {!legal && !terminal && (pendingReassign || mayRequestReassign || mayReassign) && (
          <ReassignmentPanel
            task={task}
            request={pendingReassign}
            nameFor={nameFor}
            assignableUsers={assignableUsers}
            userMap={userMap}
            roleFor={roleFor}
            canDecide={mayReassign}
            canRequest={mayRequestReassign}
            busy={busy}
            onRequest={onRequestReassignment}
            onReassign={(newAssigneeId) => onReassign?.(newAssigneeId, pendingReassign)}
            onDecline={(reason) => onDeclineReassignment?.(pendingReassign, reason)}
          />
        )}

        {/* Approval request: the same Approve / Decline / Ask a question the
            Approvals tab card shows, for whoever may decide THIS request. */}
        {approval && task.status === "pending" && mayDecideApproval?.(task) && (
          <div className="border-t pt-3">
            <p className="text-xs font-semibold text-muted-foreground">Decision</p>
            <ApprovalDecisionControls
              onApprove={() => onApproveApproval?.(task)}
              onDecline={(reason) => onDeclineApproval?.(task, reason)}
              onAskQuestion={(question) => onAskApprovalQuestion?.(task, question)}
              busy={busy}
            />
          </div>
        )}

        {/* Insurance verification: outcome + note, the ONLY way it closes. */}
        {verification && mayRecordOutcome && (
          <VerificationOutcomePanel task={task} busy={busy} onRecord={onRecordOutcome} />
        )}

        {/* Composer + role actions */}
        <TaskComposer
          key={taskId}
          taskId={taskId}
          canSubmit={canSubmit}
          canReview={canReview}
          canRequestChange={mayRequestChange}
          canAskExtension={mayAskExtensionBase}
          extensionTask={task}
          hasReviewer={!!task.reviewer_id && !selfClosesOnSubmit(task)}
          filterTask={isFilterTask(task)}
          onPostUpdate={onPostUpdate}
          onSubmit={onSubmit}
          onApprove={onApprove}
          onSendBack={onSendBack}
          onAskQuestion={onAskQuestion}
          onRequestChange={onRequestChange}
          onAttachToTask={onAttachToTask}
          uploadedBy={currentUser?.email}
          busy={busy}
        />

        {mayEdit && (
          <EditTaskDialog
            open={editOpen}
            onOpenChange={setEditOpen}
            task={task}
            activeUsers={assignableUsers}
            userMap={userMap}
            roleFor={roleFor}
            approverOptions={approverOptions}
            residents={residents}
            facilities={facilities}
            facilityForResident={facilityForResident}
            onSave={onEditTask}
            saving={busy}
            canReassign={mayReassign}
            errorMadeByUsers={errorMadeByUsers}
            canEditType={canEditErrorType({ task, mayClose: mayCloseErrors, userId: currentUser?.id })}
            showErrorType={errorReviewReady}
          />
        )}
        {mayCancel && (
          <CancelTaskDialog
            open={cancelOpen}
            onOpenChange={setCancelOpen}
            task={task}
            onConfirm={onCancelTask}
            working={busy}
          />
        )}
        {mayDelete && (
          <DeleteTaskDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            task={task}
            onConfirm={onDeleteTask}
            working={busy}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TimelineEvent({ when, line }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="w-1.5 h-1.5 rounded-full bg-slate-300 flex-shrink-0" />
      <span>{line}</span>
      <span className="text-slate-400">· {when}</span>
    </div>
  );
}

function TimelineComment({ comment, authorName, canEdit, onEdit, busy }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body || "");
  const files = Array.isArray(comment.attachments) ? comment.attachments : [];

  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold inline-flex items-center gap-1.5">
          {authorName}
          {comment.kind === "question" && (
            <Badge className="border-0 bg-amber-100 text-amber-800 gap-1 px-1.5 py-0 text-[10px] font-medium">
              <HelpCircle className="w-3 h-3" /> asked a question
            </Badge>
          )}
          {comment.kind === "reply" && (
            <Badge className="border-0 bg-emerald-100 text-emerald-800 px-1.5 py-0 text-[10px] font-medium">
              answered
            </Badge>
          )}
        </span>
        <span className="text-xs text-slate-400">
          {fmtWhen(comment.created_at)}
          {comment.edited_at ? " · edited" : ""}
        </span>
      </div>
      {editing ? (
        <div className="mt-1 space-y-2">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} className="text-sm" />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || !draft.trim()}
              onClick={async () => {
                await onEdit(draft.trim());
                setEditing(false);
              }}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setDraft(comment.body || ""); setEditing(false); }}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm mt-0.5 whitespace-pre-wrap">{comment.body}</p>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-1.5">
              {files.map((f, i) => (
                <TaskAttachmentLink
                  key={i}
                  file={f}
                  className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline bg-blue-50 rounded px-2 py-1"
                >
                  <Paperclip className="w-3 h-3" /> {f.name || "attachment"}
                </TaskAttachmentLink>
              ))}
            </div>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => { setDraft(comment.body || ""); setEditing(true); }}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mt-1"
            >
              <Pencil className="w-3 h-3" /> Edit
            </button>
          )}
        </>
      )}
    </div>
  );
}

// Composer for the detail dialog: post a progress update (comment, no status
// change) with optional attachments, plus the viewer's role action (submit /
// approve / send back). On submit, any staged comment text is posted first, so
// "submit with a comment attached" works in one click.
function TaskComposer({
  taskId, canSubmit, canReview, canRequestChange, canAskExtension = false, extensionTask = null, hasReviewer,
  filterTask = false, onPostUpdate, onSubmit, onApprove, onSendBack, onAskQuestion, onRequestChange,
  onAttachToTask, uploadedBy, busy,
}) {
  const { toast } = useToast();
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  // Three inline-input actions share one pattern (text required to submit) and
  // one exclusivity rule: opening any of them closes the other two, so the
  // composer never shows two competing inputs at once.
  const [inlineAction, setInlineAction] = useState(null); // null | 'send_back' | 'question' | 'change' | 'extension'
  const { data: myExtensions = [] } = useMyExtensionRequests(extensionTask?.id, canAskExtension);
  const myPendingExtension = pendingRequestOf(myExtensions);
  const [inlineText, setInlineText] = useState("");
  const toggleInline = (which) => {
    setInlineAction((cur) => (cur === which ? null : which));
    setInlineText("");
  };
  const closeInline = () => { setInlineAction(null); setInlineText(""); };

  const reset = () => { setBody(""); setAttachments([]); };

  const handleUpload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadTaskAttachment(file, { folder: taskId });
      if (!res.success) throw new Error(res.error || "Upload failed");
      setAttachments((prev) => [
        ...prev,
        { name: res.filename, url: res.file_url, uploaded_at: new Date().toISOString(), uploaded_by: uploadedBy },
      ]);
    } catch (e) {
      toast({ title: "Upload failed", description: e.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  // Paste a screenshot into the update box: each clipboard image is uploaded
  // and staged like a file from "Attach". Text pastes are left alone — the
  // event is only swallowed when an image was captured.
  const handlePaste = (e) => {
    const items = e.clipboardData?.items;
    if (!items || busy || uploading) return;
    const images = [];
    for (const it of items) {
      if (it.kind === "file" && it.type?.startsWith("image/")) {
        const blob = it.getAsFile();
        if (blob) images.push(new File([blob], `screenshot-${Date.now()}-${images.length}.png`, { type: blob.type || "image/png" }));
      }
    }
    if (images.length === 0) return;
    e.preventDefault();
    (async () => {
      for (const f of images) await handleUpload(f);
    })();
  };

  const post = async () => {
    if (!body.trim() && attachments.length === 0) return;
    await onPostUpdate(body.trim(), attachments);
    reset();
  };

  // Submit for review / mark done. Posts the composer text as a comment first if
  // present (Step 2: "optionally with a comment attached").
  // outcome: the monthly filter check's answer ("replaced" / "not_needed"); undefined for every other task.
  const submit = async (outcome) => {
    if (body.trim() || attachments.length > 0) {
      await onPostUpdate(body.trim(), attachments);
      reset();
    }
    onSubmit(outcome);
  };

  return (
    <div className="border-t pt-3 mt-1 space-y-2">
      <Label className="text-xs">Post an update</Label>
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onPaste={handlePaste}
        placeholder="Report progress here — this notifies the others but does not submit for review. You can paste a screenshot."
        rows={2}
        className="text-sm"
      />
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 rounded px-2 py-1">
              <Paperclip className="w-3 h-3" /> {f.name}
              <button type="button" onClick={() => setAttachments((p) => p.filter((_, j) => j !== i))}>
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer text-muted-foreground hover:text-foreground">
          <Paperclip className="w-3.5 h-3.5" /> {uploading ? "Uploading…" : "Attach"}
          <input
            type="file"
            className="hidden"
            disabled={busy || uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleUpload(file);
              e.target.value = "";
            }}
          />
        </label>
        <Button size="sm" variant="outline" disabled={busy || uploading || (!body.trim() && attachments.length === 0)} onClick={post} className="gap-1.5">
          <MessageSquare className="w-4 h-4" /> Post update
        </Button>

        <div className="flex-1" />

        {canSubmit && filterTask && (
          <>
            <Button size="sm" disabled={busy || uploading} onClick={() => submit("replaced")} className="gap-1.5">
              <CheckCircle2 className="w-4 h-4" /> {FILTER_OUTCOMES.replaced}
            </Button>
            <Button size="sm" variant="outline" disabled={busy || uploading} onClick={() => submit("not_needed")} className="gap-1.5">
              {FILTER_OUTCOMES.not_needed}
            </Button>
          </>
        )}
        {canSubmit && !filterTask && (
          <Button size="sm" disabled={busy || uploading} onClick={() => submit()} className="gap-1.5">
            {hasReviewer ? <><Send className="w-4 h-4" /> Submit for review</> : <><CheckCircle2 className="w-4 h-4" /> Mark done</>}
          </Button>
        )}
        {canRequestChange && (
          <Button
            size="sm" variant="outline" disabled={busy}
            onClick={() => toggleInline("change")}
            className="gap-1.5"
            title="You can't edit this task — ask the creator or reviewer to change it"
          >
            <HelpCircle className="w-4 h-4" /> Request change
          </Button>
        )}
        {canAskExtension && !myPendingExtension && (
          <Button
            size="sm" variant="outline" disabled={busy}
            onClick={() => toggleInline("extension")}
            className="gap-1.5"
            title="You can't edit the due date yourself. A new date up to 7 days later uses your one extension and applies now; any other request goes to an approver"
          >
            <CalendarClock className="w-4 h-4" /> Ask for more time
          </Button>
        )}
        {canReview && (
          <>
            <Button size="sm" disabled={busy} onClick={onApprove} className="gap-1.5 bg-emerald-600 hover:bg-emerald-700">
              <CheckCircle2 className="w-4 h-4" /> Approve
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => toggleInline("send_back")} className="gap-1.5">
              <Undo2 className="w-4 h-4" /> Send back
            </Button>
            <Button
              size="sm" variant="outline" disabled={busy}
              onClick={() => toggleInline("question")}
              className="gap-1.5"
              title="Ask the assignee something without sending the task back"
            >
              <MessageSquare className="w-4 h-4" /> Ask a question
            </Button>
          </>
        )}
      </div>

      {canReview && inlineAction === "send_back" && (
        <div className="flex items-center gap-2">
          <Input
            value={inlineText}
            onChange={(e) => setInlineText(e.target.value)}
            placeholder="Why is this going back? (required)"
            className="h-9 text-sm"
          />
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || !inlineText.trim()}
            onClick={() => { onSendBack(inlineText.trim()); closeInline(); }}
          >
            Send back
          </Button>
        </div>
      )}

      {canReview && inlineAction === "question" && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Input
              value={inlineText}
              onChange={(e) => setInlineText(e.target.value)}
              placeholder="What do you need to know? (required)"
              className="h-9 text-sm"
            />
            <Button
              size="sm"
              disabled={busy || !inlineText.trim()}
              onClick={() => { onAskQuestion(inlineText.trim()); closeInline(); }}
            >
              Send question
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            This is not a rework — it does not count against the assignee.
          </p>
        </div>
      )}

      {canRequestChange && inlineAction === "change" && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Input
              value={inlineText}
              onChange={(e) => setInlineText(e.target.value)}
              placeholder="What needs to change, and why? (required)"
              className="h-9 text-sm"
            />
            <Button
              size="sm"
              disabled={busy || !inlineText.trim()}
              onClick={() => { onRequestChange(inlineText.trim()); closeInline(); }}
            >
              Send request
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Posts to the thread and notifies whoever assigned this and whoever reviews it.
            Nothing on the task changes until they act on it.
          </p>
        </div>
      )}

      {canAskExtension && extensionTask && (
        <ExtensionRequestPanel
          task={extensionTask}
          formOpen={inlineAction === "extension"}
          onDone={closeInline}
        />
      )}
    </div>
  );
}

// ============================================================================
// WORKFORCE ACCESS SWEEP — every role gate on every Workforce route, in one file.
//
// WHY THIS FILE EXISTS
// Team Lead (compliance_manager) access to Workforce has been fixed FOUR times,
// one page at a time: unavailability (#608), payroll adjustments (#609), the
// loading-state denial (#610), and the scheduling board (this change). Each was
// the same defect — a per-file role allow-list that nobody kept in sync — found
// only when a user reported the symptom.
//
// So this file does not test one gate. It asserts the WHOLE Workforce surface at
// once, from both directions:
//
//   1. Every gate covering a Workforce route ADMITS compliance_manager.
//   2. Every pay gate still EXCLUDES it.
//
// A new Workforce gate that forgets the Team Lead now fails here instead of
// shipping. Add the route to WORKFORCE_ROUTES and the predicate to the relevant
// describe block whenever a new one is introduced.
// ============================================================================
import { describe, it, expect, vi } from 'vitest';

// The access modules pull in the Supabase-backed client / raw client at load
// time for their fetch hooks; the predicates under test are pure. Repo
// convention (see timecardApprovalAccess.test.js, attendanceExceptions.test.js).
vi.mock('@/api/base44Client', () => ({ base44: {} }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: {} }));
// attendanceAlertsData exports a React hook alongside its pure predicates, so it
// imports AuthContext -> app-params, which reads `window` at module load.
vi.mock('@/lib/AuthContext', () => ({ useAuth: () => ({}) }));

import { schedulingCaps, SCHEDULE_MANAGER_ROLES, SCHEDULE_ADMIN_ROLES } from '@/components/scheduling/permissions';
import { canApproveTimecards, seesAllHomesTimecards } from '@/lib/timecardApprovalAccess';
import {
  canAccess,
  canViewPayRates,
  canAccessPayroll,
  canCreatePayrollAdjustment,
  adjustmentSeesAllHomes,
  canReviewUnavailability,
  canReviewAllHomesUnavailability,
  canApproveDoubleShift,
  canSetDoNotRehire,
} from '@/lib/permissions';
import {
  roleMatchesAlert,
  attendanceAlertVisible,
  isAttendanceSupervisor,
  expandViewerRoles,
} from '@/lib/attendanceAlertsData';

const TEAM_LEAD = 'compliance_manager';

// The routes in scope. Every one of these must open for a Team Lead.
const WORKFORCE_ROUTES = [
  '/scheduling',
  '/staff',
  '/staff/abc-123',
  '/staff-import',
  '/timelogs',
  '/timesheets',
  '/timecard-approval',
  '/unavailability',
  '/training-dashboard',
  '/attendance-exceptions',
  '/attendance-alerts',
  '/staff-data-health',
];

// The pay pages. None of these may EVER open for a Team Lead.
const PAYROLL_ROUTES = [
  '/payroll-dashboard',
  '/payout-preview',
  '/contractor-disbursement-export',
  '/contractors',
];

// Roles that must be completely unaffected by this change.
const UNAFFECTED = ['caregiver', 'placement_agent'];

describe('routes — the whole Workforce surface opens for a Team Lead', () => {
  it.each(WORKFORCE_ROUTES)('%s is reachable', (path) => {
    expect(canAccess(TEAM_LEAD, 'user', path)).toBe(true);
  });

  it('a Home Director keeps the routes they already held', () => {
    ['/training-dashboard', '/attendance-alerts', '/staff-data-health', '/timecard-approval']
      .forEach((p) => expect(canAccess('home_director', 'user', p)).toBe(true));
  });

  it.each(UNAFFECTED)('%s is unaffected — no Workforce route opens', (role) => {
    WORKFORCE_ROUTES
      // /staff is not a placement route, but placement_agent DOES hold
      // /residents etc. — assert only the Workforce list, which it never had.
      .forEach((p) => expect(canAccess(role, 'user', p)).toBe(false));
  });
});

describe('pay — the one thing a Team Lead may never see', () => {
  it('canViewPayRates and canAccessPayroll still exclude it', () => {
    expect(canViewPayRates(TEAM_LEAD)).toBe(false);
    expect(canAccessPayroll(TEAM_LEAD)).toBe(false);
  });

  it.each(PAYROLL_ROUTES)('%s stays closed', (path) => {
    expect(canAccess(TEAM_LEAD, 'user', path)).toBe(false);
  });

  it('a bare Workforce tab grant does not open a payroll page', () => {
    PAYROLL_ROUTES.forEach((p) => {
      expect(canAccess(TEAM_LEAD, 'user', p, [], ['Workforce'])).toBe(false);
    });
  });

  it('the pay-rate tier itself is unchanged', () => {
    ['app_manager', 'executive_director', 'office_manager']
      .forEach((r) => expect(canViewPayRates(r)).toBe(true));
    ['home_director', 'home_admin', 'accounting_manager', 'caregiver', 'placement_agent']
      .forEach((r) => expect(canViewPayRates(r)).toBe(false));
  });
});

describe('/scheduling — the reported bug', () => {
  it('a Team Lead can MANAGE the board (was "Read-only view.")', () => {
    const caps = schedulingCaps({ functionalRole: TEAM_LEAD, user: { role: 'user' } });
    expect(caps.canManage).toBe(true);
  });

  it('a Team Lead is NOT a scheduling admin — a LOCKED cell stays locked', () => {
    const caps = schedulingCaps({ functionalRole: TEAM_LEAD, user: { role: 'user' } });
    expect(caps.isAdmin).toBe(false);
    expect(SCHEDULE_ADMIN_ROLES.has(TEAM_LEAD)).toBe(false);
  });

  it('office_manager — the other omitted full-access role — can manage too', () => {
    expect(schedulingCaps({ functionalRole: 'office_manager', user: {} }).canManage).toBe(true);
  });

  it('locked-cell editing remains exactly app_manager / executive_director', () => {
    expect([...SCHEDULE_ADMIN_ROLES].sort()).toEqual(['app_manager', 'executive_director']);
  });

  it('the roles that could already manage still can', () => {
    ['app_manager', 'executive_director', 'home_director', 'home_admin', 'accounting_manager']
      .forEach((r) => expect(SCHEDULE_MANAGER_ROLES.has(r)).toBe(true));
  });

  it('a caregiver still gets the read-only board', () => {
    UNAFFECTED.forEach((r) => {
      expect(schedulingCaps({ functionalRole: r, user: { role: 'user' } }).canManage).toBe(false);
    });
  });

  it('platform admin (Troy) is a scheduling admin regardless of functional role', () => {
    expect(schedulingCaps({ functionalRole: 'caregiver', user: { role: 'admin' } }).isAdmin).toBe(true);
  });
});

describe('/attendance-alerts — role targeting admits a Team Lead, home scope does not widen', () => {
  // What raise_attendance_alert() actually writes today.
  const ALERT = { assigned_role: 'home_director', notify_roles: [], facility_id: 'home-2' };

  it('a Team Lead is admitted by a home_director-targeted row', () => {
    expect(roleMatchesAlert(ALERT, [TEAM_LEAD])).toBe(true);
  });

  it('a Home Director is admitted exactly as before', () => {
    expect(roleMatchesAlert(ALERT, ['home_director'])).toBe(true);
  });

  it('nobody else is admitted by the peer expansion', () => {
    ['caregiver', 'placement_agent', 'home_admin', 'accounting_manager']
      .forEach((r) => expect(roleMatchesAlert(ALERT, [r])).toBe(false));
  });

  it('expandViewerRoles is additive — it never drops a role', () => {
    expect(expandViewerRoles([TEAM_LEAD]).sort()).toEqual(['compliance_manager', 'home_director']);
    expect(expandViewerRoles(['caregiver'])).toEqual(['caregiver']);
    expect(expandViewerRoles([])).toEqual([]);
  });

  it('a Team Lead is NOT an all-homes supervisor', () => {
    expect(isAttendanceSupervisor(TEAM_LEAD, [], 'user')).toBe(false);
  });

  it('home scope still bites: their own home yes, another home no', () => {
    const scoped = { isSupervisor: false, roles: [TEAM_LEAD], allowedFacilityIds: ['home-2'] };
    expect(attendanceAlertVisible(ALERT, scoped)).toBe(true);
    expect(
      attendanceAlertVisible({ ...ALERT, facility_id: 'home-9' }, scoped),
    ).toBe(false);
  });

  it('an empty home set (the fail-closed loading state) shows nothing', () => {
    expect(
      attendanceAlertVisible(ALERT, { isSupervisor: false, roles: [TEAM_LEAD], allowedFacilityIds: [] }),
    ).toBe(false);
  });
});

describe('gates that already included the Team Lead — kept as a standing record', () => {
  it('/timecard-approval', () => {
    expect(canApproveTimecards(TEAM_LEAD)).toBe(true);
    expect(seesAllHomesTimecards(TEAM_LEAD)).toBe(false); // home-scoped
  });

  it('/unavailability', () => {
    expect(canReviewUnavailability(TEAM_LEAD, 'user')).toBe(true);
    expect(canReviewAllHomesUnavailability(TEAM_LEAD, 'user')).toBe(false); // home-scoped
  });

  it('payroll adjustments (an expense, not a wage)', () => {
    expect(canCreatePayrollAdjustment(TEAM_LEAD)).toBe(true);
    expect(adjustmentSeesAllHomes(TEAM_LEAD)).toBe(false); // home-scoped
  });
});

describe('gates deliberately left UNCHANGED — assert the current state, do not silently drift', () => {
  // Both are reported in the PR sweep table. They are non-pay Workforce actions
  // that a prior decision withheld from the Team Lead BY NAME, so they are not
  // swept in as part of "all of Workforce except pay". Flipping either is a
  // one-line change to permissions.js — and this test is what will notice.
  it('canApproveDoubleShift still excludes the Team Lead', () => {
    expect(canApproveDoubleShift(TEAM_LEAD)).toBe(false);
    expect(canApproveDoubleShift('home_director')).toBe(true);
  });

  it('canSetDoNotRehire still excludes the Team Lead AND the Home Director', () => {
    expect(canSetDoNotRehire(TEAM_LEAD, 'user')).toBe(false);
    expect(canSetDoNotRehire('home_director', 'user')).toBe(false);
    expect(canSetDoNotRehire('executive_director', 'user')).toBe(true);
  });
});

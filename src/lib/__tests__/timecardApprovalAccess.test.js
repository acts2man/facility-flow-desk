import { describe, it, expect, vi } from 'vitest';

// The module pulls in the Supabase-backed client for the scope hook's fetch;
// stub it out so the pure predicates can be exercised in isolation (mirrors
// timecardApprovalHelpers.test.js).
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import {
  canApproveTimecards,
  seesAllHomesTimecards,
  canSeeTimecardPay,
  scopeRowsToHomes,
  TIMECARD_APPROVER_ROLES,
} from '@/lib/timecardApprovalAccess';
import { canViewPayRates, canAccess, ROLE_NAV_ACCESS } from '@/lib/permissions';

const PAY_TIER = ['app_manager', 'executive_director', 'office_manager'];
const HOME_SCOPED_APPROVERS = ['home_director', 'compliance_manager'];
const NON_APPROVERS = [
  'caregiver',
  'home_admin',
  'placement_agent',
  'accounting_manager',
  'resident_services_coordinator',
  'it_department',
  null,
  undefined,
  '',
];

describe('canApproveTimecards — who may open the queue', () => {
  it('the pay-rate tier keeps exactly what it had', () => {
    PAY_TIER.forEach((r) => expect(canApproveTimecards(r)).toBe(true));
  });

  it('Home Directors and Team Leads can now approve', () => {
    HOME_SCOPED_APPROVERS.forEach((r) => expect(canApproveTimecards(r)).toBe(true));
  });

  it('nobody else can', () => {
    NON_APPROVERS.forEach((r) => expect(canApproveTimecards(r)).toBe(false));
  });
});

describe('approving is NOT seeing pay', () => {
  it('canSeeTimecardPay is exactly canViewPayRates', () => {
    [...TIMECARD_APPROVER_ROLES, ...NON_APPROVERS].forEach((r) => {
      expect(canSeeTimecardPay(r)).toBe(canViewPayRates(r));
    });
  });

  it('the new approvers hold NO pay-rate visibility', () => {
    HOME_SCOPED_APPROVERS.forEach((r) => {
      expect(canApproveTimecards(r)).toBe(true);
      expect(canSeeTimecardPay(r)).toBe(false);
    });
  });

  it('INVARIANT: an all-homes approver always holds canViewPayRates', () => {
    [...TIMECARD_APPROVER_ROLES].forEach((r) => {
      if (seesAllHomesTimecards(r)) expect(canViewPayRates(r)).toBe(true);
    });
  });

  it('INVARIANT: an approver outside the pay tier is always home-scoped', () => {
    [...TIMECARD_APPROVER_ROLES].forEach((r) => {
      if (!canViewPayRates(r)) expect(seesAllHomesTimecards(r)).toBe(false);
    });
  });
});

describe('scopeRowsToHomes — a reviewer never sees another home', () => {
  const rows = [
    { id: 'a', facilityId: 'H1' },
    { id: 'b', facilityId: 'H2' },
    { id: 'c', facilityId: 'H3' },
    { id: 'd', facilityId: null },
  ];

  it('null (all-homes tier) passes everything through untouched', () => {
    expect(scopeRowsToHomes(rows, null)).toBe(rows);
  });

  it('an array keeps only that reviewer\'s homes', () => {
    expect(scopeRowsToHomes(rows, ['H1', 'H3']).map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('an EMPTY array yields nothing — never everything', () => {
    expect(scopeRowsToHomes(rows, [])).toEqual([]);
  });

  it('a card with no home is dropped for a scoped reviewer', () => {
    expect(scopeRowsToHomes(rows, ['H1', 'H2', 'H3']).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('handles null/undefined row lists', () => {
    expect(scopeRowsToHomes(null, ['H1'])).toEqual([]);
    expect(scopeRowsToHomes(undefined, null)).toEqual([]);
  });
});

describe('route access — the page opens, the payroll pages stay shut', () => {
  it('home_director can reach /timecard-approval', () => {
    expect(canAccess('home_director', 'user', '/timecard-approval')).toBe(true);
    expect(ROLE_NAV_ACCESS.home_director).toContain('/timecard-approval');
    expect(ROLE_NAV_ACCESS.care_home_director).toContain('/timecard-approval');
  });

  it('compliance_manager (Team Lead) can reach /timecard-approval', () => {
    expect(canAccess('compliance_manager', 'user', '/timecard-approval')).toBe(true);
  });

  it('home_director still CANNOT reach any payroll page', () => {
    [
      '/payroll-dashboard',
      '/contractor-disbursement-export',
      '/payout-preview',
      '/contractors',
    ].forEach((p) => {
      expect(canAccess('home_director', 'user', p)).toBe(false);
      expect(canAccess('compliance_manager', 'user', p)).toBe(false);
    });
  });

  it('a Workforce tab grant does not open the payroll pages either', () => {
    expect(canAccess('home_director', 'user', '/payroll-dashboard', [], ['Workforce'])).toBe(false);
  });

  it('roles that cannot approve still cannot reach the page', () => {
    ['caregiver', 'home_admin', 'placement_agent'].forEach((r) => {
      expect(canAccess(r, 'user', '/timecard-approval')).toBe(false);
    });
  });
});

describe('dashboard quick links resolve for the roles that see them', () => {
  it('home_director can open /attendance-alerts (the retargeted link)', () => {
    expect(canAccess('home_director', 'user', '/attendance-alerts')).toBe(true);
  });

  it('home_admin can open /attendance-alerts (the retargeted link)', () => {
    expect(canAccess('home_admin', 'user', '/attendance-alerts')).toBe(true);
  });

  it('neither can open the /attendance-exceptions report they used to link to', () => {
    expect(canAccess('home_director', 'user', '/attendance-exceptions')).toBe(false);
    expect(canAccess('home_admin', 'user', '/attendance-exceptions')).toBe(false);
  });
});

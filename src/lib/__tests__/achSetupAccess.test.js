import { describe, it, expect } from 'vitest';
import { canAccess, canAccessAchSetup, ACH_SETUP_PATH } from '@/lib/permissions';
import { buildNavGroups } from '@/lib/navConfig';

// ACH Setup Needed is gated on the PLATFORM role, mirroring Administrative
// Personnel. It sits in the Payroll nav group but must NOT inherit the payroll
// tier: canAccessPayroll includes office_manager, and these rows carry pay
// exposure and bank account last-4 across companies. Accounting roles in
// particular must never reach it.
const P = ACH_SETUP_PATH;

const ALL_ROLES = [
  'app_manager', 'executive_director', 'office_manager', 'compliance_manager',
  'it_department', 'accounting_manager', 'resident_services_coordinator',
  'placement_agent', 'home_director', 'home_admin', 'caregiver', null,
];

const navCount = (role, platformRole, tabAccess = []) =>
  buildNavGroups(role, platformRole, [], tabAccess)
    .flatMap(g => g.items)
    .filter(i => i.path === P)
    .length;

describe('canAccessAchSetup', () => {
  it('is true only for platform role admin', () => {
    expect(canAccessAchSetup('admin')).toBe(true);
    expect(canAccessAchSetup('user')).toBe(false);
    expect(canAccessAchSetup(null)).toBe(false);
    expect(canAccessAchSetup(undefined)).toBe(false);
  });
});

describe('/ach-setup-needed route gating', () => {
  it('denies every functional role when the platform role is not admin', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, 'user', P, [], []), String(role)).toBe(false);
    }
  });

  it('denies the accounting seats explicitly', () => {
    // Named in the brief: billing standing is not standing to see cross-company
    // pay exposure. Belt-and-braces over the loop above.
    expect(canAccess('accounting_manager', 'user', P, [], ['Billing'])).toBe(false);
    expect(canAccess('accounting_manager', 'user', P, [], ['Payroll'])).toBe(false);
  });

  it('denies the payroll tier when the platform role is not admin', () => {
    // office_manager passes canAccessPayroll, so this is the case that proves
    // the gate is not leaning on PAYROLL_PATHS.
    expect(canAccess('office_manager', 'user', P, [], [])).toBe(false);
    expect(canAccess('executive_director', 'user', P, [], [])).toBe(false);
  });

  it('allows every functional role when the platform role IS admin', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, 'admin', P, [], []), String(role)).toBe(true);
    }
  });

  it('cannot be unlocked by a tab_access grant', () => {
    const tokens = ['Payroll', 'Workforce', 'Administrative', 'System Settings', 'Setup'];
    for (const role of ALL_ROLES) {
      expect(canAccess(role, 'user', P, [], tokens), String(role)).toBe(false);
    }
  });
});

describe('/ach-setup-needed nav gating', () => {
  it('hides the nav item for non-admin platform roles', () => {
    for (const role of ALL_ROLES) {
      expect(navCount(role, 'user'), String(role)).toBe(0);
    }
  });

  it('hides it even when a tab_access token names its group', () => {
    for (const role of ALL_ROLES) {
      expect(navCount(role, 'user', ['Payroll', 'Workforce']), String(role)).toBe(0);
    }
  });

  it('shows it exactly once for platform admins', () => {
    for (const role of ALL_ROLES) {
      // it_department renders its own fixed security sidebar and never sees
      // ALL_NAV_ITEMS, so it is the one seat with no entry either way.
      const expected = role === 'it_department' ? 0 : 1;
      expect(navCount(role, 'admin'), String(role)).toBe(expected);
    }
  });
});

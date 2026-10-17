import { describe, it, expect } from 'vitest';
import { canAccess, canAccessAdminPersonnel, ADMIN_PERSONNEL_PATH } from '@/lib/permissions';
import { buildNavGroups } from '@/lib/navConfig';

// Administrative Personnel is gated on the PLATFORM role, not a functional one,
// because the server-side predicate is `is_exec()` == user_profile.role='admin'.
// A functional-role gate would let an executive_director whose platform role is
// 'user' reach a page that then 42501s on every call.
const P = ADMIN_PERSONNEL_PATH;

// Every functional role in the app, including the blanket ones that short-circuit
// to `true` inside canAccess (executive_director / office_manager /
// compliance_manager) and the seats the brief names explicitly.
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

describe('canAccessAdminPersonnel', () => {
  it('is true only for platform role admin', () => {
    expect(canAccessAdminPersonnel('admin')).toBe(true);
    expect(canAccessAdminPersonnel('user')).toBe(false);
    expect(canAccessAdminPersonnel(null)).toBe(false);
    expect(canAccessAdminPersonnel(undefined)).toBe(false);
  });
});

describe('/admin-personnel route gating', () => {
  it('denies every functional role when the platform role is not admin', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, 'user', P, [], []), String(role)).toBe(false);
    }
  });

  it('allows every functional role when the platform role IS admin', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, 'admin', P, [], []), String(role)).toBe(true);
    }
  });

  it('cannot be unlocked by a tab_access grant', () => {
    // Every grantable group token, plus the group name this item uses (Executive,
    // formerly Administrative — the old label is kept in case it was ever stored).
    const tokens = ['Workforce', 'System Settings', 'Setup', 'Executive', 'Administrative'];
    for (const role of ALL_ROLES) {
      expect(canAccess(role, 'user', P, [], tokens), String(role)).toBe(false);
    }
  });
});

describe('/admin-personnel nav gating', () => {
  it('hides the nav item for non-admin platform roles', () => {
    for (const role of ALL_ROLES) {
      expect(navCount(role, 'user'), String(role)).toBe(0);
    }
  });

  it('hides it even when a tab_access token names its group', () => {
    for (const role of ALL_ROLES) {
      expect(navCount(role, 'user', ['Executive', 'Administrative', 'System Settings']), String(role)).toBe(0);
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

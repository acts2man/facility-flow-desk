import { describe, it, expect } from 'vitest';
import { canAccess } from '@/lib/permissions';

// Facilities nav group (Care Homes, Bed Lease incl. Bed Lease Payouts,
// Partner Facilities) granted to accounting_manager and
// resident_services_coordinator via ROLE_NAV_ACCESS. Mirrors
// TAB_CHILDREN.Facilities in tabAccessConfig.js.
describe('Facilities nav group access', () => {
  it('accounting_manager can reach Bed Lease and Bed Lease Payouts', () => {
    expect(canAccess('accounting_manager', 'user', '/bed-lease')).toBe(true);
    expect(canAccess('accounting_manager', 'user', '/bed-lease/payouts')).toBe(true);
  });

  it('resident_services_coordinator can reach Bed Lease Payouts', () => {
    expect(canAccess('resident_services_coordinator', 'user', '/bed-lease/payouts')).toBe(true);
  });

  it('accounting_manager payroll access is unchanged', () => {
    expect(canAccess('accounting_manager', 'user', '/payroll-dashboard')).toBe(false);
  });

  it('placement_agent still has no Bed Lease access', () => {
    expect(canAccess('placement_agent', 'user', '/bed-lease')).toBe(false);
  });
});

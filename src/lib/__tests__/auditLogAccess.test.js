import { describe, it, expect } from 'vitest';
import { canAccess, canReadAuditLog } from '@/lib/permissions';
import { buildNavGroups } from '@/lib/navConfig';

// The audit-log read tier: canAccessSecurity + compliance_manager, and NOTHING
// else — office_manager in particular has blanket access elsewhere but must be
// denied here. Mirrors the backend RLS predicate _can_read_audit_log().
const TIER = ['executive_director', 'app_manager', 'it_department', 'compliance_manager'];
const OUTSIDE = ['office_manager', 'accounting_manager', 'resident_services_coordinator',
  'caregiver', 'home_director', 'placement_agent', null];

const P = '/audit-log';
const navCount = (role) =>
  buildNavGroups(role, 'user', [], []).flatMap(g => g.items).filter(i => i.path === P).length;

describe('audit-log route gating (canAccess)', () => {
  it('allows exactly the four-role tier', () => {
    for (const r of TIER) {
      expect(canReadAuditLog(r), r).toBe(true);
      expect(canAccess(r, 'user', P, [], []), r).toBe(true);
    }
  });
  it('denies everyone else (incl. office_manager, who has blanket access)', () => {
    for (const r of OUTSIDE) {
      expect(canReadAuditLog(r), String(r)).toBe(false);
      expect(canAccess(r, 'user', P, [], []), String(r)).toBe(false);
    }
  });
});

describe('audit-log nav visibility', () => {
  // The sidebar link is shown to the seats whose nav is the whole app (blanket
  // full-nav: executive_director, app_manager) plus it_department (injected into
  // its security sidebar). compliance_manager is in the audit READ tier — and its
  // ROUTE access to /audit-log is unchanged (asserted above) — but its sidebar is
  // now tab_access-gated (default deny), so the link only appears if the /audit-log
  // grant is present in tab_access. With no such token it does NOT render, which is
  // what keeps the whole System Settings group out of a Team Lead's sidebar.
  const NAV_TIER = ['executive_director', 'app_manager', 'it_department'];
  it('shows exactly once for each blanket/injected nav tier role', () => {
    for (const r of NAV_TIER) expect(navCount(r), r).toBe(1);
  });
  it('is hidden from compliance_manager without a covering tab_access grant', () => {
    expect(navCount('compliance_manager')).toBe(0);
  });
  it('is hidden from every non-tier role', () => {
    for (const r of OUTSIDE) expect(navCount(r), String(r)).toBe(0);
  });
});

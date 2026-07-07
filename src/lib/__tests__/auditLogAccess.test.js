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
  it('shows exactly once for each tier role', () => {
    for (const r of TIER) expect(navCount(r), r).toBe(1);
  });
  it('is hidden from every non-tier role', () => {
    for (const r of OUTSIDE) expect(navCount(r), String(r)).toBe(0);
  });
});

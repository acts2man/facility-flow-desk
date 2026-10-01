import { describe, it, expect } from 'vitest';
import { canAccess } from '@/lib/permissions';
import { buildNavGroups } from '@/lib/navConfig';
import { AVAILABLE_TABS, TAB_CHILDREN, childToken } from '@/lib/tabAccessConfig';
import fs from 'node:fs';
import path from 'node:path';

// Every route the Bed Lease feature owns. /bed-lease is the home list,
// /bed-lease/payouts hosts the Ready-to-Pay and Payouts-Due panels, and
// /bed-lease-detail hosts the per-home payout history and Record Payout. All
// three must resolve identically — a grant that opens one and refuses another
// is a partial grant, which is what the Access Denied report was.
const BED_LEASE_PATHS = ['/bed-lease', '/bed-lease/payouts', '/bed-lease-detail'];

// Facilities nav group (Care Homes, Bed Lease incl. Bed Lease Payouts and the
// per-home detail, Partner Facilities) granted to accounting_manager and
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
    for (const path of BED_LEASE_PATHS) {
      expect(canAccess('placement_agent', 'user', path)).toBe(false);
    }
  });

  it('exec and app_manager keep every Bed Lease route', () => {
    for (const path of BED_LEASE_PATHS) {
      expect(canAccess('executive_director', 'user', path)).toBe(true);
      expect(canAccess('app_manager', 'admin', path)).toBe(true);
    }
  });
});

// The reported bug: the sidebar item rendered from tab_access, the page denied
// from a role allow-list. A "Facilities:bed-lease" grant is sufficient on its
// own — no role allow-list entry required.
describe('Facilities:bed-lease tab grant is sufficient on its own', () => {
  // Desiree Morales' stored grant, verbatim.
  const DESIREE_TABS = [
    'Facilities:care-homes',
    'Facilities:bed-lease',
    'Facilities:partner-facilities',
  ];

  it('opens every Bed Lease route for accounting_manager', () => {
    for (const path of BED_LEASE_PATHS) {
      expect(canAccess('accounting_manager', 'user', path, [], DESIREE_TABS)).toBe(true);
    }
  });

  it('opens every Bed Lease route for a role with no allow-list entry at all', () => {
    // caregiver's ROLE_NAV_ACCESS is ["/"] — the grant can only come from
    // tab_access, which is exactly what this test pins.
    for (const path of BED_LEASE_PATHS) {
      expect(canAccess('caregiver', 'user', path, [], DESIREE_TABS)).toBe(true);
    }
  });

  it('the bare "Facilities" group grant opens them too', () => {
    for (const path of BED_LEASE_PATHS) {
      expect(canAccess('caregiver', 'user', path, [], ['Facilities'])).toBe(true);
    }
  });

  it('a sibling Facilities child grant does NOT open them', () => {
    for (const path of BED_LEASE_PATHS) {
      expect(canAccess('caregiver', 'user', path, [], ['Facilities:care-homes'])).toBe(false);
    }
  });

  it('grants nothing outside Facilities', () => {
    expect(canAccess('caregiver', 'user', '/payroll-dashboard', [], DESIREE_TABS)).toBe(false);
    expect(canAccess('caregiver', 'user', '/communications', [], DESIREE_TABS)).toBe(false);
  });
});

// THE INVARIANT: the sidebar must never render an item the route guard refuses.
// buildNavGroups decides visibility; Layout decides access with canAccess. Any
// path where the two disagree is an Access Denied the user was invited to click.
describe('no nav item renders that the route guard refuses', () => {
  const GRANTS = [
    [],
    ...AVAILABLE_TABS.flatMap(group => [
      [group],
      ...(TAB_CHILDREN[group] || []).map(child => [childToken(group, child.key)]),
    ]),
  ];
  const SEATS = [
    ['app_manager', 'admin'],
    ['executive_director', 'user'],
    ['office_manager', 'user'],
    ['compliance_manager', 'user'],
    ['accounting_manager', 'user'],
    ['resident_services_coordinator', 'user'],
    ['placement_agent', 'user'],
    ['home_director', 'user'],
    ['home_admin', 'user'],
    ['caregiver', 'user'],
    ['it_department', 'user'],
    [null, 'admin'],
    [null, 'user'],
  ];

  for (const [functionalRole, platformRole] of SEATS) {
    it(`${functionalRole || 'no role'} / ${platformRole}`, () => {
      const offenders = [];
      for (const tabAccess of GRANTS) {
        for (const group of buildNavGroups(functionalRole, platformRole, [], tabAccess)) {
          for (const item of group.items) {
            const path = item.path.split('?')[0];
            if (!canAccess(functionalRole, platformRole, path, [], tabAccess)) {
              offenders.push(`[${tabAccess.join(',') || 'no grant'}] ${group.label} › ${item.label} (${path})`);
            }
          }
        }
      }
      expect(offenders).toEqual([]);
    });
  }
});

// The four payout panels are plain children of these two routes — they carry no
// guard of their own, which is what makes access all-or-nothing rather than
// partial. Ready to Pay + Payouts Due render inside /bed-lease/payouts; the
// per-home payout history + Record Payout render inside /bed-lease-detail.
// If a panel ever moves to its own route, add it to BED_LEASE_PATHS.
describe('bed lease payout panels are governed by their host route', () => {
  const PANEL_HOSTS = {
    'Ready to Pay': '/bed-lease/payouts',
    'Payouts Due': '/bed-lease/payouts',
    'Payouts to this home (payment history)': '/bed-lease-detail',
    'Record Payout': '/bed-lease-detail',
  };

  it('every panel host resolves the same way as the Bed Lease list', () => {
    for (const tabs of [['Facilities'], ['Facilities:bed-lease'], ['Facilities:care-homes'], []]) {
      const listAccess = canAccess('caregiver', 'user', '/bed-lease', [], tabs);
      for (const host of Object.values(PANEL_HOSTS)) {
        expect(canAccess('caregiver', 'user', host, [], tabs)).toBe(listAccess);
      }
    }
  });
});

// ── FULL ACCESS, NOT READ-ONLY (owner-confirmed 2026-09-16) ─────────────────
// accounting_manager and resident_services_coordinator get the WHOLE Bed Lease
// feature — every write action, not a view-only cut. Confirmed for Esther
// Waqalala and Desiree Morales (accounting_manager) and Alyssa Kerswell
// (resident_services_coordinator), all three of whom hold
// "Facilities:bed-lease" in user_profile.tab_access.
//
// There is deliberately NO write predicate to assert here, because the feature
// has no write gate at any layer: the action buttons carry no role check, and
// every RPC behind them (record_bed_lease_payout, wrap_bed_lease_resident,
// create_bed_lease_placement, stop_bed_lease_payouts) is SECURITY DEFINER,
// granted to `authenticated`, with no role test in its body; bed_lease_facility
// carries a blanket authenticated ALL policy and the other bed_lease_* tables
// have RLS disabled. Reaching the route IS the access.
//
// That is what these tests pin. If a read-only tier is ever wanted, this block
// is the decision it has to overturn — do not add a canWriteBedLease gate
// without changing it.
describe('bed lease write actions are reachable, not read-only', () => {
  // Every write action in the feature, and the route that has to open for it.
  const WRITE_ACTIONS = [
    ['Record Payout (Ready to Pay)', '/bed-lease/payouts'],
    ['Record Payout (Payouts Due)', '/bed-lease/payouts'],
    ['Record Payout (home detail)', '/bed-lease-detail'],
    ['Mark as Wrapped', '/bed-lease-detail'],
    ['Add Placement', '/bed-lease-detail'],
    ['Stop Payouts', '/bed-lease-detail'],
    ['SBA Cover Sheet', '/bed-lease-detail'],
    ['Edit Home', '/bed-lease-detail'],
    ['Add / Delete Bed Lease Home', '/bed-lease'],
  ];
  const FULL_ACCESS_ROLES = ['accounting_manager', 'resident_services_coordinator'];

  it('both roles reach every write action on their role alone', () => {
    for (const role of FULL_ACCESS_ROLES) {
      for (const [action, route] of WRITE_ACTIONS) {
        expect(canAccess(role, 'user', route), `${role} → ${action}`).toBe(true);
      }
    }
  });

  it('both roles reach every write action on the tab grant alone', () => {
    for (const role of FULL_ACCESS_ROLES) {
      for (const [action, route] of WRITE_ACTIONS) {
        expect(
          canAccess(role, 'user', route, [], ['Facilities:bed-lease']),
          `${role} (tab grant) → ${action}`,
        ).toBe(true);
      }
    }
  });

  it('no bed lease component has grown a role gate', () => {
    // A permissions/useAuth import in the feature would mean someone added a
    // client-side write gate. If that is intended, update the block comment
    // above first — it records an owner decision, not an accident.
    const dir = path.join(process.cwd(), 'src/components/bedlease');
    const gated = fs.readdirSync(dir).filter(f => {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      return /from\s+["']@\/lib\/permissions["']|useAuth\s*\(/.test(src);
    });
    expect(gated).toEqual([]);
  });
});

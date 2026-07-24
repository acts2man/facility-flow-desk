import { describe, it, expect } from 'vitest';
import { canApproveDoubleShift } from '@/lib/permissions';

// Approving a double shift (2× daily rate for one work_date) is a MANAGEMENT
// action, distinct from pay-rate visibility. Exactly these roles may set it;
// everyone else — most importantly caregiver and compliance_manager (the
// "Team Lead" relabel) — must not, and must not even see the checkbox.
const ALLOWED = ['executive_director', 'home_director', 'office_manager', 'app_manager'];
const DENIED = [
  'caregiver',
  'compliance_manager', // relabeled "Team Lead"
  'home_admin',
  'accounting_manager',
  'resident_services_coordinator',
  'placement_agent',
  'it_department',
  null,
  undefined,
];

describe('canApproveDoubleShift authority', () => {
  it('allows exactly Executive Director, Home Director, Office Manager, and the Owner', () => {
    for (const r of ALLOWED) expect(canApproveDoubleShift(r), r).toBe(true);
  });
  it('denies caregivers, Team Leads, and every other role', () => {
    for (const r of DENIED) expect(canApproveDoubleShift(r), String(r)).toBe(false);
  });
});

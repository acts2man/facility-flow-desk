import { describe, it, expect } from 'vitest';
import { linkIdentityMismatch } from '../../../supabase/functions/_shared/timesheetLinkGuards.ts';

// The production shape this guard exists for (measured 2026-09-19): a
// timesheet_link snapshots staff_id/facility_id/llc_id when it is minted, the
// scheduling board is edited afterwards, and nothing ever re-asked. 65 links
// disagreed with the schedule_assignment they point at; 19 had been used.
//
// The worked case, from audit_log: assignments 800e5144 (Abounding Peace) and
// c4aed31c (Legacy Lane II), both 2026-08-31. Links minted 08/30 16:00 — Deaja on
// one, Shanice on the other, BOTH CORRECT. On 08/31 at 10:58:45 and 10:58:56 a
// scheduler swapped the two people between the two homes and both links went bad.
const DEAJA = '59db01af-71d6-4970-b565-02a9933eee16';
const SHANICE = 'dbd6f694-61c1-4e96-a8f7-77ead3e1da0e';
const ABOUNDING_PEACE = 'edb9aad7-684d-4a6a-bbda-0fe854d9a463';
const LEGACY_LANE_II = '33adb4fb-e4ef-465a-8483-41d81a08410a';

describe('linkIdentityMismatch', () => {
  it('passes a link that still names the caregiver on the board', () => {
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE, llc_id: 'LLC-0001' },
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE, llc_id: 'LLC-0001' },
    )).toBeNull();
  });

  it('catches the 08/31 Deaja/Shanice swap from both sides', () => {
    // Deaja's link, now pointing at a shift the board gives to Shanice.
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE },
      { staff_id: SHANICE, facility_id: ABOUNDING_PEACE },
    )).toBe('staff');
    // And the mirror image.
    expect(linkIdentityMismatch(
      { staff_id: SHANICE, facility_id: LEGACY_LANE_II },
      { staff_id: DEAJA, facility_id: LEGACY_LANE_II },
    )).toBe('staff');
  });

  it('catches a facility-only drift (the John Conteh rows)', () => {
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE },
      { staff_id: DEAJA, facility_id: LEGACY_LANE_II },
    )).toBe('facility');
  });

  it('reports staff before facility when both drifted', () => {
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE },
      { staff_id: SHANICE, facility_id: LEGACY_LANE_II },
    )).toBe('staff');
  });

  it('catches an llc drift when both sides carry one', () => {
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE, llc_id: 'LLC-0001' },
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE, llc_id: 'LLC-0012' },
    )).toBe('llc');
  });

  // The issuer and the portal both compare staff+facility only; neither has the
  // facility's llc_id to hand at that point, and the facility check has already
  // proved the two rows name the same home.
  it('ignores llc when either side does not carry one', () => {
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE, llc_id: 'LLC-0001' },
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE },
    )).toBeNull();
  });

  // A missing row is never a pass. The guard only ever refuses a write, so the
  // cost of being wrong here is one link not sent, not one link sent wrongly.
  it('refuses when either side is missing', () => {
    expect(linkIdentityMismatch(null, { staff_id: DEAJA })).toBe('staff');
    expect(linkIdentityMismatch({ staff_id: DEAJA }, null)).toBe('staff');
  });

  it('treats an unassigned shift as a mismatch for an assigned link', () => {
    expect(linkIdentityMismatch(
      { staff_id: DEAJA, facility_id: ABOUNDING_PEACE },
      { staff_id: null, facility_id: ABOUNDING_PEACE },
    )).toBe('staff');
  });
});

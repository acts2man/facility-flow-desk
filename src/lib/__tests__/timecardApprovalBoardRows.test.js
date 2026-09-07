// ============================================================================
// The timesheets row itself has to carry the block — the reviewer must read it
// BEFORE pressing Approve, not after.
// ============================================================================
// The fixture is 2026-08-31 as production held it: the board has Deaja Colline
// Malcolm at #29 Legacy Lane Senior Living II (the 10:58 swap-back) and Shanice
// Downer at #15 Abounding Peace Elderly Care. Shanice submitted against the #29
// shift with the stale link she had been emailed the day before, and her card
// even NAMES that assignment — which is exactly why the screen showed nothing
// unusual: it resolved a shift, so it looked scheduled.
//
// These tests are over loadPeriod's real output, so they prove the wiring (a
// row carries boardCheck, and the attention flag the Needs-attention tab and
// the bulk-selection filter read), not just the classifier.
// ============================================================================
import { describe, it, expect, vi } from 'vitest';

const H29 = 'fac-29';
const H15 = 'fac-15';
const SHANICE = 'staff-shanice';
const DEAJA = 'staff-deaja';
const PERIOD = ['2026-08-31', '2026-08-31'];

const SHIFTS = [
  { id: 'sa-29', facility_id: H29, service_date: '2026-08-31', staff_id: DEAJA, status: 'scheduled', shift_start: '2026-08-31T14:00:00Z', shift_end: '2026-09-01T13:59:00Z' },
  { id: 'sa-15', facility_id: H15, service_date: '2026-08-31', staff_id: SHANICE, status: 'scheduled', shift_start: '2026-08-31T14:00:00Z', shift_end: '2026-09-01T13:59:00Z' },
];

const CARDS = [
  // The card a lead approved. Filed at #29, against DEAJA's assignment.
  { id: 'tc-shanice', staff_id: SHANICE, facility_id: H29, work_date: '2026-08-31', status: 'pending', entry_source: 'caregiver_self', signature_name: 'Shanice Downer', signed_at: '2026-09-01T15:01:00Z', schedule_assignment_id: 'sa-29' },
  // Deaja's own card for the shift the board actually gives her.
  { id: 'tc-deaja', staff_id: DEAJA, facility_id: H29, work_date: '2026-08-31', status: 'pending', entry_source: 'caregiver_self', signature_name: 'Deaja Colline Malcolm', signed_at: '2026-09-02T15:01:00Z', schedule_assignment_id: 'sa-29' },
];

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      ScheduleAssignment: { filter: async () => SHIFTS },
      Timecard: { filter: async () => CARDS },
      Facility: {
        list: async () => [
          { id: H29, name: '#29 Legacy Lane Senior Living II', display_name: 'Legacy Lane Senior Living II', home_number: '29', llc_id: 'LLC-0029', break_count: 3 },
          { id: H15, name: '#15 Abounding Peace Elderly Care', display_name: 'Abounding Peace Elderly Care', home_number: '15', llc_id: 'LLC-0015', break_count: 3 },
        ],
      },
      Staff: {
        list: async () => [
          { id: SHANICE, first_name: 'Shanice', last_name: 'Downer', contact_email: 'shanice@example.com' },
          { id: DEAJA, first_name: 'Deaja', last_name: 'Colline Malcolm', contact_email: 'deaja@example.com' },
        ],
      },
      LlcSender: {
        list: async () => [
          { llc_id: 'LLC-0029', display_name: 'Legacy Senior Living LLC' },
          { llc_id: 'LLC-0015', display_name: 'Abounding Peace LLC' },
        ],
      },
      TimesheetLink: { filter: async () => [] },
    },
  },
}));

import { loadPeriod } from '@/lib/timesheetsData';

const load = async () => (await loadPeriod(...PERIOD)).rows;
const byCard = (rows, id) => rows.find((r) => r.tc?.id === id);

describe('the 08/31 approval screen, rebuilt', () => {
  it('blocks Shanice’s card and says the whole thing on the row', async () => {
    const r = byCard(await load(), 'tc-shanice');
    expect(r.boardCheck.blocked).toBe(true);
    expect(r.boardCheck.kind).toBe('other_home');
    expect(r.boardCheck.message).toContain('Shanice Downer is not on the schedule board for #29 Legacy Lane Senior Living II on Aug 31, 2026.');
    expect(r.boardCheck.message).toContain('The board has Deaja Colline Malcolm at that home that day.');
    expect(r.boardCheck.message).toContain('#15 Abounding Peace Elderly Care');
  });

  it('does NOT follow schedule_assignment_id — pointing at Deaja’s shift proves nothing', async () => {
    // This is the whole reason the screen looked fine: the card resolved a
    // shift, so every existing "no scheduled shift" signal stayed quiet.
    const r = byCard(await load(), 'tc-shanice');
    expect(r.tc.schedule_assignment_id).toBe('sa-29');
    expect(r.attention.noShift).toBeFalsy();
    expect(r.boardCheck.blocked).toBe(true);
  });

  it('leaves Deaja’s card completely alone — she is on the board for it', async () => {
    const r = byCard(await load(), 'tc-deaja');
    expect(r.boardCheck.blocked).toBe(false);
    expect(r.boardCheck.kind).toBe('match');
    expect(r.boardCheck.message).toBeNull();
    expect(r.attention?.boardMismatch).toBeFalsy();
  });

  it('raises the flag the Needs-attention tab and its filter read', async () => {
    // The suite runs in a node environment, so the chip component itself cannot
    // be imported here; the ATTENTION_FLAGS entry that reads this boolean is
    // asserted in timecardBoardGuard.test.js. What matters on the row is that
    // the boolean is set at all — without it the one card a reviewer must not
    // approve is the one card that never reaches the Needs-attention tab.
    const r = byCard(await load(), 'tc-shanice');
    expect(r.attention.boardMismatch).toBe(true);
    expect(r.attention.boardKind).toBe('other_home');
  });

  it('the blocked card is excluded from "Approve selected" the way the page decides it', async () => {
    // Mirrors approvableId in pages/Timesheets.jsx — a bulk approve is exactly
    // where a wrong-home card gets waved through.
    const rows = await load();
    const approvableId = (r) => (
      r.tc && !r.boardCheck?.blocked && (r.statusKey === 'submitted' || r.statusKey === 'admin_manual')
        ? r.tc.id : null
    );
    expect(rows.filter(approvableId).map((r) => r.tc.id)).toEqual(['tc-deaja']);
  });

  it('the shift row at #15 that nobody submitted against is untouched by any of this', async () => {
    const rows = await load();
    const chase = rows.find((r) => !r.tc && r.assignmentId === 'sa-15');
    expect(chase).toBeTruthy();
    expect(chase.boardCheck.blocked).toBe(false);
  });
});

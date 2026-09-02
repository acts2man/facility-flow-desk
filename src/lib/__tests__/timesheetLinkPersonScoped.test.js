import { describe, it, expect, vi } from 'vitest';

// These helpers only derive — they never touch the client — but timesheetsData
// imports the Supabase-backed client at load time, so stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import {
  detectIssues, timesheetLinkKey, staffHasLiveLink, linkIsLive,
} from '@/lib/schedulingIssues';
import { linksForStaff, pickLink, linkState } from '@/lib/timesheetsData';

// ============================================================================
// A TIMESHEET LINK BELONGS TO A PERSON, NOT TO A SHIFT.
//
// timesheet_link carries its own staff_id, snapshotted when the link was minted,
// and nothing ever retired those rows when a shift later changed hands. Every
// "does this shift have a link?" test in the app therefore answered yes on
// somebody else's link, and the caregiver actually on the board disappeared from
// the No-link badge, the missing list and the past-due list.
//
// THE CASE THESE TESTS ARE BUILT FROM (production, verified 2026-09-01):
// schedule_assignment c4aed31c-0b2f-4856-85a1-707eae7c4a73, 2026-08-31, Legacy
// Lane Senior Living II. Created for Deaja Colline Malcolm, swapped to Shanice
// Downer, link emailed to Shanice 08/30, swapped back to Deaja 08/31 10:58.
// Deaja got nothing — and nothing said so, because Shanice's link sat on her
// shift. Shanice submitted on 09/01 with the stale link and a lead approved it.
//
// Across the whole board on that date: 28 shifts since 2026-07-01 carried a live
// link belonging to somebody other than the person on the board; in 24 of them
// the person on the board never got one at all.
// ============================================================================

const DEAJA = 's-deaja';
const SHANICE = 's-shanice';
const SHIFT = 'a-0831';

describe('timesheetLinkKey — the map is keyed by shift AND person', () => {
  it('two caregivers on one shift are two distinct keys', () => {
    expect(timesheetLinkKey(SHIFT, DEAJA)).not.toBe(timesheetLinkKey(SHIFT, SHANICE));
  });

  it('a missing staff_id never collides with a real one', () => {
    expect(timesheetLinkKey(SHIFT, null)).toBe(`${SHIFT}|`);
    expect(timesheetLinkKey(SHIFT, null)).not.toBe(timesheetLinkKey(SHIFT, DEAJA));
  });
});

describe('staffHasLiveLink — someone else’s link is not yours', () => {
  const links = {
    // Shanice's link, still live, still sitting on the shift Deaja now holds.
    [timesheetLinkKey(SHIFT, SHANICE)]: { status: 'issued', sent_at: '2026-08-30T23:00:00Z' },
  };

  it('the caregiver on the board has no link of her own', () => {
    expect(staffHasLiveLink(links, { id: SHIFT, staff_id: DEAJA })).toBe(false);
  });

  it('the caregiver whose link it is still reads as covered', () => {
    expect(staffHasLiveLink(links, { id: SHIFT, staff_id: SHANICE })).toBe(true);
  });

  it('a revoked link for the right person is still not a live link', () => {
    const revoked = { [timesheetLinkKey(SHIFT, DEAJA)]: { status: 'revoked', sent_at: null } };
    expect(linkIsLive(revoked[timesheetLinkKey(SHIFT, DEAJA)])).toBe(false);
    expect(staffHasLiveLink(revoked, { id: SHIFT, staff_id: DEAJA })).toBe(false);
  });

  it('no map loaded is never asserted as "has a link"', () => {
    expect(staffHasLiveLink(null, { id: SHIFT, staff_id: DEAJA })).toBe(false);
  });
});

// ── the board badge ─────────────────────────────────────────────────────────
describe('NO LINK ISSUED surfaces the caregiver on the board', () => {
  const DAYS = [{ iso: '2026-08-31' }];
  const HOMES = [{ id: 'f1', home_number: '31', name: 'Legacy Lane II' }];
  const FAC = { f1: { name: 'Legacy Lane II', home_number: '31' } };
  const STAFF = {
    [DEAJA]: { id: DEAJA, name: 'Deaja Colline Malcolm', status: 'active', email: 'd@x.com' },
    [SHANICE]: { id: SHANICE, name: 'Shanice Downer', status: 'active', email: 's@x.com' },
  };
  // The shift has already started, so a link is genuinely overdue.
  const NOW = Date.parse('2026-09-01T12:00:00Z');
  const assignment = {
    id: SHIFT, facility_id: 'f1', service_date: '2026-08-31', staff_id: DEAJA,
    status: 'scheduled', shift_start: '2026-08-31T14:00:00Z', shift_end: '2026-09-01T13:59:00Z',
  };

  const run = (timesheetLinks) => detectIssues({
    assignments: [assignment], staffById: STAFF, facById: FAC, homes: HOMES, days: DAYS,
    staffWithPayRate: new Set([DEAJA, SHANICE]), timesheetLinks, nowMs: NOW,
  });

  it('flags the shift when the only live link belongs to the caregiver swapped off it', () => {
    const { issues } = run({
      [timesheetLinkKey(SHIFT, SHANICE)]: { status: 'used', sent_at: '2026-08-30T23:00:00Z' },
    });
    const flagged = issues.filter(i => i.type === 'no_link_issued');
    expect(flagged).toHaveLength(1);
    expect(flagged[0].staffId).toBe(DEAJA);
    expect(flagged[0].assignmentId).toBe(SHIFT);
  });

  it('stays silent once the caregiver on the board holds her own link', () => {
    const { issues } = run({
      [timesheetLinkKey(SHIFT, SHANICE)]: { status: 'used', sent_at: '2026-08-30T23:00:00Z' },
      [timesheetLinkKey(SHIFT, DEAJA)]: { status: 'issued', sent_at: '2026-09-01T06:00:00Z' },
    });
    expect(issues.filter(i => i.type === 'no_link_issued')).toHaveLength(0);
  });

  it('a shift with no link rows at all is still flagged (the original behaviour)', () => {
    const { issues } = run({});
    expect(issues.filter(i => i.type === 'no_link_issued')).toHaveLength(1);
  });
});

// ── the Time Reports screen ─────────────────────────────────────────────────
describe('linksForStaff — the Link column answers "did SHE get it?"', () => {
  const shanicesLink = {
    id: 'l-shanice', schedule_assignment_id: SHIFT, staff_id: SHANICE,
    status: 'used', sent_at: '2026-08-30T23:00:00Z', used_at: '2026-09-01T17:20:00Z',
  };
  const deajasLink = {
    id: 'l-deaja', schedule_assignment_id: SHIFT, staff_id: DEAJA,
    status: 'issued', sent_at: '2026-09-01T06:00:00Z',
  };

  it('keeps only the rows belonging to that caregiver', () => {
    expect(linksForStaff([shanicesLink, deajasLink], DEAJA)).toEqual([deajasLink]);
    expect(linksForStaff([shanicesLink, deajasLink], SHANICE)).toEqual([shanicesLink]);
  });

  it('a row with no caregiver resolved claims no links at all', () => {
    expect(linksForStaff([shanicesLink, deajasLink], null)).toEqual([]);
    expect(linksForStaff(null, DEAJA)).toEqual([]);
  });

  // THE REGRESSION ITSELF. pickLink ranks opened > sent > never-sent, so on the
  // unfiltered list Shanice's `used` row wins and the screen reports "Opened" for
  // a caregiver who received nothing — and the shift never lands on a missing or
  // past-due list, because nothing looks wrong.
  it('unfiltered, the wrong caregiver’s opened link wins the row', () => {
    expect(pickLink([shanicesLink]).staff_id).toBe(SHANICE);
    expect(linkState(pickLink([shanicesLink])).key).toBe('opened');
  });

  it('scoped to the caregiver on the board, the row reads Not sent', () => {
    const link = pickLink(linksForStaff([shanicesLink], DEAJA));
    expect(link).toBeNull();
    const state = linkState(link);
    expect(state.key).toBe('not_sent');
    expect(state.tone).toBe('danger');
  });

  it('scoped, a caregiver who DID get her own link still reads as sent', () => {
    const link = pickLink(linksForStaff([shanicesLink, deajasLink], DEAJA));
    expect(link.id).toBe('l-deaja');
    expect(linkState(link).key).toBe('sent');
  });
});

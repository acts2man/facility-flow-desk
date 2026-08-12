// ============================================================================
// /timecard-approval — loading and identifying REJECTED cards.
//
// A card the office sent back could not be reached from the approval page at
// all: loadPendingApprovals only ever asked for status IN ('pending',
// 'submitted'), so a reviewer had no way to re-reject one and re-issue the
// caregiver a fresh correction link (the original links expire), and had to
// leave for /timesheets.
//
// The subtlety these tests pin down is that STATUS IS NOT THE WHOLE STORY.
// supabase/functions/timesheet-portal deliberately leaves rejection_note /
// rejected_by / rejected_at on the row when a caregiver resubmits, and a card
// can be put back to 'pending' by the office without the caregiver having acted
// on it. Production today holds ZERO rows at status='rejected' while four cards
// sit at 'pending' carrying a rejection nobody answered — reading status alone
// hides exactly the cards a reviewer is hunting for. rejectionInfo() therefore
// decides "still outstanding?" by comparing signed_at to rejected_at.
// ============================================================================
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mock = {
  timecardFilter: vi.fn(),
  facilityList: vi.fn(),
  staffList: vi.fn(),
  llcSenderList: vi.fn(),
  payPeriodList: vi.fn(),
  assignmentFilter: vi.fn(),
  userFilter: vi.fn(),
};

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      Timecard: { filter: (...a) => mock.timecardFilter(...a) },
      Facility: { list: (...a) => mock.facilityList(...a) },
      Staff: { list: (...a) => mock.staffList(...a) },
      LlcSender: { list: (...a) => mock.llcSenderList(...a) },
      PayPeriod: { list: (...a) => mock.payPeriodList(...a) },
      ScheduleAssignment: { filter: (...a) => mock.assignmentFilter(...a) },
      User: { filter: (...a) => mock.userFilter(...a) },
    },
  },
}));

import {
  loadPendingApprovals,
  rejectionInfo,
  PENDING_APPROVAL_STATUSES,
  ALL_APPROVAL_STATUSES,
} from '@/lib/timesheetsData';

// Shapes taken from the four production cards this change exists for: Postgres
// text timestamps with a bare-hour offset, status back at 'pending', and a
// signature that PREDATES the rejection (i.e. never corrected).
const PENDING_CLEAN = {
  id: 'tc-clean', staff_id: 's1', facility_id: 'H1', work_date: '2026-07-30', status: 'pending',
  signed_at: '2026-07-31 08:00:00.000-07',
};
const PENDING_REJECTED = {
  id: 'tc-sentback', staff_id: 's1', facility_id: 'H1', work_date: '2026-07-26', status: 'pending',
  signed_at: '2026-07-27 16:03:22.181-07',
  rejected_at: '2026-07-28 12:25:47.199-07',
  rejection_note: 'Hi Timoci please can you redo your break time',
  rejected_by: 'u-reviewer',
};
const STATUS_REJECTED = {
  id: 'tc-rejected', staff_id: 's2', facility_id: 'H1', work_date: '2026-07-27', status: 'rejected',
  signed_at: '2026-07-28 08:14:22.365-07',
  rejected_at: '2026-07-29 08:38:03.320-07',
  rejection_note: 'Please follow the break sample',
  rejected_by: 'u-reviewer',
};

beforeEach(() => {
  Object.values(mock).forEach((m) => m.mockReset());
  mock.timecardFilter.mockResolvedValue([PENDING_CLEAN, PENDING_REJECTED, STATUS_REJECTED]);
  mock.facilityList.mockResolvedValue([{ id: 'H1', display_name: 'Home One', llc_id: 'LLC-0001', break_count: 3 }]);
  mock.staffList.mockResolvedValue([
    { id: 's1', first_name: 'Timoci', last_name: 'Nakalevu' },
    { id: 's2', first_name: 'Manoa', last_name: 'Namusudroko' },
  ]);
  mock.llcSenderList.mockResolvedValue([]);
  mock.payPeriodList.mockResolvedValue([]);
  mock.assignmentFilter.mockResolvedValue([]);
  mock.userFilter.mockResolvedValue([{ id: 'u-reviewer', first_name: 'Dee', last_name: 'Johnson' }]);
});

describe('rejectionInfo — outstanding is decided by signature vs rejection, not status', () => {
  it('a card that was never rejected carries nothing', () => {
    expect(rejectionInfo(PENDING_CLEAN)).toEqual({
      wasRejected: false, outstanding: false, at: null, note: null, by: null,
    });
  });

  it("status='rejected' is outstanding", () => {
    const r = rejectionInfo(STATUS_REJECTED);
    expect(r.wasRejected).toBe(true);
    expect(r.outstanding).toBe(true);
    expect(r.note).toBe('Please follow the break sample');
    expect(r.by).toBe('u-reviewer');
  });

  it("a 'pending' row whose signature PREDATES the rejection is still outstanding", () => {
    // The production case: put back to 'pending' with the rejection intact and
    // no correction from the caregiver. Reading status alone would call this
    // an ordinary pending card and hide the rejection entirely.
    const r = rejectionInfo(PENDING_REJECTED);
    expect(r.outstanding).toBe(true);
    expect(r.at).toBe('2026-07-28 12:25:47.199-07');
  });

  it('a signature AFTER the rejection means it was corrected — history, not outstanding', () => {
    const corrected = { ...PENDING_REJECTED, signed_at: '2026-07-29 09:00:00.000-07' };
    const r = rejectionInfo(corrected);
    expect(r.wasRejected).toBe(true);
    expect(r.outstanding).toBe(false);
  });

  it('a rejection on an unsigned card is outstanding (nothing to compare against)', () => {
    const r = rejectionInfo({ ...PENDING_REJECTED, signed_at: null });
    expect(r.outstanding).toBe(true);
  });

  it('handles a null/absent timecard', () => {
    expect(rejectionInfo(null).wasRejected).toBe(false);
  });
});

describe('loadPendingApprovals — the statuses option', () => {
  it('defaults to the pending set, so every existing caller is unchanged', async () => {
    await loadPendingApprovals();
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query).toEqual({ status: { $in: PENDING_APPROVAL_STATUSES } });
  });

  it('the Rejected / All views ask for rejected rows too', async () => {
    await loadPendingApprovals({ statuses: ALL_APPROVAL_STATUSES });
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query.status.$in).toEqual(['pending', 'submitted', 'rejected']);
  });

  it('an empty statuses list falls back to pending rather than querying everything', async () => {
    await loadPendingApprovals({ statuses: [] });
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query.status).toEqual({ $in: PENDING_APPROVAL_STATUSES });
  });

  it('home scoping still reaches the query when statuses are widened', async () => {
    await loadPendingApprovals({ facilityIds: ['H1'], statuses: ALL_APPROVAL_STATUSES });
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query.facility_id).toEqual({ $in: ['H1'] });
  });
});

describe('loadPendingApprovals — rejection carried onto the row', () => {
  it('exposes the note, the timestamp and the resolved reviewer name', async () => {
    const rows = await loadPendingApprovals({ statuses: ALL_APPROVAL_STATUSES });
    const sentBack = rows.find((r) => r.id === 'tc-sentback');
    expect(sentBack.wasRejected).toBe(true);
    expect(sentBack.rejectionOutstanding).toBe(true);
    expect(sentBack.rejectionNote).toBe('Hi Timoci please can you redo your break time');
    expect(sentBack.rejectedAt).toBe('2026-07-28 12:25:47.199-07');
    expect(sentBack.rejectedByName).toBe('Dee Johnson');
  });

  it('a clean pending card carries no rejection and is not in the Rejected view', async () => {
    const rows = await loadPendingApprovals({ statuses: ALL_APPROVAL_STATUSES });
    const clean = rows.find((r) => r.id === 'tc-clean');
    expect(clean.wasRejected).toBe(false);
    expect(clean.rejectionOutstanding).toBe(false);
    expect(clean.rejectionNote).toBeNull();
  });

  it('the reviewer lookup is skipped entirely when no card was rejected', async () => {
    mock.timecardFilter.mockResolvedValue([PENDING_CLEAN]);
    await loadPendingApprovals();
    expect(mock.userFilter).not.toHaveBeenCalled();
  });

  it('a failed reviewer lookup degrades to no name — it never fails the load', async () => {
    mock.userFilter.mockRejectedValue(new Error('profiles unavailable'));
    const rows = await loadPendingApprovals({ statuses: ALL_APPROVAL_STATUSES });
    const sentBack = rows.find((r) => r.id === 'tc-sentback');
    expect(sentBack.rejectedByName).toBeNull();
    expect(sentBack.rejectionNote).toBe('Hi Timoci please can you redo your break time');
  });

  it('the Rejected view (rejectionOutstanding) picks up BOTH shapes of rejection', async () => {
    const rows = await loadPendingApprovals({ statuses: ALL_APPROVAL_STATUSES });
    const outstanding = rows.filter((r) => r.rejectionOutstanding).map((r) => r.id).sort();
    expect(outstanding).toEqual(['tc-rejected', 'tc-sentback']);
  });
});

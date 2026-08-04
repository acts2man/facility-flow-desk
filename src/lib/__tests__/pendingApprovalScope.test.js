import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the Supabase-backed client. Each entity method is a spy so a test can
// assert the exact QUERY that was issued — the point of this suite is that a
// home-scoped reviewer's scope reaches the query, not just the render.
const mock = {
  timecardFilter: vi.fn(),
  facilityList: vi.fn(),
  staffList: vi.fn(),
  llcSenderList: vi.fn(),
  payPeriodList: vi.fn(),
  assignmentFilter: vi.fn(),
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
    },
  },
}));

import { loadPendingApprovals } from '@/lib/timesheetsData';

const CARDS = [
  { id: 'tc1', staff_id: 's1', facility_id: 'H1', work_date: '2026-07-20', status: 'pending' },
  { id: 'tc2', staff_id: 's2', facility_id: 'H2', work_date: '2026-07-21', status: 'pending' },
];

beforeEach(() => {
  Object.values(mock).forEach((m) => m.mockReset());
  mock.timecardFilter.mockResolvedValue(CARDS);
  mock.facilityList.mockResolvedValue([
    { id: 'H1', display_name: 'Home One', llc_id: 'LLC-0001', break_count: 3 },
    { id: 'H2', display_name: 'Home Two', llc_id: 'LLC-0002', break_count: 3 },
  ]);
  mock.staffList.mockResolvedValue([
    { id: 's1', first_name: 'Ada', last_name: 'L' },
    { id: 's2', first_name: 'Bo', last_name: 'M' },
  ]);
  mock.llcSenderList.mockResolvedValue([]);
  mock.payPeriodList.mockResolvedValue([]);
  mock.assignmentFilter.mockResolvedValue([]);
});

describe('loadPendingApprovals — home scoping is applied to the QUERY', () => {
  it('no facilityIds (all-homes tier) issues the unscoped query, unchanged', async () => {
    const rows = await loadPendingApprovals();
    expect(mock.timecardFilter).toHaveBeenCalledTimes(1);
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query).toEqual({ status: { $in: ['pending', 'submitted'] } });
    expect(query.facility_id).toBeUndefined();
    expect(rows.map((r) => r.id)).toEqual(['tc2', 'tc1']); // newest work_date first
  });

  it('facilityIds: null behaves the same as omitting it', async () => {
    await loadPendingApprovals({ facilityIds: null });
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query.facility_id).toBeUndefined();
  });

  it('a scoped reviewer\'s homes are pushed into the timecard query', async () => {
    mock.timecardFilter.mockResolvedValue([CARDS[0]]);
    await loadPendingApprovals({ facilityIds: ['H1'] });
    const [query] = mock.timecardFilter.mock.calls[0];
    expect(query.facility_id).toEqual({ $in: ['H1'] });
  });

  it('the schedule_assignment join is scoped to the same homes', async () => {
    mock.timecardFilter.mockResolvedValue([CARDS[0]]);
    await loadPendingApprovals({ facilityIds: ['H1'] });
    const [asgQuery] = mock.assignmentFilter.mock.calls[0];
    expect(asgQuery.facility_id).toEqual({ $in: ['H1'] });
  });

  it('NO homes assigned returns nothing and fetches nothing — never everything', async () => {
    const rows = await loadPendingApprovals({ facilityIds: [] });
    expect(rows).toEqual([]);
    expect(mock.timecardFilter).not.toHaveBeenCalled();
    expect(mock.staffList).not.toHaveBeenCalled();
  });
});

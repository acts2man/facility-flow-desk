import { describe, it, expect } from 'vitest';
import {
  isCoverageActive,
  isCoverageUpcoming,
  isCoverageEnded,
  activeCoverageFor,
  coveredUserIds,
  currentAndUpcoming,
  coveringDetail,
  coveringFromDetail,
  detailWithoutCovering,
  formatCoverageDate,
  mergeDetail,
} from '@/lib/coverage';
import { canManageCoverage } from '@/lib/permissions';

const TODAY = '2026-08-26';
const row = (over) => ({
  id: 'c1', covered_user_id: 'u_out', covering_user_id: 'u_backup',
  starts_on: TODAY, ends_on: null, note: null, ...over,
});

describe('coverage window', () => {
  it('is active on the first and last day (both ends inclusive)', () => {
    expect(isCoverageActive(row({ starts_on: TODAY, ends_on: TODAY }), TODAY)).toBe(true);
    expect(isCoverageActive(row({ starts_on: '2026-08-20', ends_on: TODAY }), TODAY)).toBe(true);
    expect(isCoverageActive(row({ starts_on: TODAY, ends_on: '2026-09-05' }), TODAY)).toBe(true);
  });

  it('treats a null ends_on as open-ended', () => {
    expect(isCoverageActive(row({ starts_on: '2020-01-01', ends_on: null }), TODAY)).toBe(true);
  });

  it('is not active before it starts or after it ends', () => {
    expect(isCoverageActive(row({ starts_on: '2026-08-27' }), TODAY)).toBe(false);
    expect(isCoverageActive(row({ starts_on: '2026-08-01', ends_on: '2026-08-25' }), TODAY)).toBe(false);
  });

  it('classifies upcoming and ended', () => {
    expect(isCoverageUpcoming(row({ starts_on: '2026-09-01' }), TODAY)).toBe(true);
    expect(isCoverageUpcoming(row({ starts_on: TODAY }), TODAY)).toBe(false);
    expect(isCoverageEnded(row({ starts_on: '2026-08-01', ends_on: '2026-08-25' }), TODAY)).toBe(true);
    expect(isCoverageEnded(row({ ends_on: null }), TODAY)).toBe(false);
  });

  it('ignores a row with no start date', () => {
    expect(isCoverageActive({ starts_on: null }, TODAY)).toBe(false);
  });
});

describe('activeCoverageFor / coveredUserIds', () => {
  const rows = [
    row({ id: 'a', covered_user_id: 'alice', covering_user_id: 'me' }),
    row({ id: 'b', covered_user_id: 'bob', covering_user_id: 'me', starts_on: '2026-09-10' }),
    row({ id: 'c', covered_user_id: 'cara', covering_user_id: 'me', starts_on: '2026-08-01', ends_on: '2026-08-10' }),
    row({ id: 'd', covered_user_id: 'dana', covering_user_id: 'someone_else' }),
  ];

  it('returns only windows that are live today AND name me as the backup', () => {
    expect(activeCoverageFor(rows, 'me', TODAY).map(r => r.id)).toEqual(['a']);
  });

  it('never grants coverage from a row where I am the one being covered', () => {
    const inverted = [row({ id: 'x', covered_user_id: 'me', covering_user_id: 'alice' })];
    expect(coveredUserIds(inverted, 'me', TODAY).size).toBe(0);
  });

  it('yields the set of queues I may work', () => {
    const ids = coveredUserIds(rows, 'me', TODAY);
    expect(ids.has('alice')).toBe(true);
    expect(ids.has('bob')).toBe(false);   // upcoming
    expect(ids.has('cara')).toBe(false);  // ended
    expect(ids.has('dana')).toBe(false);  // someone else's coverage
  });

  it('returns nothing without a user id or rows', () => {
    expect(activeCoverageFor(rows, null, TODAY)).toEqual([]);
    expect(activeCoverageFor(null, 'me', TODAY)).toEqual([]);
    expect(coveredUserIds(undefined, 'me', TODAY).size).toBe(0);
  });
});

describe('currentAndUpcoming', () => {
  it('keeps live and future windows, drops closed ones, soonest first', () => {
    const rows = [
      row({ id: 'future', starts_on: '2026-09-10' }),
      row({ id: 'past', starts_on: '2026-01-01', ends_on: '2026-01-05' }),
      row({ id: 'live', starts_on: '2026-08-20', ends_on: '2026-08-30' }),
    ];
    expect(currentAndUpcoming(rows, TODAY).map(r => r.id)).toEqual(['live', 'future']);
  });
});

describe('audit detail encoding', () => {
  it('round-trips the covered name', () => {
    expect(coveringFromDetail(coveringDetail('Dana Reyes'))).toBe('Dana Reyes');
  });

  it('is null when there is nobody to record', () => {
    expect(coveringDetail(null)).toBeNull();
    expect(coveringDetail('   ')).toBeNull();
    expect(coveringFromDetail(null)).toBeNull();
    expect(coveringFromDetail('self-closed (no reviewer)')).toBeNull();
  });

  it('merges alongside an existing detail without swallowing it', () => {
    const d = mergeDetail('self-closed (no reviewer)', coveringDetail('Dana Reyes'));
    expect(d).toBe('self-closed (no reviewer) · [covering for Dana Reyes]');
    expect(coveringFromDetail(d)).toBe('Dana Reyes');
    expect(detailWithoutCovering(d)).toBe('self-closed (no reviewer)');
  });

  it('leaves a plain detail untouched', () => {
    expect(mergeDetail('needs the signed form', null)).toBe('needs the signed form');
    expect(detailWithoutCovering('needs the signed form')).toBe('needs the signed form');
    expect(mergeDetail(null, undefined, '')).toBeNull();
  });

  it('does not mistake the words "covering for" mid-note for the marker', () => {
    const note = 'covering for the weekend is not the issue — redo section 3';
    expect(coveringFromDetail(note)).toBeNull();
    expect(detailWithoutCovering(note)).toBe(note);
  });
});

describe('formatCoverageDate', () => {
  it('renders the Pacific calendar day, not the UTC-shifted one', () => {
    // new Date('2026-09-03') would be UTC midnight => "Sep 2" in Pacific.
    expect(formatCoverageDate('2026-09-03')).toBe('Sep 3, 2026');
    expect(formatCoverageDate('2026-01-01')).toBe('Jan 1, 2026');
  });

  it('passes anything that is not a plain calendar date straight through', () => {
    expect(formatCoverageDate(null)).toBe('');
    expect(formatCoverageDate('')).toBe('');
    expect(formatCoverageDate('not a date')).toBe('not a date');
  });
});

describe('canManageCoverage', () => {
  // Client-side twin of the server's is_exec(), which is what actually gates
  // insert/update/delete on public.user_coverage.
  it('is true only for platform role admin', () => {
    expect(canManageCoverage('admin')).toBe(true);
    expect(canManageCoverage('user')).toBe(false);
    expect(canManageCoverage(null)).toBe(false);
    expect(canManageCoverage(undefined)).toBe(false);
  });
});

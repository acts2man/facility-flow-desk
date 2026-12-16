import { describe, it, expect } from 'vitest';
import { detectIssues, topSeverity, issueSort, cellKey, ISSUE_TYPES, evaluateShiftHours, timesheetLinkKey } from '@/lib/schedulingIssues';

// Small builders so each test reads as data, not plumbing.
const day = (iso) => ({ iso });
const range = (startISO, n) => {
  const [Y, M, D] = startISO.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const dt = new Date(Date.UTC(Y, M - 1, D + i));
    return day(dt.toISOString().slice(0, 10));
  });
};
let AID = 0;
const asg = (facility_id, service_date, staff_id, extra = {}) => ({
  id: `a${++AID}`, facility_id, service_date, staff_id: staff_id || null, ...extra,
});

const HOMES = [
  { id: 'f1', home_number: '1', name: 'Alpha' },
  { id: 'f2', home_number: '2', name: 'Bravo' },
];
const FAC = { f1: { name: 'Alpha', home_number: '1' }, f2: { name: 'Bravo', home_number: '2' } };

describe('detectIssues — double-booked', () => {
  it('flags every cell when a staff is at 2+ facilities on one day', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's1'), asg('f2', '2026-07-11', 's1')];
    const staffById = { s1: { id: 's1', name: 'Dana', status: 'active', email: 'd@x.com' } };
    const { issues, cellIssues } = detectIssues({
      assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']),
    });
    const db = issues.filter((i) => i.type === 'double_booked');
    expect(db).toHaveLength(1);
    expect(db[0].cells).toHaveLength(2);
    // both cells carry the double_booked entry, each naming the OTHER home
    expect(cellIssues.get(cellKey('f1', '2026-07-11')).some((e) => e.type === 'double_booked' && /Bravo/.test(e.message))).toBe(true);
    expect(cellIssues.get(cellKey('f2', '2026-07-11')).some((e) => e.type === 'double_booked' && /Alpha/.test(e.message))).toBe(true);
  });

  it('does not flag the same staff at the same single facility twice', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's1', { slot: 1 }), asg('f1', '2026-07-11', 's1', { slot: 2 })];
    const staffById = { s1: { id: 's1', name: 'Dana', status: 'active', email: 'd@x.com' } };
    const { issues } = detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']) });
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(0);
  });
});

describe('detectIssues — inactive scheduled (per cell)', () => {
  it('produces one issue per cell an inactive staff occupies', () => {
    const days = range('2026-07-11', 2);
    const assignments = [asg('f1', '2026-07-11', 's1'), asg('f1', '2026-07-12', 's1')];
    const staffById = { s1: { id: 's1', name: 'Lee', status: 'inactive', email: 'l@x.com' } };
    const { issues } = detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']) });
    expect(issues.filter((i) => i.type === 'inactive_scheduled')).toHaveLength(2);
  });
});

describe('detectIssues — payroll rules never expose an amount', () => {
  it('flags no_pay_rate once per staff and never carries a number', () => {
    const days = range('2026-07-11', 2);
    const assignments = [asg('f1', '2026-07-11', 's1'), asg('f1', '2026-07-12', 's1')];
    const staffById = { s1: { id: 's1', name: 'Ray', status: 'active', email: 'r@x.com' } };
    const { issues, cellIssues } = detectIssues({
      assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(), // nobody has a rate
    });
    const np = issues.filter((i) => i.type === 'no_pay_rate');
    expect(np).toHaveLength(1);
    expect(np[0].cells).toHaveLength(2); // all of the person's cells flagged
    // no digit ever appears in the surfaced message
    for (const [, entries] of cellIssues) {
      for (const e of entries) if (e.type === 'no_pay_rate') expect(/\d/.test(e.message)).toBe(false);
    }
  });

  it('skips no_pay_rate entirely when the has-rate set is null', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's1')];
    const staffById = { s1: { id: 's1', name: 'Ray', status: 'active', email: 'r@x.com' } };
    const { issues } = detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: null });
    expect(issues.some((i) => i.type === 'no_pay_rate')).toBe(false);
  });

  it('flags no_email when contact_email is null or blank', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's1'), asg('f2', '2026-07-11', 's2')];
    const staffById = {
      s1: { id: 's1', name: 'No Mail', status: 'active', email: '' },
      s2: { id: 's2', name: 'Blank', status: 'active', email: null },
    };
    const { issues } = detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1', 's2']) });
    expect(issues.filter((i) => i.type === 'no_email')).toHaveLength(2);
  });

  it('skips no_email entirely when emailsKnown is false (view-only board reads no addresses), and still flags it by default', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's1')];
    const staffById = { s1: { id: 's1', name: 'No Mail', status: 'active', email: null } };
    const base = { assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: null };
    expect(detectIssues({ ...base, emailsKnown: false }).issues.some((i) => i.type === 'no_email')).toBe(false);
    expect(detectIssues(base).issues.some((i) => i.type === 'no_email')).toBe(true);
  });
});

describe('detectIssues — uncovered shifts', () => {
  it('flags each active home/day with no assignment', () => {
    const days = range('2026-07-11', 2); // 2 homes × 2 days = 4 home-days
    const assignments = [asg('f1', '2026-07-11', 's1')]; // covers f1 on day 1 only
    const staffById = { s1: { id: 's1', name: 'A', status: 'active', email: 'a@x.com' } };
    const { issues, summary } = detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']) });
    expect(issues.filter((i) => i.type === 'uncovered')).toHaveLength(3);
    expect(summary.uncoveredCount).toBe(3);
    expect(summary.coveragePct).toBe(25); // 1 of 4 covered
  });

  it('treats an unlinked (spreadsheet-only) assignment as coverage', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', null, { source_name: 'Temp' })];
    const { issues } = detectIssues({ assignments, staffById: {}, facById: FAC, homes: [HOMES[0]], days, staffWithPayRate: new Set() });
    expect(issues.some((i) => i.type === 'uncovered')).toBe(false);
  });
});

describe('detectIssues — trainees do not count as coverage', () => {
  const staffById = {
    s1: { id: 's1', name: 'Mentor', status: 'active', email: 'm@x.com' },
    s2: { id: 's2', name: 'Trainee', status: 'active', email: 't@x.com' },
  };

  it('a trainee-only home-day reads UNCOVERED', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's2', { is_trainee: true })];
    const { issues, summary } = detectIssues({
      assignments, staffById, facById: FAC, homes: [HOMES[0]], days, staffWithPayRate: new Set(['s2']),
    });
    expect(issues.some((i) => i.type === 'uncovered' && i.cells[0] === cellKey('f1', '2026-07-11'))).toBe(true);
    expect(summary.uncoveredCount).toBe(1);
    expect(summary.coveragePct).toBe(0);
  });

  it('a day with one non-trainee plus any trainees stays COVERED', () => {
    const days = range('2026-07-11', 1);
    const assignments = [
      asg('f1', '2026-07-11', 's1', { slot: 1, is_trainee: false }),
      asg('f1', '2026-07-11', 's2', { slot: 2, is_trainee: true }),
    ];
    const { issues, summary } = detectIssues({
      assignments, staffById, facById: FAC, homes: [HOMES[0]], days, staffWithPayRate: new Set(['s1', 's2']),
    });
    expect(issues.some((i) => i.type === 'uncovered')).toBe(false);
    expect(summary.uncoveredCount).toBe(0);
    expect(summary.coveragePct).toBe(100);
  });

  it('a non-trainee-only day stays COVERED — explicit false AND a missing flag both count', () => {
    const days = range('2026-07-11', 2);
    const assignments = [
      asg('f1', '2026-07-11', 's1', { is_trainee: false }),
      asg('f1', '2026-07-12', 's1'), // flag absent → fail-safe: treated as real coverage
    ];
    const { issues, summary } = detectIssues({
      assignments, staffById, facById: FAC, homes: [HOMES[0]], days, staffWithPayRate: new Set(['s1']),
    });
    expect(issues.some((i) => i.type === 'uncovered')).toBe(false);
    expect(summary.uncoveredCount).toBe(0);
  });

  it('a trainee double-booked at two homes STILL fires double_booked (and both days read uncovered)', () => {
    const days = range('2026-07-11', 1);
    const assignments = [
      asg('f1', '2026-07-11', 's2', { is_trainee: true }),
      asg('f2', '2026-07-11', 's2', { is_trainee: true }),
    ];
    const { issues } = detectIssues({
      assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s2']),
    });
    // The conflict must keep firing — is_trainee changes coverage only.
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
    // Neither trainee-only home-day is real coverage → both read uncovered.
    expect(issues.filter((i) => i.type === 'uncovered')).toHaveLength(2);
  });
});

describe('detectIssues — coverage percentage never rounds up into 100 (or down into 0)', () => {
  const bigHomes = (n) => Array.from({ length: n }, (_, i) => ({ id: `h${i}`, home_number: String(i + 1), name: `Home ${i}` }));
  // Cover the first `coveredCount` homes on a single day; leave the rest uncovered.
  const grid = (homes, coveredCount) => {
    const days = range('2026-07-11', 1);
    const assignments = homes.slice(0, coveredCount).map((h) => asg(h.id, '2026-07-11', 's1'));
    const staffById = { s1: { id: 's1', name: 'A', status: 'active', email: 'a@x.com' } };
    return detectIssues({ assignments, staffById, facById: {}, homes, days, staffWithPayRate: new Set(['s1']) });
  };

  it('floors just-below-100 to 99, never rounds up to 100', () => {
    const homes = bigHomes(200); // 199/200 = 99.5% — Math.round would give 100
    const { summary } = grid(homes, 199);
    expect(summary.coveragePct).toBe(99);
  });

  it('shows 100 only when every home-day is covered', () => {
    const homes = bigHomes(200);
    const { summary } = grid(homes, 200);
    expect(summary.coveragePct).toBe(100);
  });

  it('a single covered day out of hundreds reads 1, never 0', () => {
    const homes = bigHomes(500); // 1/500 = 0.2% — floor alone would give 0
    const { summary } = grid(homes, 1);
    expect(summary.coveragePct).toBe(1);
  });

  it('shows 0 only when nothing is covered', () => {
    const homes = bigHomes(200);
    const { summary } = grid(homes, 0);
    expect(summary.coveragePct).toBe(0);
  });

  it('renders null (→ "—") when there are no home-days', () => {
    const days = range('2026-07-11', 1);
    const { summary } = detectIssues({ assignments: [], staffById: {}, facById: {}, homes: [], days, staffWithPayRate: new Set() });
    expect(summary.totalHomeDays).toBe(0);
    expect(summary.coveragePct).toBe(null);
  });
});

describe('detectIssues — long stretch', () => {
  it('flags 14+ consecutive scheduled days, not a broken run', () => {
    const days = range('2026-07-11', 20);
    // s1 works 15 straight days; s2 works 20 days but with a gap → max run 13
    const a = [];
    for (let i = 0; i < 15; i++) a.push(asg('f1', days[i].iso, 's1'));
    for (let i = 0; i < 20; i++) if (i !== 13) a.push(asg('f2', days[i].iso, 's2'));
    const staffById = {
      s1: { id: 's1', name: 'Marathon', status: 'active', email: 'm@x.com' },
      s2: { id: 's2', name: 'Rested', status: 'active', email: 'r@x.com' },
    };
    const { issues } = detectIssues({ assignments: a, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1', 's2']) });
    const ls = issues.filter((i) => i.type === 'long_stretch');
    expect(ls).toHaveLength(1);
    expect(ls[0].staffId).toBe('s1');
    expect(ls[0].detail).toMatch(/15 consecutive days/);
  });
});

describe('helpers', () => {
  it('topSeverity picks the most urgent tone on a cell', () => {
    expect(topSeverity([{ severity: 'advisory' }, { severity: 'blocking' }, { severity: 'payroll' }])).toBe('blocking');
    expect(topSeverity([])).toBe(null);
  });

  it('issueSort orders blocking → payroll → coverage → advisory', () => {
    const list = [
      { type: 'long_stretch', severity: 'advisory', title: 'z' },
      { type: 'uncovered', severity: 'coverage', title: 'a' },
      { type: 'double_booked', severity: 'blocking', title: 'b' },
      { type: 'no_email', severity: 'payroll', title: 'c' },
    ].sort(issueSort);
    expect(list.map((i) => i.severity)).toEqual(['blocking', 'payroll', 'coverage', 'advisory']);
  });

  it('every ISSUE_TYPES entry has a known severity', () => {
    for (const t of Object.values(ISSUE_TYPES)) expect(['blocking', 'payroll', 'nonstandard', 'coverage', 'advisory', 'info']).toContain(t.severity);
  });
});

describe('detectIssues — split shift (BUILD 2)', () => {
  it('linked split does NOT count as double-booked and gets a split_shift issue', () => {
    const days = range('2026-07-11', 1);
    const assignments = [
      asg('f1', '2026-07-11', 's1', { split_group_id: 'g1', is_pay_home: true }),
      asg('f2', '2026-07-11', 's1', { split_group_id: 'g1', is_pay_home: false }),
    ];
    const staffById = { s1: { id: 's1', name: 'Seru', status: 'active', email: 's@x.com' } };
    const { issues, cellIssues, summary } = detectIssues({
      assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']),
    });
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(0);
    const split = issues.filter((i) => i.type === 'split_shift');
    expect(split).toHaveLength(1);
    expect(split[0].cells).toHaveLength(2);
    // The pay home is named explicitly (Alpha = f1, is_pay_home).
    expect(split[0].detail).toMatch(/Alpha/);
    // Both cells carry the informational split entry.
    expect(cellIssues.get(cellKey('f1', '2026-07-11')).some((e) => e.type === 'split_shift')).toBe(true);
    expect(cellIssues.get(cellKey('f2', '2026-07-11')).some((e) => e.type === 'split_shift')).toBe(true);
    // A split is not a "problem": it drops out of the issues count.
    expect(summary.issuesCount).toBe(0);
    expect(summary.splitCount).toBe(1);
  });

  it('two homes NOT linked as a split still flag as double-booked', () => {
    const days = range('2026-07-11', 1);
    const assignments = [asg('f1', '2026-07-11', 's1'), asg('f2', '2026-07-11', 's1')];
    const staffById = { s1: { id: 's1', name: 'Seru', status: 'active', email: 's@x.com' } };
    const { issues } = detectIssues({
      assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']),
    });
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
    expect(issues.filter((i) => i.type === 'split_shift')).toHaveLength(0);
  });

  it('partial link (only one row marked) is treated as a real double-booking', () => {
    const days = range('2026-07-11', 1);
    const assignments = [
      asg('f1', '2026-07-11', 's1', { split_group_id: 'g1', is_pay_home: true }),
      asg('f2', '2026-07-11', 's1'), // NOT linked
    ];
    const staffById = { s1: { id: 's1', name: 'Seru', status: 'active', email: 's@x.com' } };
    const { issues } = detectIssues({
      assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']),
    });
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
    expect(issues.filter((i) => i.type === 'split_shift')).toHaveLength(0);
  });
});

// A compact stand-in for the production shape: reproduces the "count semantics"
// the live board is verified against (double-booked counted per staff-day,
// inactive per cell, the rest per distinct staff).
describe('count semantics match the live board definitions', () => {
  it('double-booked counts staff-day events; inactive counts cells', () => {
    const days = range('2026-07-11', 3);
    const assignments = [
      // s1 double-booked on 2 different days → 2 events, 4 cells
      asg('f1', '2026-07-11', 's1'), asg('f2', '2026-07-11', 's1'),
      asg('f1', '2026-07-12', 's1'), asg('f2', '2026-07-12', 's1'),
      // s2 inactive across 3 cells → 3 inactive issues
      asg('f1', '2026-07-11', 's2'), asg('f1', '2026-07-12', 's2'), asg('f1', '2026-07-13', 's2'),
    ];
    const staffById = {
      s1: { id: 's1', name: 'Dbl', status: 'active', email: 'd@x.com' },
      s2: { id: 's2', name: 'Ina', status: 'inactive', email: 'i@x.com' },
    };
    const { issues } = detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1', 's2']) });
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(2);
    expect(issues.filter((i) => i.type === 'inactive_scheduled')).toHaveLength(3);
  });
});

// ── NON-STANDARD HOURS ──────────────────────────────────────────────────────
// The standard live-in shift is 07:00 Pacific → 06:59 Pacific the next day.
// These July dates are PDT (UTC-7), so the authentic instants are:
//   07:00 PDT = 14:00Z   ·   06:59-next-day PDT = 13:59Z next day
//   11:00 PDT = 18:00Z   ·   09:00 PDT (same day) = 16:00Z
const STD_START = '2026-07-30T14:00:00Z';       // 07:00 PDT on 2026-07-30
const STD_END = '2026-07-31T13:59:00Z';         // 06:59 PDT on 2026-07-31 (next day)
const LATE_START = '2026-07-30T18:00:00Z';      // 11:00 PDT on 2026-07-30
const EARLY_END = '2026-07-30T16:00:00Z';       // 09:00 PDT on 2026-07-30 (same day)
const std = (extra = {}) => ({ shift_start: STD_START, shift_end: STD_END, ...extra });

describe('evaluateShiftHours (pure per-shift rule)', () => {
  it('returns null for a standard 07:00 → 06:59-next-day live-in shift', () => {
    expect(evaluateShiftHours({ service_date: '2026-07-30', shift_start: STD_START, shift_end: STD_END })).toBeNull();
  });

  it('flags a late (11:00 AM) start and reads the actual time', () => {
    const nh = evaluateShiftHours({ service_date: '2026-07-30', shift_start: LATE_START, shift_end: STD_END });
    expect(nh).not.toBeNull();
    expect(nh.startOff).toBe(true);
    expect(nh.endOff).toBe(false);
    expect(nh.chipLabel).toBe('11:00 AM start');
    expect(nh.timesLabel).toMatch(/^11:00 AM – 6:59 AM \(next day\)$/);
    expect(nh.coverageGap).toBe('home uncovered 7:00 AM–11:00 AM');
  });

  it('flags an early end (a 07:00–09:00 two-hour cover), distinct from a late start', () => {
    const nh = evaluateShiftHours({ service_date: '2026-07-30', shift_start: STD_START, shift_end: EARLY_END });
    expect(nh).not.toBeNull();
    expect(nh.startOff).toBe(false);
    expect(nh.endOff).toBe(true);
    expect(nh.chipLabel).toBe('ends 9:00 AM');
  });

  it('never flags an intentional split row (it carries its own badge)', () => {
    expect(evaluateShiftHours({ service_date: '2026-07-30', shift_start: LATE_START, shift_end: STD_END, split_group_id: 'g1' })).toBeNull();
  });

  it('does not judge a row missing an instant (no false flag)', () => {
    expect(evaluateShiftHours({ service_date: '2026-07-30', shift_start: null, shift_end: STD_END })).toBeNull();
    expect(evaluateShiftHours({ service_date: '2026-07-30', shift_start: LATE_START, shift_end: null })).toBeNull();
  });
});

describe('detectIssues — non-standard hours', () => {
  const HDAY = [{ iso: '2026-07-30' }];
  const staffOne = { s1: { id: 's1', name: 'Torika Cowa', status: 'active', email: 't@x.com' } };

  it('flags the 11:00 AM start: issue, cell entry, red severity, needs-attention count', () => {
    const assignments = [asg('f1', '2026-07-30', 's1', std({ shift_start: LATE_START }))];
    const { issues, cellIssues, summary } = detectIssues({
      assignments, staffById: staffOne, facById: FAC, homes: HOMES, days: HDAY, staffWithPayRate: new Set(['s1']),
    });
    const ns = issues.filter((i) => i.type === 'non_standard_hours');
    expect(ns).toHaveLength(1);
    expect(ns[0].severity).toBe('nonstandard');
    expect(ns[0].title).toBe('Torika Cowa');
    expect(ns[0].detail).toMatch(/11:00 AM/);
    const entry = cellIssues.get(cellKey('f1', '2026-07-30')).find((e) => e.type === 'non_standard_hours');
    expect(entry).toBeTruthy();
    expect(entry.message).toMatch(/uncovered 7:00 AM–11:00 AM/);
    // It counts as a real problem (the "Issues" tile), not a coverage gap or split.
    expect(summary.issuesCount).toBeGreaterThanOrEqual(1);
  });

  it('does NOT flag a full 14-day period of standard shifts (only exceptions surface)', () => {
    const days = range('2026-07-11', 14);
    const assignments = days.map((d, i) =>
      asg('f1', d.iso, 's1', {
        shift_start: `${d.iso}T14:00:00Z`,      // 07:00 PDT
        shift_end: `${range(d.iso, 2)[1].iso}T13:59:00Z`, // 06:59 PDT next day
        slot: 1, id: `std${i}`,
      }),
    );
    const { issues } = detectIssues({
      assignments, staffById: staffOne, facById: FAC, homes: [HOMES[0]], days, staffWithPayRate: new Set(['s1']),
    });
    expect(issues.filter((i) => i.type === 'non_standard_hours')).toHaveLength(0);
  });

  it('needs-attention count rises by exactly the number of non-standard shifts', () => {
    const days = range('2026-07-30', 3);
    const assignments = [
      asg('f1', '2026-07-30', 's1', { shift_start: LATE_START, shift_end: STD_END, slot: 1 }),            // non-standard
      asg('f1', '2026-07-31', 's1', { shift_start: '2026-07-31T14:00:00Z', shift_end: '2026-08-01T13:59:00Z', slot: 1 }), // standard
      asg('f2', '2026-07-30', 's1', { shift_start: STD_START, shift_end: EARLY_END, slot: 1 }),           // non-standard (early end)
    ];
    const { issues } = detectIssues({
      assignments, staffById: staffOne, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s1']),
    });
    expect(issues.filter((i) => i.type === 'non_standard_hours')).toHaveLength(2);
  });

  it('flags an unlinked (spreadsheet-name) non-standard row too', () => {
    const assignments = [asg('f1', '2026-07-30', null, std({ shift_start: LATE_START, source_name: 'Walk-in Aide' }))];
    const { issues } = detectIssues({
      assignments, staffById: {}, facById: FAC, homes: HOMES, days: HDAY, staffWithPayRate: new Set(),
    });
    const ns = issues.filter((i) => i.type === 'non_standard_hours');
    expect(ns).toHaveLength(1);
    expect(ns[0].title).toBe('Walk-in Aide');
  });
});

// ── NO LINK ISSUED (payroll) ────────────────────────────────────────────────
// The silent gap: links are staged ~15h before a shift, so a caregiver added to
// the board after that run has passed for their shift receives nothing at all.
describe('detectIssues — no_link_issued', () => {
  const DAY = '2026-07-29';
  const days = [day(DAY)];
  const staffById = { s1: { id: 's1', name: 'Ratu Bainitabua', status: 'active', email: 'r@x.com' } };
  const payRate = new Set(['s1']);
  // Shift starts 2026-07-29 07:00 Pacific = 14:00Z.
  const START = '2026-07-29T14:00:00Z';
  const shift = (extra = {}) => asg('f1', DAY, 's1', { shift_start: START, ...extra });
  const at = (iso) => new Date(iso).getTime();
  const run = (over) => detectIssues({
    assignments: [shift()], staffById, facById: FAC, homes: HOMES, days,
    staffWithPayRate: payRate, ...over,
  });

  it('flags a shift inside the 15-hour window with no link', () => {
    // 10:00Z on the 29th — 4h before the shift, well inside the window.
    const { issues } = run({ timesheetLinks: {}, nowMs: at('2026-07-29T10:00:00Z') });
    const found = issues.filter((i) => i.type === 'no_link_issued');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('payroll');
    expect(found[0].assignmentId).toBeTruthy();
  });

  it('flags a shift that has already started', () => {
    const { issues, cellIssues } = run({ timesheetLinks: {}, nowMs: at('2026-07-29T20:00:00Z') });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(1);
    const entries = cellIssues.get(cellKey('f1', DAY)) || [];
    expect(entries.some((e) => e.type === 'no_link_issued' && /already started/.test(e.message))).toBe(true);
  });

  it('does NOT flag a shift more than 15 hours out — the run will still reach it', () => {
    // 2026-07-28T20:00Z is 18h before the shift.
    const { issues } = run({ timesheetLinks: {}, nowMs: at('2026-07-28T20:00:00Z') });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
  });

  // The link map is keyed by SHIFT AND PERSON (timesheetLinkKey): a link belongs
  // to a caregiver, not to a shift, and a link left behind by whoever previously
  // held the shift must not silence this flag. See
  // src/lib/__tests__/timesheetLinkPersonScoped.test.js for that case in full.
  it('does NOT flag when a live link already exists for the caregiver on the shift', () => {
    const now = at('2026-07-29T10:00:00Z');
    for (const link of [{ status: 'issued' }, { status: 'used' }, { status: 'sent' }, { status: 'revoked', sent_at: 'x' }]) {
      const a = shift();
      const { issues } = detectIssues({
        assignments: [a], staffById, facById: FAC, homes: HOMES, days,
        staffWithPayRate: payRate,
        timesheetLinks: { [timesheetLinkKey(a.id, a.staff_id)]: link }, nowMs: now,
      });
      expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
    }
  });

  it('DOES flag when the live link on the shift belongs to a different caregiver', () => {
    const a = shift();
    const { issues } = detectIssues({
      assignments: [a], staffById, facById: FAC, homes: HOMES, days,
      staffWithPayRate: payRate,
      timesheetLinks: { [timesheetLinkKey(a.id, 'someone-else')]: { status: 'issued', sent_at: 'x' } },
      nowMs: at('2026-07-29T10:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(1);
  });

  it('DOES flag when the only link was revoked (a failed send is not a link)', () => {
    const a = shift();
    const { issues } = detectIssues({
      assignments: [a], staffById, facById: FAC, homes: HOMES, days,
      staffWithPayRate: payRate,
      timesheetLinks: { [timesheetLinkKey(a.id, a.staff_id)]: { status: 'revoked' } },
      nowMs: at('2026-07-29T10:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(1);
  });

  it('does NOT flag when a timecard was already submitted for that shift', () => {
    const { issues } = run({
      timesheetLinks: {},
      timecardKeys: new Set([`s1|f1|${DAY}`]),
      nowMs: at('2026-07-29T20:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
  });

  // A link can never be issued to a caregiver with no email — the issuer skips
  // them as no_email. Flagging "no link issued" there asks a Home Director for a
  // send the system cannot make, so NO EMAIL owns those shifts instead.
  it('does NOT flag a caregiver with no email — No email owns that shift', () => {
    const noEmail = { s1: { id: 's1', name: 'Atelaite Peti', status: 'active', email: null } };
    const { issues } = run({
      staffById: noEmail, timesheetLinks: {}, nowMs: at('2026-07-29T20:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
  });

  it('a no-email caregiver still surfaces — under No email, covering every shift', () => {
    const noEmail = { s1: { id: 's1', name: 'Atelaite Peti', status: 'active', email: null } };
    const sixDays = range(DAY, 6);
    const assignments = sixDays.map((d, i) => asg('f1', d.iso, 's1', {
      shift_start: `${d.iso}T14:00:00Z`, slot: 1, id: `ne${i}`,
    }));
    const { issues, cellIssues } = detectIssues({
      assignments, staffById: noEmail, facById: FAC, homes: HOMES, days: sixDays,
      staffWithPayRate: payRate, timesheetLinks: {}, nowMs: at('2026-08-05T20:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
    // ONE per-caregiver No email row, but it carries all six cells, so every
    // shift is still reachable from the panel.
    const ne = issues.filter((i) => i.type === 'no_email');
    expect(ne).toHaveLength(1);
    expect(ne[0].cells).toHaveLength(6);
    sixDays.forEach((d) => {
      const entries = cellIssues.get(cellKey('f1', d.iso)) || [];
      expect(entries.some((e) => e.type === 'no_email')).toBe(true);
      expect(entries.some((e) => e.type === 'no_link_issued')).toBe(false);
    });
  });

  it('a caregiver missing from the directory is left to No email, not double-flagged', () => {
    const { issues } = run({ staffById: {}, timesheetLinks: {}, nowMs: at('2026-07-29T20:00:00Z') });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
    expect(issues.filter((i) => i.type === 'no_email')).toHaveLength(1);
  });

  it('does NOT flag an unlinked row — an empty slot has nobody to email', () => {
    const { issues } = detectIssues({
      assignments: [asg('f1', DAY, null, { shift_start: START, source_name: 'Spreadsheet Name' })],
      staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: payRate,
      timesheetLinks: {}, nowMs: at('2026-07-29T10:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
  });

  it('is skipped entirely when the link map has not loaded (opt-in)', () => {
    const { issues } = run({ timesheetLinks: null, nowMs: at('2026-07-29T10:00:00Z') });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
  });

  it('counts toward the Issues tile and carries the amber payroll tone', () => {
    const { summary } = run({ timesheetLinks: {}, nowMs: at('2026-07-29T10:00:00Z') });
    expect(summary.issuesCount).toBeGreaterThan(0);
    expect(ISSUE_TYPES.no_link_issued.severity).toBe('payroll');
  });
});

// ── Bouncing email addresses ────────────────────────────────────────────────
// The regression this whole feature exists to prevent: apiniu737@yahoo.com is on
// Resend's suppression list, so eight timesheet links were accepted by Resend and
// delivered to nobody. Because contact_email was populated, the board showed a
// caregiver who "has a link and isn't using it". A bouncing address is
// functionally identical to no address, and must read that way.
describe('detectIssues — bouncing email is treated as unreachable', () => {
  const DAY = '2026-07-29';
  const days = [day(DAY)];
  const START = '2026-07-29T14:00:00Z';
  const payRate = new Set(['s1']);
  const at = (iso) => new Date(iso).getTime();

  const bouncing = (extra = {}) => ({
    s1: {
      id: 's1', name: 'Apimeleki Niumataiwalu', status: 'active',
      email: 'apiniu737@yahoo.com', emailBouncedAt: '2026-07-25T15:04:00Z',
      emailBounceReason: 'hard_bounce', ...extra,
    },
  });
  const working = {
    s1: { id: 's1', name: 'Torika Cowa', status: 'active', email: 't@x.com' },
  };

  const run = (staffById, over = {}) => detectIssues({
    assignments: [asg('f1', DAY, 's1', { shift_start: START })],
    staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: payRate, ...over,
  });

  it('flags a bouncing address under No email, not as a healthy caregiver', () => {
    const { issues } = run(bouncing());
    const ne = issues.filter((i) => i.type === 'no_email');
    expect(ne).toHaveLength(1);
    expect(ne[0].bouncing).toBe(true);
    expect(ne[0].severity).toBe('payroll');
    expect(ne[0].detail).toMatch(/bouncing/i);
  });

  it('names the reason distinctly for a spam complaint', () => {
    const { issues } = run(bouncing({ emailBounceReason: 'complaint' }));
    expect(issues.find((i) => i.type === 'no_email').detail).toMatch(/spam/i);
  });

  it('says "No email on file" — not "bouncing" — when there is genuinely no address', () => {
    const none = { s1: { id: 's1', name: 'Nobody', status: 'active', email: null } };
    const found = run(none).issues.find((i) => i.type === 'no_email');
    expect(found.bouncing).toBe(false);
    expect(found.detail).toMatch(/No email on file/);
  });

  it('does NOT ALSO flag "No link issued" — a link to a dead address cannot be sent', () => {
    const { issues } = run(bouncing(), {
      timesheetLinks: {}, nowMs: at('2026-07-29T20:00:00Z'),
    });
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
    expect(issues.filter((i) => i.type === 'no_email')).toHaveLength(1);
  });

  it('marks every one of that caregiver’s visible cells, so no shift is hidden', () => {
    const eightDays = range(DAY, 8);
    const assignments = eightDays.map((d, i) => asg('f1', d.iso, 's1', {
      shift_start: `${d.iso}T14:00:00Z`, slot: 1, id: `b${i}`,
    }));
    const { issues, cellIssues } = detectIssues({
      assignments, staffById: bouncing(), facById: FAC, homes: HOMES, days: eightDays,
      staffWithPayRate: payRate, timesheetLinks: {}, nowMs: at('2026-08-07T20:00:00Z'),
    });
    const ne = issues.filter((i) => i.type === 'no_email');
    expect(ne).toHaveLength(1);
    expect(ne[0].cells).toHaveLength(8);
    eightDays.forEach((d) => {
      const entries = cellIssues.get(cellKey('f1', d.iso)) || [];
      expect(entries.some((e) => e.type === 'no_email' && e.bouncing === true)).toBe(true);
    });
  });

  // The other half of the guarantee: a working address must be affected in NO
  // way by any of this.
  it('leaves a working address completely alone', () => {
    const { issues } = run(working, { timesheetLinks: {}, nowMs: at('2026-07-29T10:00:00Z') });
    expect(issues.filter((i) => i.type === 'no_email')).toHaveLength(0);
    // ...and the ordinary No-link-issued rule still fires for them as before.
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(1);
  });

  it('a delivery delay alone never marks anyone unreachable', () => {
    // emailDeliveryDelayedAt is not part of the board's staff shape at all; only
    // emailBouncedAt can make someone unreachable. A staff row with no
    // emailBouncedAt is reachable no matter what else is on it.
    const delayed = {
      s1: { id: 's1', name: 'Slow Mailbox', status: 'active', email: 's@x.com', emailBouncedAt: null },
    };
    expect(run(delayed).issues.filter((i) => i.type === 'no_email')).toHaveLength(0);
  });
});

import { describe, it, expect } from 'vitest';
import { detectIssues, topSeverity, issueSort, cellKey, ISSUE_TYPES } from '@/lib/schedulingIssues';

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
    for (const t of Object.values(ISSUE_TYPES)) expect(['blocking', 'payroll', 'coverage', 'advisory', 'info']).toContain(t.severity);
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

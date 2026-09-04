import { describe, it, expect } from 'vitest';
import {
  needsBankingDetails,
  resolveGapIds,
  groupByCompany,
  groupByPerson,
  parseAchGapContextKey,
  addBusinessDays,
  recheckDate,
} from '@/lib/achEnrollmentData';

// Lookups shaped exactly as fetchAchLookups builds them: keys are the two
// expressions the sweep selects — `first_name || ' ' || last_name` and
// `coalesce(dba_name, name)`.
const lookups = {
  staffByName: new Map([
    ['Samantha Keni Makire', [{ id: 'staff-1', contact_email: 'sam@example.com', contact_phone: '555-0101' }]],
    ['Winna Toka', [{ id: 'staff-2', contact_email: null, contact_phone: '555-0102' }]],
    // Two active people sharing a name — must never resolve to either of them.
    ['Twin Name', [{ id: 'staff-3' }, { id: 'staff-4' }]],
  ]),
  llcByName: new Map([
    ['Love and Serenity LLC', [{ llc_id: 'LLC-0008', status: 'active' }]],
    // The real-world collision: a retired entity whose legal name equals the
    // active company's public DBA name.
    ['Golden Legacy Elderly Care', [
      { llc_id: 'LLC-0020', status: 'inactive' },
      { llc_id: 'LLC-0004', status: 'active' },
    ]],
    // Two live companies sharing a name would be genuinely ambiguous.
    ['Twin Co', [{ llc_id: 'LLC-1', status: 'active' }, { llc_id: 'LLC-2', status: 'active' }]],
  ]),
};

const row = (over = {}) => ({
  llc_name: 'Love and Serenity LLC',
  worker: 'Samantha Keni Makire',
  days: 6,
  exposure: 960,
  gap: 'pending',
  note: 'has ...2001 elsewhere - just add the payee',
  ...over,
});

describe('needsBankingDetails', () => {
  it('is true only for the no-account-anywhere note', () => {
    expect(needsBankingDetails(row({ note: 'NO ACCOUNT ANYWHERE - chase banking details' }))).toBe(true);
    expect(needsBankingDetails(row())).toBe(false);
    expect(needsBankingDetails({})).toBe(false);
  });
});

describe('resolveGapIds', () => {
  it('resolves a clean single match', () => {
    expect(resolveGapIds(row(), lookups)).toMatchObject({
      resolved: true, staff_id: 'staff-1', llc_id: 'LLC-0008',
    });
  });

  it('breaks a company-name tie in favour of the active company', () => {
    // The retired entity has no facilities and no payout override pointing at
    // it, so the sweep can never emit a row for it.
    expect(resolveGapIds(row({ llc_name: 'Golden Legacy Elderly Care' }), lookups))
      .toMatchObject({ resolved: true, llc_id: 'LLC-0004' });
  });

  it('refuses to guess when two live companies share a name', () => {
    expect(resolveGapIds(row({ llc_name: 'Twin Co' }), lookups).resolved).toBe(false);
  });

  it('refuses to guess when two active staff share a name', () => {
    expect(resolveGapIds(row({ worker: 'Twin Name' }), lookups).resolved).toBe(false);
  });

  it('refuses when either side is unknown', () => {
    expect(resolveGapIds(row({ worker: 'Nobody At All' }), lookups).resolved).toBe(false);
    expect(resolveGapIds(row({ llc_name: 'No Such Co' }), lookups).resolved).toBe(false);
  });
});

describe('groupByCompany', () => {
  it('orders companies by TOTAL exposure, not by their largest single row', () => {
    // B Co's one person (350) out-exposes either of A Co's individually, but
    // A Co is the bigger trip to the bank portal (400) and must come first.
    const grouped = groupByCompany([
      row({ llc_name: 'A Co', worker: 'Small', exposure: 100 }),
      row({ llc_name: 'B Co', worker: 'Big', exposure: 350 }),
      row({ llc_name: 'A Co', worker: 'Medium', exposure: 300 }),
    ]);
    expect(grouped.map(g => g.llc_name)).toEqual(['A Co', 'B Co']);
    expect(grouped[0].exposure).toBe(400);
    expect(grouped[0].rows.map(r => r.worker)).toEqual(['Medium', 'Small']);
  });
});

describe('groupByPerson', () => {
  const chase = [
    row({ worker: 'Winna Toka', llc_name: 'Love and Serenity LLC', exposure: 960, days: 6, note: 'NO ACCOUNT ANYWHERE - chase banking details' }),
    row({ worker: 'Winna Toka', llc_name: 'Golden Legacy Elderly Care', exposure: 160, days: 1, note: 'NO ACCOUNT ANYWHERE - chase banking details' }),
    row({ worker: 'Samantha Keni Makire', llc_name: 'Twin Co', exposure: 200, days: 2, note: 'NO ACCOUNT ANYWHERE - chase banking details' }),
  ];

  it('rolls every company a person is short at into one entry', () => {
    const people = groupByPerson(chase, lookups);
    expect(people.map(p => p.worker)).toEqual(['Winna Toka', 'Samantha Keni Makire']);
    expect(people[0]).toMatchObject({ exposure: 1120, days: 7, contact_phone: '555-0102' });
    expect(people[0].companies.map(c => c.llc_name))
      .toEqual(['Love and Serenity LLC', 'Golden Legacy Elderly Care']);
  });

  it('leaves contact details null when the person cannot be matched', () => {
    const people = groupByPerson([row({ worker: 'Twin Name', note: 'NO ACCOUNT ANYWHERE - x' })], lookups);
    expect(people[0]).toMatchObject({ contact_email: null, contact_phone: null });
  });
});

// ── The alert → task link ───────────────────────────────────────────────────
// These back the muted "Task: due … · assigned to …" label on the worklist and
// the Auto-chip deep link from Tasks. The ids come out of the detector's own
// context_key, never out of a title or a name match.

describe('parseAchGapContextKey', () => {
  it('pulls the ids out of the key check_ach_enrollment_gaps writes', () => {
    expect(parseAchGapContextKey('ach_gap:f80c75f9-6e42-4280-a120-90da4a75cbbd:LLC-0011')).toEqual({
      staff_id: 'f80c75f9-6e42-4280-a120-90da4a75cbbd',
      llc_id: 'LLC-0011',
    });
  });

  it('refuses anything that is not that key', () => {
    expect(parseAchGapContextKey('task_comment_abc_def')).toBeNull();
    expect(parseAchGapContextKey('ach_gap:only-one-part')).toBeNull();
    expect(parseAchGapContextKey('ach_gap::LLC-0011')).toBeNull();
    expect(parseAchGapContextKey('ach_gap:staff-1:')).toBeNull();
    expect(parseAchGapContextKey('')).toBeNull();
    expect(parseAchGapContextKey(null)).toBeNull();
  });
});

describe('addBusinessDays', () => {
  // The client twin of public.add_business_days. Weekends only — this repo has
  // no holiday calendar, so a bank holiday makes both sides optimistic by a day.
  it('skips the weekend', () => {
    expect(addBusinessDays('2026-09-04', 3)).toBe('2026-09-09'); // Fri -> Wed
    expect(addBusinessDays('2026-09-03', 3)).toBe('2026-09-08'); // Thu -> Tue
    expect(addBusinessDays('2026-09-07', 3)).toBe('2026-09-10'); // Mon -> Thu
    expect(addBusinessDays('2026-09-05', 1)).toBe('2026-09-07'); // Sat -> Mon
  });

  it('is a no-op for zero and safe for junk', () => {
    expect(addBusinessDays('2026-09-05', 0)).toBe('2026-09-05');
    expect(addBusinessDays(null, 3)).toBeNull();
    expect(addBusinessDays('not-a-date', 3)).toBeNull();
  });

  it('crosses a month and a year end', () => {
    expect(addBusinessDays('2026-12-31', 1)).toBe('2027-01-01'); // Thu -> Fri
    expect(addBusinessDays('2026-10-30', 1)).toBe('2026-11-02'); // Fri -> Mon
  });
});

describe('recheckDate', () => {
  const today = '2026-09-04';

  it('uses the task due date the trigger already settled', () => {
    // The screen must never name a different day than the duty list does.
    expect(recheckDate({ submitted_on: today, setup_by: '2026-09-30' }, { due_date: '2026-09-09' }, today))
      .toBe('2026-09-09');
  });

  it('falls back to three business days when there is no task', () => {
    expect(recheckDate({ submitted_on: today, setup_by: '2026-09-30' }, null, today)).toBe('2026-09-09');
  });

  it('never points past the bank cutoff', () => {
    expect(recheckDate({ submitted_on: today, setup_by: '2026-09-08' }, null, today)).toBe('2026-09-08');
  });

  it('never points into the past', () => {
    expect(recheckDate({ submitted_on: '2026-08-10', setup_by: '2026-08-25' }, null, today)).toBe(today);
  });

  it('is null when nothing was submitted', () => {
    expect(recheckDate({ submitted_on: null, setup_by: '2026-09-08' }, null, today)).toBeNull();
  });
});

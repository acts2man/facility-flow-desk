import { describe, it, expect, vi } from 'vitest';

// The helpers under test are pure, but the module imports the Supabase-backed
// client at load time — stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import {
  DUE_PAST, DUE_IN_PROGRESS, DUE_NOT_YET,
  shiftDueState, isChaseable, countDueStates, rowState, dueStateDetail,
  rowsToCsv,
} from '@/lib/timesheetsData';

// The real incident, reproduced from production. Two days into the Aug 22 – Sep 4
// pay period the Missing tile read 488 of 504 expected and the office read that
// as 488 timesheets to chase. Verified against the live schedule at the time:
//
//     genuinely past due (Aug 22-23)          56
//     today, shift has not ended yet          39
//     future days, Aug 25 - Sep 4            393
//                                           ----
//     shown as "Missing"                     488
//
// 393 of those were days nobody had worked yet, and 39 more were shifts still
// running. Every one of the 504 rows in that window is the standard live-in:
// 07:00 to 06:59 the NEXT day. That is why service_date can never be the test.
const NOW = Date.parse('2026-08-24T17:46:00Z'); // 10:46 AM Pacific, Aug 24 2026

// A loadPeriod-shaped row, reduced to the fields these helpers read.
// scheduledStart / scheduledEnd carry shift_start / shift_end verbatim.
const liveIn = (serviceDate, over = {}) => ({
  assignmentId: `sa-${serviceDate}`,
  caregiverName: 'Shanice Downer',
  homeName: 'Abounding Peace Elderly Care',
  llcName: 'LLC One',
  workDate: serviceDate,
  // 07:00 PT on the service date -> 06:59 PT the next morning (PDT, UTC-7).
  scheduledStart: `${serviceDate}T14:00:00Z`,
  scheduledEnd: `${nextDay(serviceDate)}T13:59:00Z`,
  statusKey: 'not_submitted',
  statusLabel: 'Not submitted',
  cancelled: false,
  cancelledNote: null,
  tc: null,
  linkState: null,
  ...over,
});
function nextDay(iso) {
  const [Y, M, D] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(Y, M - 1, D + 1));
  return d.toISOString().slice(0, 10);
}

describe('shiftDueState — reads shift_end, never service_date', () => {
  it('a shift whose end has passed is past due', () => {
    expect(shiftDueState(liveIn('2026-08-22'), NOW)).toBe(DUE_PAST);
    expect(shiftDueState(liveIn('2026-08-23'), NOW)).toBe(DUE_PAST);
  });

  // THE bug. A service_date of Aug 24 does not end until Aug 25 at 06:59, and a
  // caregiver cannot sign until the shift ends — so at 10:46 on Aug 24 this
  // shift is three hours into a twenty-four hour day, not late.
  it("today's live-in is in progress, not past due — it ends 6:59 TOMORROW", () => {
    expect(shiftDueState(liveIn('2026-08-24'), NOW)).toBe(DUE_IN_PROGRESS);
  });

  it('a shift that has not started is not due yet', () => {
    expect(shiftDueState(liveIn('2026-08-25'), NOW)).toBe(DUE_NOT_YET);
    expect(shiftDueState(liveIn('2026-09-04'), NOW)).toBe(DUE_NOT_YET);
  });

  // The exact boundary the office reads at 7am. One minute before the end the
  // shift is still hers to finish; at the end it becomes chaseable.
  it('flips at shift_end to the minute, not at midnight', () => {
    const r = liveIn('2026-08-24');
    expect(shiftDueState(r, Date.parse('2026-08-25T13:58:00Z'))).toBe(DUE_IN_PROGRESS);
    expect(shiftDueState(r, Date.parse('2026-08-25T13:59:00Z'))).toBe(DUE_PAST);
  });

  // Split shifts (PR #665 / #666) do not run 07:00–06:59, so "service_date is
  // today" would have called an 8am–5pm shift in progress at 7am, before anyone
  // had arrived. Reading shift_start answers it.
  it('a same-day shift that has not begun yet is not due yet', () => {
    const evening = {
      workDate: '2026-08-24',
      scheduledStart: '2026-08-25T00:00:00Z', // 5:00 PM PT today
      scheduledEnd: '2026-08-25T04:00:00Z',   // 9:00 PM PT today
      tc: null, cancelled: false,
    };
    expect(shiftDueState(evening, NOW)).toBe(DUE_NOT_YET);
  });

  // Never assert a chase off data that is not there. shift_start / shift_end are
  // both NOT NULL in production, so these are guards, not live paths — but
  // guessing "past due" for a shift still running is the phone call this whole
  // fix exists to prevent.
  it('falls back to the work date when shift_end is unreadable, and never guesses past due for today', () => {
    const noEnd = (d) => ({ workDate: d, scheduledStart: null, scheduledEnd: null, tc: null, cancelled: false });
    expect(shiftDueState(noEnd('2026-08-22'), NOW)).toBe(DUE_PAST);
    expect(shiftDueState(noEnd('2026-08-24'), NOW)).toBe(DUE_IN_PROGRESS);
    expect(shiftDueState(noEnd('2026-08-30'), NOW)).toBe(DUE_NOT_YET);
    expect(shiftDueState({}, NOW)).toBe(DUE_NOT_YET);
    expect(shiftDueState(null, NOW)).toBe(DUE_NOT_YET);
  });
});

describe('isChaseable — the one predicate the tile, the tab and the CSV share', () => {
  it('chases only a shift that ended with no timesheet', () => {
    expect(isChaseable(liveIn('2026-08-22'), NOW)).toBe(true);
    expect(isChaseable(liveIn('2026-08-24'), NOW)).toBe(false);
    expect(isChaseable(liveIn('2026-09-04'), NOW)).toBe(false);
  });

  it('never chases a shift that already has a timesheet', () => {
    const submitted = liveIn('2026-08-22', { tc: { id: 'tc-1' }, statusKey: 'submitted', statusLabel: 'Submitted' });
    expect(isChaseable(submitted, NOW)).toBe(false);
  });

  // PR #656 stays. A cancelled shift is not work anyone owes, whatever the clock
  // says about it.
  it('never chases a cancelled shift, even one that ended days ago', () => {
    expect(isChaseable(liveIn('2026-08-22', { cancelled: true }), NOW)).toBe(false);
  });
});

describe('countDueStates — the tiles close, and say where the rest went', () => {
  // The production shape, rebuilt: 504 expected live-in shifts over Aug 22 – Sep 4,
  // 16 submitted, split 56 / 39 / 393 the way the office saw it.
  const period = () => {
    const rows = [];
    const perDay = 36;
    for (let d = 22; d <= 31; d++) rows.push(...Array.from({ length: perDay }, (_, i) => liveIn(`2026-08-${d}`, { assignmentId: `a-8-${d}-${i}` })));
    for (let d = 1; d <= 4; d++) rows.push(...Array.from({ length: perDay }, (_, i) => liveIn(`2026-09-0${d}`, { assignmentId: `a-9-${d}-${i}` })));
    return rows;
  };

  it('splits the owed rows three ways and the three sum to the total owed', () => {
    const rows = period();
    expect(rows).toHaveLength(504);
    const c = countDueStates(rows, NOW);
    expect(c.pastDue + c.inProgress + c.notDueYet).toBe(c.owed);
    expect(c.owed).toBe(504);
    // Aug 22 and Aug 23 have ended (2 x 36); Aug 24 is running (36); the rest are future.
    expect(c.pastDue).toBe(72);
    expect(c.inProgress).toBe(36);
    expect(c.notDueYet).toBe(396);
  });

  it('a submitted timesheet leaves the owed set entirely', () => {
    const rows = period();
    rows[0].tc = { id: 'tc-1' };
    const c = countDueStates(rows, NOW);
    expect(c.owed).toBe(503);
    expect(c.pastDue).toBe(71);
  });

  // The other half of PR #656: a cancelled shift with no card is not owed and is
  // not counted here either, so the two exclusions compose instead of colliding.
  it('excludes the cancelled phantom from every bucket', () => {
    const rows = period();
    rows[0].cancelled = true;
    const c = countDueStates(rows, NOW);
    expect(c.owed).toBe(503);
    expect(c.pastDue).toBe(71);
  });

  // A closing period has no unfinished shifts, so Past due must equal exactly
  // what Missing showed before this change — the fix moves nothing that has
  // already happened.
  it('changes nothing once every day in the period has ended', () => {
    const closed = [];
    for (let d = 8; d <= 21; d++) closed.push(liveIn(`2026-08-${String(d).padStart(2, '0')}`));
    const c = countDueStates(closed, NOW);
    expect(c.pastDue).toBe(closed.length);
    expect(c.inProgress).toBe(0);
    expect(c.notDueYet).toBe(0);
  });
});

describe('rowState — one label for the badge, the drawer and the spreadsheet', () => {
  it('says what the shift IS, not that a document is absent', () => {
    expect(rowState(liveIn('2026-08-22'), NOW).label).toBe('Past due');
    expect(rowState(liveIn('2026-08-24'), NOW).label).toBe('In progress');
    expect(rowState(liveIn('2026-09-04'), NOW).label).toBe('Not due yet');
  });

  it('keeps the timecard status once a timesheet exists', () => {
    const r = liveIn('2026-08-22', { tc: { id: 'tc-1' }, statusKey: 'submitted', statusLabel: 'Submitted' });
    expect(rowState(r, NOW)).toEqual({ key: 'submitted', label: 'Submitted' });
  });

  it('still reports the cancelled phantom as owing nothing', () => {
    const r = liveIn('2026-08-22', { cancelled: true });
    expect(rowState(r, NOW).label).toBe('Cancelled — no timesheet owed');
  });

  // "In progress" is only useful if a reader can check it, and the answer to
  // "why isn't this late?" is the end time.
  it('names the moment the state is about', () => {
    expect(dueStateDetail(liveIn('2026-08-24'), NOW)).toMatch(/^Ends Aug 25, 6:59 AM$/);
    expect(dueStateDetail(liveIn('2026-08-30'), NOW)).toMatch(/^Starts Aug 30, 7:00 AM$/);
  });
});

describe('rowsToCsv — a spreadsheet tallies to the same number as the screen', () => {
  // A real parser, not split(','): cells are RFC4180-quoted and several of them
  // legitimately contain commas ("Aug 22, 2026"), so a naive split silently
  // shifts every column after the first date and the assertions below would be
  // reading the wrong field.
  const parse = (csv) => csv.split('\n').map((line) => {
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else { quoted = false; }
        } else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    return cells;
  });

  it('never exports a shift that has not happened as "Not submitted"', () => {
    const csv = rowsToCsv([liveIn('2026-09-04')], { now: NOW });
    const [header, row] = parse(csv);
    const status = row[header.indexOf('Status')];
    expect(status).toBe('Not due yet');
    expect(csv).not.toContain('Not submitted');
  });

  it('carries the due state in its own column, for every non-cancelled row', () => {
    const rows = [
      liveIn('2026-08-22'),
      liveIn('2026-08-24'),
      liveIn('2026-09-04'),
      liveIn('2026-08-22', { tc: { id: 'tc-1' }, statusKey: 'submitted', statusLabel: 'Submitted' }),
    ];
    const lines = parse(rowsToCsv(rows, { now: NOW }));
    const col = lines[0].indexOf('Due state');
    expect(col).toBeGreaterThan(-1);
    expect(lines.slice(1).map(l => l[col])).toEqual(['Past due', 'In progress', 'Not due yet', 'Past due']);
  });

  it('leaves the due state blank on a cancelled shift, which owes nothing either way', () => {
    const lines = parse(rowsToCsv([liveIn('2026-08-22', { cancelled: true })], { now: NOW }));
    const col = lines[0].indexOf('Due state');
    expect(lines[1][col]).toBe('');
    expect(lines[1][lines[0].indexOf('Status')]).toBe('Cancelled — no timesheet owed');
  });

  // Tallying the Status column off the spreadsheet has to land on the SAME
  // Past due figure the screen shows, or the CSV re-creates the exact phantom
  // the screen just stopped reporting.
  it('the Status column tallies to the screen’s Past due count', () => {
    const rows = [
      liveIn('2026-08-22'), liveIn('2026-08-23'),
      liveIn('2026-08-24'),
      liveIn('2026-08-26'), liveIn('2026-09-04'),
      liveIn('2026-08-22', { cancelled: true }),
    ];
    const lines = parse(rowsToCsv(rows, { now: NOW }));
    const col = lines[0].indexOf('Status');
    const tallied = lines.slice(1).filter(l => l[col] === 'Past due').length;
    expect(tallied).toBe(countDueStates(rows, NOW).pastDue);
    expect(tallied).toBe(2);
  });
});

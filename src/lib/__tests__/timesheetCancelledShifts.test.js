import { describe, it, expect, vi } from 'vitest';

// The helpers under test are pure, but the module imports the Supabase-backed
// client at load time — stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import { isCancelledShift, isPhantomOutstanding, rowsToCsv } from '@/lib/timesheetsData';

// The real incident: a caregiver was texted and told she was missing four days at
// #15 Abounding Peace Elderly Care. Every one of those shifts had been CANCELLED
// — closed duplicates from days she was double-scheduled and submitted from the
// other home. She owed nothing, and reissuing links for those days could have
// paid her twice for days already paid. /timesheets never read
// schedule_assignment.status, so it inferred "missing" from the absence of a
// timecard and counted all of them.
const CANCEL_NOTE =
  'Cancelled Aug 12 2026 by owner decision. Caregiver was double-scheduled this day and '
  + 'submitted from the other home; a caregiver is paid one day rate for the day, so this '
  + 'duplicate shift is closed and will not be chased or paid.';

// A loadPeriod-shaped row, reduced to the fields these helpers read.
const row = (over = {}) => ({
  assignmentId: 'sa-1',
  caregiverName: 'Shanice Downer',
  homeName: 'Abounding Peace Elderly Care',
  llcName: 'LLC One',
  workDate: '2026-07-28',
  statusLabel: 'Not submitted',
  statusKey: 'not_submitted',
  cancelled: false,
  cancelledNote: null,
  tc: null,
  linkState: null,
  ...over,
});

describe('isCancelledShift — reads the recorded status, never infers it', () => {
  it('reads the spelling production actually holds', () => {
    expect(isCancelledShift({ status: 'cancelled' })).toBe(true);
  });

  // Production holds only 'cancelled' (8 rows against 15,103 'scheduled'), but
  // mis-reading a spelling costs a caregiver being chased for a day she does not
  // owe, so both are accepted and casing/padding is normalised.
  it('accepts the single-l spelling and tolerates casing and padding', () => {
    expect(isCancelledShift({ status: 'canceled' })).toBe(true);
    expect(isCancelledShift({ status: ' Cancelled ' })).toBe(true);
    expect(isCancelledShift('CANCELLED')).toBe(true);
  });

  it('treats a live shift as not cancelled', () => {
    expect(isCancelledShift({ status: 'scheduled' })).toBe(false);
  });

  // Unknown must never be asserted as closed: a loader that did not fetch the
  // shift knows nothing about it, and guessing "cancelled" would silently drop a
  // real shift off the chase list.
  it('never reports cancelled for a missing or unreadable status', () => {
    expect(isCancelledShift(null)).toBe(false);
    expect(isCancelledShift(undefined)).toBe(false);
    expect(isCancelledShift({})).toBe(false);
    expect(isCancelledShift({ status: null })).toBe(false);
  });
});

describe('isPhantomOutstanding — the only thing removed from the counts', () => {
  it('a cancelled shift with no timecard is the phantom', () => {
    expect(isPhantomOutstanding(row({ cancelled: true }))).toBe(true);
  });

  // The load-bearing case: if a caregiver DID submit against a shift that was
  // later cancelled, that timecard is real and still has to pay. It must stay in
  // the counts and stay on screen.
  it('a cancelled shift that carries a timecard is NOT a phantom', () => {
    expect(isPhantomOutstanding(row({ cancelled: true, tc: { id: 'tc-1' } }))).toBe(false);
  });

  it('an ordinary missing shift is untouched — a caregiver with no cancelled shifts sees no change', () => {
    expect(isPhantomOutstanding(row())).toBe(false);
    expect(isPhantomOutstanding(row({ tc: { id: 'tc-2' } }))).toBe(false);
  });
});

// The screen and the spreadsheet must agree. Anyone tallying the Status column
// off the CSV has to land on the same Missing figure the tiles show, or the
// export re-creates the exact phantom the screen just stopped reporting.
describe('rowsToCsv — the export matches the on-screen counts', () => {
  // Split one CSV line into cells, honouring quoting — the cancellation note
  // contains commas, so a naive split on ',' would shift every later column.
  const parseLine = (line) => {
    const out = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
        } else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  // A fixed instant well after the fixture's 2026-07-28 work date. The export now
  // labels a row by whether the shift has HAPPENED as well as by its timecard, so
  // it is pinned here rather than left to read the wall clock on the day the
  // suite happens to run.
  const NOW = Date.parse('2026-08-24T17:46:00Z'); // 10:46 AM Pacific
  const header = () => parseLine(rowsToCsv([], { now: NOW }).split('\n')[0]);
  const at = (r, name) => {
    const i = header().indexOf(name);
    expect(i, `column "${name}" is present in the export`).toBeGreaterThan(-1);
    return parseLine(rowsToCsv([r], { now: NOW }).split('\n')[1])[i];
  };

  it('exports a cancelled shift with no card as cancelled, never as "Not submitted"', () => {
    const r = row({ cancelled: true, cancelledNote: CANCEL_NOTE });
    expect(at(r, 'Status')).toBe('Cancelled — no timesheet owed');
    expect(at(r, 'Status')).not.toBe('Not submitted');
  });

  it('carries the shift status and the note that says who closed it and why', () => {
    const r = row({ cancelled: true, cancelledNote: CANCEL_NOTE });
    expect(at(r, 'Shift cancelled')).toBe('YES');
    expect(at(r, 'Cancellation note')).toBe(CANCEL_NOTE);
  });

  // Was: 'leaves a genuinely missing shift reading "Not submitted"'. The shift is
  // still genuinely outstanding and still on the chase list — what changed is
  // that the export now says WHY it is outstanding, in the same words the screen
  // uses. "Not submitted" was true of 488 rows in the Aug 22 – Sep 4 period and
  // chaseable for 56 of them; "Past due" is true of exactly the chaseable ones.
  it('exports a genuinely outstanding shift as "Past due", and not as cancelled', () => {
    const r = row();  // work date 2026-07-28 — long ended by NOW
    expect(at(r, 'Status')).toBe('Past due');
    expect(at(r, 'Due state')).toBe('Past due');
    expect(at(r, 'Shift cancelled')).toBe('');
    expect(at(r, 'Cancellation note')).toBe('');
  });

  it('keeps the real status on a cancelled shift that was actually submitted', () => {
    const r = row({
      cancelled: true, cancelledNote: CANCEL_NOTE,
      tc: { id: 'tc-1' }, statusKey: 'submitted', statusLabel: 'Submitted',
    });
    expect(at(r, 'Status')).toBe('Submitted');
    expect(at(r, 'Shift cancelled')).toBe('YES');
  });
});

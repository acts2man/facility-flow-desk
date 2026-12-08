import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';

// The module imports the Supabase-backed client at load time; the helpers under test are pure.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import { pairTimecardsToShifts, isChaseable } from '@/lib/timesheetsData';
import { isCancelledShift } from '@/lib/shiftStatus';

// ─────────────────────────────────────────────────────────────────────────────
// Past-due tasks for overseers: does the DATABASE list match the SCREEN's Past due tab?
//
// The database side is public.pay_period_outstanding_shifts (reused by
// generate_past_due_timesheet_tasks). The screen side is loadPeriod's pass 2 + isChaseable
// (src/lib/timesheetsData.js), run here through the REAL functions on the SAME rows.
//
// This file does nothing unless PAST_DUE_COMPARE_FILE points at the json written by
// supabase/tests/past_due_timesheet_tasks/03_export_for_screen_compare.sql. With
// PAST_DUE_COMPARE_MODE=fixture it also asserts the differences are exactly the documented
// ones; on any other data it only prints them (every difference, with its cause).
// ─────────────────────────────────────────────────────────────────────────────
const FILE = process.env.PAST_DUE_COMPARE_FILE;
const FIXTURE = process.env.PAST_DUE_COMPARE_MODE === 'fixture';

// What loadPeriod builds for one shift row that no timecard answers (pass 2), reduced to what isChaseable reads.
const screenRow = (shift, pair) => ({
  tc: pair?.tc || null,
  cancelled: isCancelledShift(shift),
  scheduledStart: shift.shift_start,
  scheduledEnd: shift.shift_end,
  workDate: shift.service_date,
});

function compare(doc) {
  const now = doc.now_ms;
  const shiftsById = new Map(doc.shifts.map((s) => [s.id, s]));
  // The screen loads ONE period at a time: its shifts by service_date, its timecards by work_date.
  const screenIds = new Set();
  for (const p of doc.periods) {
    const shifts = doc.shifts.filter((s) => s.service_date >= p.start && s.service_date <= p.end);
    const cards = doc.timecards.filter((t) => t.work_date >= p.start && t.work_date <= p.end);
    const pairs = pairTimecardsToShifts(shifts, cards);
    for (const s of shifts) {
      if (isChaseable(screenRow(s, pairs.get(s.id)), now)) screenIds.add(s.id);
    }
  }
  const out = [];
  for (const o of doc.overseers) {
    const homes = new Set(o.homes);
    const db = new Set(o.db_ids);
    const screen = new Set([...screenIds].filter((id) => homes.has(shiftsById.get(id).facility_id)));
    const onlyDb = [...db].filter((id) => !screen.has(id));
    const onlyScreen = [...screen].filter((id) => !db.has(id));
    out.push({ email: o.email, db: db.size, screen: screen.size, onlyDb, onlyScreen });
  }
  return { out, shiftsById };
}

// Why a shift is on one list only. Reasons are read off the rows, never guessed from the answer.
function why(id, side, doc, shiftsById) {
  const s = shiftsById.get(id);
  if (side === 'onlyScreen') {
    if (!s.staff_id) return 'the shift has no caregiver: the database skips it, the screen lists it as "(unassigned)"';
    const other = doc.timecards.find((t) => t.staff_id === s.staff_id && t.work_date === s.service_date && !t.schedule_assignment_id && t.facility_id !== s.facility_id);
    if (other) return 'a time report exists for this caregiver and day at ANOTHER home: the database counts the shift as covered, the screen needs the same home';
    return 'other';
  }
  const raw = typeof s.status === 'string' ? s.status.trim().toLowerCase() : '';
  if (raw === 'canceled') return 'status is spelled "canceled": the screen treats it as cancelled, the database only knows "cancelled"';
  const linked = doc.timecards.find((t) => t.schedule_assignment_id === id);
  if (linked) return 'a time report names this shift by id but is for another caregiver or day: the screen counts it as covering, the database needs the same caregiver and day';
  return 'other';
}

describe.skipIf(!FILE)('overseer past-due list vs the Past due tab', () => {
  const doc = FILE ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;

  it('prints every difference', () => {
    const { out, shiftsById } = compare(doc);
    const lines = [];
    for (const r of out) {
      lines.push(`${r.email}: database ${r.db}, screen ${r.screen}`);
      for (const id of r.onlyDb) lines.push(`   database only  ${id}  ${why(id, 'onlyDb', doc, shiftsById)}`);
      for (const id of r.onlyScreen) lines.push(`   screen only    ${id}  ${why(id, 'onlyScreen', doc, shiftsById)}`);
    }
    console.log('\n' + lines.join('\n') + '\n');
    if (process.env.PAST_DUE_COMPARE_REPORT) fs.writeFileSync(process.env.PAST_DUE_COMPARE_REPORT, lines.join('\n') + '\n');
    expect(out.length).toBeGreaterThan(0);
  });

  it.skipIf(!FIXTURE)('fixture: the differences are exactly the four documented rule gaps, and everything else agrees', () => {
    const { out, shiftsById } = compare(doc);
    const byEmail = Object.fromEntries(out.map((r) => [r.email, r]));
    // The overseers with plain data agree completely.
    for (const e of ['kristine@example.com', 'diana@example.com', 'jackee@example.com', 'lyenna@example.com']) {
      expect(byEmail[e].onlyDb, e).toEqual([]);
      expect(byEmail[e].onlyScreen, e).toEqual([]);
    }
    const edgar = byEmail['edgar@example.com'];
    expect(edgar.onlyDb.sort()).toEqual(['d0000000-0000-0000-0000-000000000011', 'd0000000-0000-0000-0000-000000000015']);
    expect(edgar.onlyScreen.sort()).toEqual(['d0000000-0000-0000-0000-000000000013', 'd0000000-0000-0000-0000-000000000014']);
    expect(why('d0000000-0000-0000-0000-000000000011', 'onlyDb', doc, shiftsById)).toMatch(/canceled/);
    expect(why('d0000000-0000-0000-0000-000000000015', 'onlyDb', doc, shiftsById)).toMatch(/names this shift by id/);
    expect(why('d0000000-0000-0000-0000-000000000013', 'onlyScreen', doc, shiftsById)).toMatch(/ANOTHER home/);
    expect(why('d0000000-0000-0000-0000-000000000014', 'onlyScreen', doc, shiftsById)).toMatch(/no caregiver/);
    // The case both agree on is on both lists.
    expect(edgar.db).toBe(3);
    expect(edgar.screen).toBe(3);
  });
});

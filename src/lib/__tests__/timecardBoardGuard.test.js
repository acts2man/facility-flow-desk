// ============================================================================
// A lead must not be able to approve a time report from someone who was not on
// the board for that shift.
// ============================================================================
// THE INCIDENT (2026-08-31, shift c4aed31c-0b2f-4856-85a1-707eae7c4a73).
// The shift at #29 Legacy Lane Senior Living II was created for Deaja Colline
// Malcolm, swapped to Shanice Downer, and the link emailed to Shanice on 08/30.
// On 08/31 at 10:58 it was swapped BACK to Deaja. Shanice submitted on 09/01
// with her stale link and a lead approved it — an approved, locked timecard on
// the wrong home and the wrong LLC. Legacy Senior Living would have paid
// Shanice for a day she spent at #15 Abounding Peace.
//
// The fixture below IS that day: the board has Deaja at #29 and Shanice at #15.
//
// ⚠️ THE CASE THIS SUITE EXISTS TO PIN DOWN. Shanice was on the board that day —
// somewhere else. So "on the board somewhere else" cannot be treated as ordinary
// coverage and waved through, or this guard approves the exact card it was built
// to stop. Both mismatch kinds block; only the wording differs. See the block of
// tests named "the decision: a coverage shift is not a free pass".
// ============================================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  BOARD_MATCH, BOARD_OTHER_HOME, BOARD_NO_BOARD, BOARD_UNKNOWN,
  buildBoardIndex, classifyBoardMatch, boardCheckFor, boardChipLabel, fmtBoardDate,
} from '@/lib/timecardBoardGuard';

const SHANICE = 'staff-shanice';
const DEAJA = 'staff-deaja';
const ASENA = 'staff-asena';
const H29 = 'fac-29';
const H15 = 'fac-15';
const H25 = 'fac-25';
const DAY = '2026-08-31';

const NAMES = {
  staffName: (id) => ({
    [SHANICE]: 'Shanice Downer',
    [DEAJA]: 'Deaja Colline Malcolm',
    [ASENA]: 'Asena Motubula',
  }[id] || null),
  homeName: (id) => ({
    [H29]: '#29 Legacy Lane Senior Living II',
    [H15]: '#15 Abounding Peace Elderly Care',
    [H25]: '#25 Sacramento Senior Living',
  }[id] || null),
};

// The board as it stood on 08/31 after the 10:58 swap-back.
const BOARD = [
  { id: 'sa-29', staff_id: DEAJA, facility_id: H29, service_date: DAY, status: 'scheduled' },
  { id: 'sa-15', staff_id: SHANICE, facility_id: H15, service_date: DAY, status: 'scheduled' },
];
const index = buildBoardIndex(BOARD);

const card = (staffId, facilityId, extra = {}) => ({
  id: 'tc', staff_id: staffId, facility_id: facilityId, work_date: DAY, status: 'pending', ...extra,
});
const check = (staffId, facilityId, extra) => boardCheckFor(card(staffId, facilityId, extra), index, NAMES);

describe('the submitter is on the board for that shift', () => {
  it('approves, with no friction and nothing to read', () => {
    const r = check(DEAJA, H29);
    expect(r.kind).toBe(BOARD_MATCH);
    expect(r.blocked).toBe(false);
    expect(r.message).toBeNull();
  });

  it('is the overwhelming majority case, so it costs one index lookup', () => {
    expect(classifyBoardMatch({ staffId: SHANICE, facilityId: H15, workDate: DAY }, index)).toBe(BOARD_MATCH);
  });

  it('a CANCELLED board row still counts as placement', () => {
    // A caregiver who submitted against a shift that was later cancelled has a
    // real timecard that still has to pay. Dropping cancelled rows from the
    // index would invent a brand-new class of blocked card.
    const withCancelled = buildBoardIndex([
      { id: 'sa-x', staff_id: ASENA, facility_id: H25, service_date: DAY, status: 'cancelled' },
    ]);
    expect(classifyBoardMatch({ staffId: ASENA, facilityId: H25, workDate: DAY }, withCancelled))
      .toBe(BOARD_MATCH);
  });
});

describe('the decision: a coverage shift is not a free pass', () => {
  it('ON THE BOARD SOMEWHERE ELSE blocks — this is the incident itself', () => {
    const r = check(SHANICE, H29);
    expect(r.kind).toBe(BOARD_OTHER_HOME);
    expect(r.blocked).toBe(true);
  });

  it('…and says who submitted, who the board has there, the home by name, and the date', () => {
    const m = check(SHANICE, H29).message;
    expect(m).toContain('Shanice Downer');
    expect(m).toContain('Deaja Colline Malcolm');
    expect(m).toContain('#29 Legacy Lane Senior Living II');
    expect(m).toContain('Aug 31, 2026');
  });

  it('…names the home the board DOES have them at, and the money at stake', () => {
    const m = check(SHANICE, H29).message;
    expect(m).toContain('is on the board at #15 Abounding Peace Elderly Care that day');
    expect(m).toContain("wrong home's LLC");
  });

  it('ON THE BOARD NOWHERE blocks too, but reads differently', () => {
    const r = check(ASENA, H25);
    expect(r.kind).toBe(BOARD_NO_BOARD);
    expect(r.blocked).toBe(true);
    expect(r.message).toContain('is not on the board at any home that day');
    // …and it must NOT claim they are somewhere else, which is the false alarm
    // check_orphaned_timesheet_links produced by matching on facility.
    expect(r.message).not.toContain('is on the board at #');
  });

  it('the two kinds are distinguishable by more than the prose', () => {
    expect(check(SHANICE, H29).kind).not.toBe(check(ASENA, H25).kind);
    expect(boardChipLabel(BOARD_OTHER_HOME)).toBe('Scheduled at another home');
    expect(boardChipLabel(BOARD_NO_BOARD)).toBe('Not on the board');
    expect(boardChipLabel(BOARD_MATCH)).toBeNull();
  });

  it('both offer the same two real resolutions', () => {
    for (const m of [check(SHANICE, H29).message, check(ASENA, H25).message]) {
      expect(m).toContain('Fix the schedule board if');
      expect(m).toContain('then approve.');
      expect(m).toContain('Reject this timecard if they did not work it.');
    }
  });

  it('says so plainly when the board has nobody at the filed home', () => {
    expect(check(ASENA, H25).message).toContain('The board has nobody at that home that day.');
  });
});

describe('what the guard refuses to judge', () => {
  it('an ALREADY-APPROVED card is never flagged — the guard is about the transition', () => {
    // 52 already-settled rows in production would not pass this rule. None of
    // them is touched, so warning about them on screen would be noise nobody
    // can act on.
    expect(check(SHANICE, H29, { status: 'approved' })).toEqual({
      kind: BOARD_UNKNOWN, blocked: false, message: null,
    });
  });

  it('an ALREADY-PAID card is never flagged either', () => {
    expect(check(SHANICE, H29, { status: 'paid' }).blocked).toBe(false);
  });

  it('a REJECTED card is still checked — it can be corrected and approved later', () => {
    expect(check(SHANICE, H29, { status: 'rejected' }).blocked).toBe(true);
  });

  it('a card missing a caregiver, a home or a date is unknown, never blocked', () => {
    expect(boardCheckFor(card(null, H29), index, NAMES).kind).toBe(BOARD_UNKNOWN);
    expect(boardCheckFor(card(SHANICE, null), index, NAMES).blocked).toBe(false);
    expect(boardCheckFor(card(SHANICE, H29, { work_date: null }), index, NAMES).blocked).toBe(false);
    expect(boardCheckFor(null, index, NAMES).blocked).toBe(false);
  });

  it('an UNFILLED board slot belongs to nobody', () => {
    const openSlot = buildBoardIndex([{ id: 'sa-open', staff_id: null, facility_id: H25, service_date: DAY }]);
    expect(classifyBoardMatch({ staffId: ASENA, facilityId: H25, workDate: DAY }, openSlot))
      .toBe(BOARD_NO_BOARD);
  });
});

describe('fmtBoardDate matches how the app writes a date', () => {
  it('renders a plain YYYY-MM-DD the way fmtDate does', () => {
    expect(fmtBoardDate('2026-08-31')).toBe('Aug 31, 2026');
    expect(fmtBoardDate('2026-09-01')).toBe('Sep 1, 2026');   // no leading zero
    expect(fmtBoardDate('2026-01-05')).toBe('Jan 5, 2026');
  });
  it('never invents a date it does not have', () => {
    expect(fmtBoardDate(null)).toBe('');
    expect(fmtBoardDate('not-a-date')).toBe('not-a-date');
  });
});

// ── The database is the authority; this module only echoes it ───────────────
// The suite has no Postgres, so these are structural assertions over the
// migration text. Each one names the defect it prevents.
const MIGRATION = fs.readFileSync(
  path.join(process.cwd(), 'supabase/migrations/20260905140000_timecard_approval_requires_board.sql'),
  'utf8',
);
// Comments in this repo quote old buggy code and name tables the change leaves
// alone, so a "must not appear" assertion has to be about the CODE.
const code = MIGRATION.replace(/^\s*--.*$/gm, '');

describe('the guard is enforced in the database, where it cannot be bypassed', () => {
  it('is a trigger on timecard, not a check inside a screen', () => {
    // Both screens approve with a plain PostgREST UPDATE (setTimecardStatus /
    // bulkSetStatus). There is no approval RPC to put a check inside.
    expect(code).toContain('BEFORE UPDATE ON public.timecard');
    expect(code).toContain('BEFORE INSERT ON public.timecard');
    expect(code).toContain('EXECUTE FUNCTION public.tg_timecard_approval_requires_board()');
  });

  it('fires ONLY on a transition INTO approved', () => {
    expect(code).toMatch(/WHEN \(\s*NEW\.status = 'approved'/);
    // An INSERT that lands straight on 'approved' is a transition too.
    expect(code).toMatch(/WHEN \(NEW\.status = 'approved'\)/);
  });

  it('leaves an ALREADY-APPROVED row completely alone', () => {
    // 483 rows are approved today. Editing one must not re-validate it against
    // a rule invented afterwards.
    expect(code).toContain("OLD.status IS DISTINCT FROM 'approved'");
  });

  it('leaves a PAID row alone, so a voided payment can always unwind', () => {
    // void_contractor_payment() and void_disbursement_payment() put settled
    // cards back 'paid' -> 'approved'. Blocking that would strand money that
    // has already moved.
    expect(code).toContain("OLD.status IS DISTINCT FROM 'paid'");
  });

  it('touches not one existing row — no backfill, no revalidation, no schema change', () => {
    expect(code).not.toMatch(/^\s*UPDATE\s+/im);
    expect(code).not.toMatch(/^\s*DELETE\s+FROM/im);
    expect(code).not.toMatch(/ALTER TABLE/i);
    expect(code).not.toMatch(/ADD COLUMN/i);
  });

  it('asks the same three-way question this module asks', () => {
    expect(code).toContain("THEN 'match'");
    expect(code).toContain("THEN 'other_home'");
    expect(code).toContain("ELSE 'no_board'");
  });

  it('counts a cancelled shift as placement, exactly as buildBoardIndex does', () => {
    // If the SQL ever started filtering schedule_assignment.status, a card
    // submitted against a later-cancelled shift would become unapprovable in
    // the database while the screen still said it was fine.
    const fn = code.slice(code.indexOf('FUNCTION public.timecard_board_match'),
      code.indexOf('FUNCTION public.timecard_board_block_message'));
    expect(fn).not.toMatch(/sa\.status/);
  });

  it('matches on staff + home + date, and falls back to staff + date', () => {
    const fn = code.slice(code.indexOf('FUNCTION public.timecard_board_match'),
      code.indexOf('FUNCTION public.timecard_board_block_message'));
    expect(fn).toContain('sa.facility_id  = p_facility_id');
    expect(fn.match(/sa\.staff_id     = p_staff_id/g)).toHaveLength(2);
  });
});

describe('the screen says exactly what the database will say', () => {
  // A warning that does not match the refusal is worse than no warning: the
  // reviewer reads one sentence, presses the button, and gets a different one.
  const sqlText = MIGRATION.replace(/''/g, "'");
  const fragments = [
    ' is not on the schedule board for ',
    'The board has nobody at that home that day. ',
    ' at that home that day. ',
    ' is on the board at ',
    "so approving this would pay them from the wrong home's LLC. ",
    ' is not on the board at any home that day. ',
    'Fix the schedule board if ',
    ' really worked ',
    ' that day, then approve. ',
    'Reject this timecard if they did not work it.',
  ];

  it.each(fragments)('the migration carries the fragment %j verbatim', (fragment) => {
    expect(sqlText).toContain(fragment);
  });

  it('and every fragment is one this module actually emits', () => {
    const both = check(SHANICE, H29).message + ' ' + check(ASENA, H25).message;
    fragments.forEach((f) => expect(both).toContain(f.trimEnd()));
  });

  it('formats the date the same way on both sides', () => {
    expect(MIGRATION).toContain("to_char(p_work_date, 'FMMon FMDD, YYYY')");
  });

  it('names the home from facility.name, the column that carries the #NN prefix', () => {
    // CLAUDE.md §3.8 strips '#NN' from PDFs and anything a payer sees. This is
    // an internal message on a screen where the office names homes by number.
    expect(code).toContain('SELECT f.name INTO v_home FROM public.facility f');
    expect(check(SHANICE, H29).message).toContain('#29 ');
  });
});

// ── The screens must WITHHOLD Approve, not merely warn ──────────────────────
// The suite runs in a node environment, so these components cannot be rendered
// here. They are structural assertions over the source: each one names the way
// the block could be reintroduced silently.
const src = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const VIEW = src('src/components/timesheets/timesheetView.jsx');
const TIMESHEETS = src('src/pages/Timesheets.jsx');
const APPROVAL = src('src/pages/TimecardApproval.jsx');

describe('the block reaches the reviewer before the click', () => {
  it('is a first-class attention flag, red, reading the boolean the loaders set', () => {
    expect(VIEW).toContain("key: 'board_mismatch'");
    expect(VIEW).toMatch(/key: 'board_mismatch'.*tone: 'red'.*sev: 2.*a\.boardMismatch/);
    // First in ATTENTION_FLAGS, which orders the chips: it is the only flag
    // that blocks rather than warns.
    expect(VIEW.indexOf("key: 'board_mismatch'"))
      .toBeLessThan(VIEW.indexOf("key: 'break_implausible'"));
  });

  it('renders the whole message, not just a chip', () => {
    expect(VIEW).toContain('export function BoardBlockNotice');
    expect(VIEW).toContain('{boardCheck.message}');
  });

  it('withholds Approve on every screen that has one', () => {
    // The preview drawer, the /timesheets grid and attention cards, and the
    // Timecard Approval queue. A screen that kept its button enabled would turn
    // a considered refusal into a mystery toast.
    expect(VIEW).toContain('disabled={boardBlocked}');
    expect(TIMESHEETS).toContain('disabled={boardBlocked}');
    expect(APPROVAL).toContain('disabled={busy || boardBlocked}');
  });

  it('keeps REJECT available — it is one of the two resolutions offered', () => {
    // Reject must never be disabled alongside Approve: the message tells the
    // reviewer to reject the card if the submitter did not work that home.
    expect(VIEW).not.toMatch(/onReject\(tcId\)[^>]*disabled=\{boardBlocked/);
    expect(APPROVAL).not.toMatch(/openRejectFor\(row\.id\)[^>]*boardBlocked/);
  });

  it('drops a blocked row out of "Approve selected"', () => {
    // A bulk approve is exactly where a wrong-home card gets waved through, and
    // one refused row would otherwise fail the batch with a message about a
    // caregiver the reviewer never consciously picked.
    expect(TIMESHEETS).toMatch(/approvableId = \(r\) => \([\s\S]*!r\.boardCheck\?\.blocked/);
  });

  it('latches again in the handler, for a row the screen loaded before the swap', () => {
    expect(TIMESHEETS).toContain("if (status === 'approved') {");
    expect(APPROVAL).toContain('if (row?.boardCheck?.blocked) {');
  });
});

// ============================================================================
// "Was this person actually on the board for that shift?" — the screen-side
// twin of the database approval guard.
// ============================================================================
// THE INCIDENT (2026-08-31). The shift at #29 Legacy Lane Senior Living II was
// created for Deaja Colline Malcolm, swapped to Shanice Downer, and the
// timesheet link was emailed to Shanice on 08/30. On 08/31 at 10:58 it was
// swapped BACK to Deaja. Shanice submitted on 09/01 with her stale link and a
// lead approved it — an approved, locked timecard on the wrong home and the
// wrong LLC. Nothing on the approval screen suggested anything was wrong: the
// reviewer saw a name, a date and hours.
//
// The rule is enforced in Postgres, where it cannot be bypassed — see
// supabase/migrations/20260905140000_timecard_approval_requires_board.sql. This
// module exists so the SCREEN says the same thing BEFORE the reviewer clicks
// Approve, rather than turning a considered refusal into a mystery toast.
// It is a pure module over rows the timesheets loaders already fetch: no
// queries, no writes, and one RPC per row is exactly what it avoids.
//
// ⚠️ THE MESSAGE TEXT HERE AND IN THE MIGRATION MUST STAY IDENTICAL. Tests in
// src/lib/__tests__/timecardBoardGuard.test.js assert the wording against the
// migration file for that reason.
//
// ── THE ONE REAL DECISION: COVERAGE SHIFTS ──────────────────────────────────
// A caregiver covering a home they were not scheduled at is normal here, and
// treating that as a mismatch has already caused a false alarm once
// (check_orphaned_timesheet_links matched on facility_id and read every
// coverage shift as a lost submission). So the two failure modes are kept
// SEPARATE, because they are genuinely different situations:
//
//   OTHER_HOME  the board has this caregiver that day, at a different home
//   NO_BOARD    the board has no shift for this caregiver at any home that day
//
// BOTH BLOCK. Not because coverage is suspicious, but because the incident
// itself was an OTHER_HOME: Shanice was on the board on 08/31 — at #15
// Abounding Peace. A rule that waved through "on the board somewhere else"
// would approve the very card this guard exists to stop, and would have gone
// on approving it (the same pair repeats on 07/28, 07/29, 07/30, 08/04, 08/05
// and 08/06, all already paid).
//
// What differs is the WORDING, because the reviewer's next move differs: an
// OTHER_HOME names the home the board has them at (nearly always a swap nobody
// recorded); a NO_BOARD says plainly that the board has nothing for them that
// day. Both offer the same two resolutions, and both are real: fix the board
// if they truly worked that home, or reject the card if they did not. Fixing
// the board is not a workaround — the board is what the payout preview and the
// LLC attribution read, so a coverage shift missing from it is already
// mis-stated everywhere else.
// ============================================================================

export const BOARD_MATCH = 'match';
export const BOARD_OTHER_HOME = 'other_home';
export const BOARD_NO_BOARD = 'no_board';
// Not enough of a card to ask the question (no caregiver, no home, or no date).
// Never blocks: a guard cannot refuse on a fact it does not have.
export const BOARD_UNKNOWN = 'unknown';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "2026-08-31" -> "Aug 31, 2026". Deliberately hand-rolled rather than reusing
// fmtDate from timesheetsData: this module must not import that one (it imports
// this), and the format has to match to_char(d, 'FMMon FMDD, YYYY') in the
// migration character for character.
export function fmtBoardDate(workDate) {
  const [Y, M, D] = String(workDate || '').split('-').map(Number);
  if (!Y || !M || !D || M < 1 || M > 12) return String(workDate || '');
  return `${MONTHS[M - 1]} ${D}, ${Y}`;
}

const dayKey = (a, b) => `${a || ''}|${b || ''}`;

// Index the schedule rows a loader already has, so classifying N cards costs
// one pass rather than N scans.
//
// CANCELLED SHIFTS ARE INDEXED LIKE ANY OTHER. schedule_assignment.status is
// 'scheduled' or 'cancelled', and a cancelled row still records that the board
// placed this person at this home that day. A caregiver who submitted against a
// shift that was later cancelled has a real timecard that still has to pay, so
// dropping cancelled rows here would invent a new class of blocked card. The
// question is "does the board place this person here", not "is the shift on".
//
// A row with no staff_id is an unfilled slot and belongs to nobody, so it is
// indexed only under its home.
export function buildBoardIndex(assignments) {
  const homesByStaffDay = new Map();  // 'staff|date'    -> Set(facility_id)
  const staffByHomeDay = new Map();   // 'facility|date' -> Set(staff_id)
  (assignments || []).forEach((a) => {
    if (!a || !a.service_date) return;
    if (a.staff_id) {
      const k = dayKey(a.staff_id, a.service_date);
      if (!homesByStaffDay.has(k)) homesByStaffDay.set(k, new Set());
      if (a.facility_id) homesByStaffDay.get(k).add(a.facility_id);
      const h = dayKey(a.facility_id, a.service_date);
      if (!staffByHomeDay.has(h)) staffByHomeDay.set(h, new Set());
      staffByHomeDay.get(h).add(a.staff_id);
    }
  });
  return { homesByStaffDay, staffByHomeDay };
}

// match / other_home / no_board / unknown — the same three-way answer as
// public.timecard_board_match(staff_id, facility_id, work_date).
export function classifyBoardMatch({ staffId, facilityId, workDate }, index) {
  if (!staffId || !facilityId || !workDate) return BOARD_UNKNOWN;
  const homes = index?.homesByStaffDay?.get(dayKey(staffId, workDate));
  if (!homes || homes.size === 0) return BOARD_NO_BOARD;
  return homes.has(facilityId) ? BOARD_MATCH : BOARD_OTHER_HOME;
}

// The refusal, word for word as the database raises it. `names` supplies the
// two lookups the loaders already hold: staffName(id) and homeName(id).
export function boardBlockMessage({ kind, staffId, facilityId, workDate }, index, names = {}) {
  if (kind !== BOARD_OTHER_HOME && kind !== BOARD_NO_BOARD) return null;
  const nameOf = (id) => (names.staffName ? names.staffName(id) : null);
  const homeOf = (id) => (names.homeName ? names.homeName(id) : null);

  const submitter = nameOf(staffId) || 'This caregiver';
  const home = homeOf(facilityId) || 'this home';
  const date = fmtBoardDate(workDate);

  // Who the board DOES have at the home this card was filed against — the fact
  // the approval screen never showed. On 08/31 that was Deaja, not Shanice.
  const here = Array.from(index?.staffByHomeDay?.get(dayKey(facilityId, workDate)) || [])
    .map(nameOf).filter(Boolean).sort();
  // …and where it has the submitter instead.
  const elsewhere = Array.from(index?.homesByStaffDay?.get(dayKey(staffId, workDate)) || [])
    .filter((id) => id !== facilityId).map(homeOf).filter(Boolean).sort();

  const whoIsHere = here.length
    ? `The board has ${here.join(', ')} at that home that day. `
    : 'The board has nobody at that home that day. ';
  const whereTheyAre = kind === BOARD_OTHER_HOME
    ? `${submitter} is on the board at ${elsewhere.length ? elsewhere.join(', ') : 'another home'} that day, `
      + "so approving this would pay them from the wrong home's LLC. "
    : `${submitter} is not on the board at any home that day. `;

  return `${submitter} is not on the schedule board for ${home} on ${date}. `
    + whoIsHere
    + whereTheyAre
    + `Fix the schedule board if ${submitter} really worked ${home} that day, then approve. `
    + 'Reject this timecard if they did not work it.';
}

// What a timesheets row carries: { kind, blocked, message }. `blocked` is the
// single thing every screen reads — it disables Approve, drops the row out of
// the bulk selection, and raises the red chip.
//
// Only cards that can still MOVE into 'approved' are checked. An already
// approved or paid card is history: the database guard exempts it (editing,
// paying and unwinding a payment all stay untouched), so flagging it on screen
// would be a warning about something nobody can act on — and there are 52 such
// rows in production, all settled.
export function boardCheckFor(timecard, index, names = {}) {
  if (!timecard) return { kind: BOARD_UNKNOWN, blocked: false, message: null };
  if (timecard.status === 'approved' || timecard.status === 'paid') {
    return { kind: BOARD_UNKNOWN, blocked: false, message: null };
  }
  const at = {
    staffId: timecard.staff_id || null,
    facilityId: timecard.facility_id || null,
    workDate: timecard.work_date || null,
  };
  const kind = classifyBoardMatch(at, index);
  const blocked = kind === BOARD_OTHER_HOME || kind === BOARD_NO_BOARD;
  return { kind, blocked, message: blocked ? boardBlockMessage({ kind, ...at }, index, names) : null };
}

// The short chip label, so a reviewer can tell the two apart at a glance
// without opening the row.
export function boardChipLabel(kind) {
  if (kind === BOARD_OTHER_HOME) return 'Scheduled at another home';
  if (kind === BOARD_NO_BOARD) return 'Not on the board';
  return null;
}

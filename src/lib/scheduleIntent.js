// ============================================================================
// What the scheduler MEANT — the four board changes the system used to guess at.
//
// THE PROBLEM THIS EXISTS FOR
// ----------------------------------------------------------------------------
// Changing who or where on a shift used to strand the caregiver's document link
// silently. The DATABASE side is fixed: trg_timesheet_link_on_schedule_change
// revokes a link that no longer names the person on the board and queues a
// replacement through timesheet_link_dispatch, and check_missing_timesheet_links
// sweeps nightly for whatever slipped past. What the database still cannot do is
// know what the change was FOR:
//
//   • A caregiver dragged from one home to another on the same day is either a
//     MOVE (one shift, new home) or a SPLIT (two shifts, two homes, one paying).
//     The rows look identical afterwards. Only the scheduler knows which it was.
//   • A caregiver added at a second home on a day they already work is the same
//     question, asked before the row exists.
//   • A removed shift takes the caregiver's document with it (timesheet_link is
//     ON DELETE CASCADE from schedule_assignment). Sometimes that is the point;
//     sometimes the person worked the day and still owes one.
//   • A swapped caregiver is fine — unless the person coming OFF the shift has
//     already submitted, in which case somebody's hours, possibly already
//     approved and possibly on the wrong company, are attached to it.
//
// Measured on production before the trigger existed: since 2026-07-01, 35 shifts
// carried a live link belonging to somebody other than the person on the board,
// and in 31 of them the person on the board never got one. The recurring pairs
// were Shanice Downer / Deaja Colline Malcolm and Donnovan Williams Sr /
// Atelaite Peti.
//
// WHAT THIS MODULE IS, AND IS NOT
// ----------------------------------------------------------------------------
// Pure decision logic — no Supabase, no React, no dates library — so the answer
// to "given this board change and this answer, what should happen?" can be
// tested without a browser. It returns PLANS. The page executes them.
//
// It NEVER revokes a link, and nothing downstream of it may either: the trigger
// owns revocation and re-issue. These plans capture INTENT; the database acts on
// it. The one thing the client decides on its own is whether to write at all.
// ============================================================================

// A caregiver needs at least this many minutes to travel between two homes, so
// the arrival at the second home must be at least this far after the departure
// from the first. THE single definition — schedulingData.planSplitInstants (which
// both markDayAsSplit and SplitShiftDialog run) and MoveOrSplitDialog import it
// from here, so live validation and the write's own refusal can't drift apart.
export const MIN_TRAVEL_MINUTES = 15;

// Minutes since midnight for an 'HH:MM' string. Returns null when unreadable, so
// a blank time is "not answered yet" rather than midnight.
export function hmMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// ── 1 + 2. MOVE OR SPLIT ────────────────────────────────────────────────────

export const BOARD_CHANGE = {
  NONE: 'none',                       // dropped back where it started
  SAME_DAY_OTHER_HOME: 'same_day_other_home', // the only one that asks
  OTHER_DAY: 'other_day',             // a different date — a plain move
};

/**
 * What kind of board change a drag represents.
 *
 * Only a same-day hop between two homes can be a split: a split day is ONE
 * caregiver at TWO homes on ONE date. Dragging to a different date is a move
 * however the homes line up, and dropping a shift back where it started is
 * nothing at all.
 */
export function classifyBoardChange(row, target) {
  if (!row || !target) return BOARD_CHANGE.NONE;
  const sameDay = String(row.service_date) === String(target.service_date);
  const sameHome = row.facility_id === target.facility_id;
  if (sameDay && sameHome) return BOARD_CHANGE.NONE;
  if (!sameDay) return BOARD_CHANGE.OTHER_DAY;
  return BOARD_CHANGE.SAME_DAY_OTHER_HOME;
}

/**
 * The caregiver's LIVE shifts at OTHER homes on this date.
 *
 * This is the "they are already working that day" fact behind confirmation 2,
 * and the set of candidate partners for a split. The caller passes only rows it
 * considers real work (cancelled shifts cover nothing and can never be half of
 * a split) and excludes the row being edited.
 */
export function otherHomeRowsThatDay({ staffId, serviceDate, facilityId, rows = [], excludeId = null }) {
  if (!staffId || !serviceDate || !facilityId) return [];
  return rows.filter((r) => (
    r
    && r.staff_id === staffId
    && String(r.service_date) === String(serviceDate)
    && r.facility_id !== facilityId
    && (!excludeId || r.id !== excludeId)
  ));
}

/**
 * Does this drop need the move-or-split question, and with what facts?
 *
 *   kind 'move' — an existing shift dragged to another home on the same day.
 *                 The partner IS that shift; it either changes home or stays
 *                 put as the first half of a split.
 *   kind 'add'  — a caregiver placed at a home while they already hold shifts
 *                 at other homes that day. `candidates` are those shifts; when
 *                 there is more than one, the scheduler has to say which shift
 *                 the move or the split refers to.
 *
 * Returns null when there is nothing to ask, and the page proceeds exactly as it
 * did before.
 */
export function planDrop({ kind, row, target, dayRows = [] }) {
  if (kind === 'move') {
    if (classifyBoardChange(row, target) !== BOARD_CHANGE.SAME_DAY_OTHER_HOME) return null;
    if (!row.staff_id) return null; // an unlinked spreadsheet name has no day to split
    return {
      question: 'move_or_split',
      kind: 'move',
      toFacilityId: target.facility_id,
      serviceDate: String(target.service_date),
      candidates: [row],
    };
  }
  if (kind === 'add') {
    const candidates = otherHomeRowsThatDay({
      staffId: target?.staff_id,
      serviceDate: target?.service_date,
      facilityId: target?.facility_id,
      rows: dayRows,
    });
    if (!candidates.length) return null;
    return {
      question: 'move_or_split',
      kind: 'add',
      toFacilityId: target.facility_id,
      serviceDate: String(target.service_date),
      candidates,
    };
  }
  return null;
}

export const DROP_ACTION = {
  NONE: 'none',       // cancelled out — the board is left exactly as it was
  MOVE: 'move',       // the shift changes home
  CREATE: 'create',   // a new, unlinked shift (the "keep both" answer)
  SPLIT: 'split',     // two shifts in one split group, one of them paying
};

/**
 * Turn the dialog's answer into the write the page should perform.
 *
 * `answer` is { choice, payHomeId, leaveTime, arriveTime, pairRowId }.
 *
 * REQUIRING THE PAYING HOME IS THE POINT. schedule_assignment has carried
 * split_group_id and is_pay_home since the split feature shipped and they have
 * been set 8 times ever, none since 2026-08-04 — so in practice every split on
 * this board is an unmarked pair of rows that nothing downstream can tell from a
 * double-booking. A split that does not say who pays is not recorded here.
 */
export function resolveDropAnswer({ plan, answer }) {
  if (!plan) return { action: DROP_ACTION.NONE, reason: 'nothing_asked' };
  const choice = answer?.choice || null;
  if (!choice || choice === 'cancel') return { action: DROP_ACTION.NONE, reason: 'cancelled' };

  const pairRow = pickPair(plan, answer?.pairRowId);

  if (choice === 'move') {
    if (!pairRow) return { action: DROP_ACTION.NONE, reason: 'no_shift_chosen' };
    return { action: DROP_ACTION.MOVE, pairRow };
  }
  if (choice === 'both') {
    // Only ever offered on an ADD: two homes, deliberately unlinked, which is
    // what the board does today. Kept so a genuine coverage emergency still has
    // its escape hatch; it then falls through to the overlap warning as before.
    return { action: DROP_ACTION.CREATE, reason: 'kept_separate' };
  }
  if (choice === 'split') {
    if (!pairRow) return { action: DROP_ACTION.NONE, reason: 'no_shift_chosen' };
    const v = validateSplitPlan({
      payHomeId: answer?.payHomeId,
      homeIds: [pairRow.facility_id, plan.toFacilityId],
      leaveTime: answer?.leaveTime,
      arriveTime: answer?.arriveTime,
    });
    if (!v.ok) return { action: DROP_ACTION.NONE, reason: v.error };
    return {
      action: DROP_ACTION.SPLIT,
      pairRow,
      toFacilityId: plan.toFacilityId,
      payHomeId: answer.payHomeId,
      leaveTime: answer.leaveTime,
      arriveTime: answer.arriveTime,
    };
  }
  return { action: DROP_ACTION.NONE, reason: 'unknown_choice' };
}

function pickPair(plan, pairRowId) {
  const list = plan?.candidates || [];
  if (!list.length) return null;
  if (pairRowId) return list.find((r) => r.id === pairRowId) || null;
  return list.length === 1 ? list[0] : null;
}

/**
 * Is this split plan complete and physically possible?
 *
 *   pay_home_required  nobody said which home pays the day
 *   pay_home_unknown   the chosen paying home is not one of the two homes
 *   same_home          both halves point at one home — that is not a split
 *   times_required     a leave or arrive time is missing/unreadable
 *   time_overlap       they arrive at the second home before leaving the first
 *   travel_gap         no time to drive between the two
 */
export function validateSplitPlan({ payHomeId, homeIds = [], leaveTime, arriveTime }) {
  const homes = [...new Set(homeIds.filter(Boolean))];
  if (homes.length < 2) return { ok: false, error: 'same_home' };
  if (!payHomeId) return { ok: false, error: 'pay_home_required' };
  if (!homes.includes(payHomeId)) return { ok: false, error: 'pay_home_unknown' };
  const leave = hmMinutes(leaveTime);
  const arrive = hmMinutes(arriveTime);
  if (leave === null || arrive === null) return { ok: false, error: 'times_required' };
  const gap = arrive - leave;
  if (gap < 0) return { ok: false, error: 'time_overlap' };
  if (gap < MIN_TRAVEL_MINUTES) return { ok: false, error: 'travel_gap' };
  return { ok: true, gapMinutes: gap };
}

// ── 3. REMOVING SOMEONE ─────────────────────────────────────────────────────

export const REMOVE_ACTION = {
  NONE: 'none',
  REMOVE: 'remove',
  BLOCKED: 'blocked',
};

/**
 * Whether the remove may proceed, given the answer to "cancel their time report
 * for this day?".
 *
 * WHY THE QUESTION IS WORTH ASKING. timesheet_link.schedule_assignment_id is
 * ON DELETE CASCADE, so removing the shift takes the caregiver's document link
 * with it: the page they were emailed stops opening, immediately and with no
 * notice to them. That is usually exactly what "remove this shift" means. It is
 * not what it means when they worked the day and the board row is merely wrong,
 * and there is no way to have both — the document hangs off the shift.
 *
 * So: YES (the default) removes. NO does not remove anything and says why. A
 * shift already submitted against is blocked outright, naming the submitter —
 * removeAssignmentGuarded refuses it at the database anyway, and being told
 * after the fact by a red toast is not a guardrail.
 */
export function planRemoval({ cancelReport = true, submission = null } = {}) {
  if (submission?.submitted) {
    return {
      action: REMOVE_ACTION.BLOCKED,
      reason: 'already_submitted',
      submitterName: submission.submitterName || null,
    };
  }
  if (!cancelReport) return { action: REMOVE_ACTION.NONE, reason: 'report_kept' };
  return { action: REMOVE_ACTION.REMOVE };
}

// ── 4. SWAPPING THE PERSON ON A SHIFT ───────────────────────────────────────

export const SWAP_ACTION = {
  NONE: 'none',       // cancelled out
  SWAP: 'swap',       // go ahead: the trigger revokes and re-issues
  REFUSE: 'refuse',   // the outgoing caregiver has already submitted
};

/**
 * Whether the person on a shift may be swapped, and what the scheduler must be
 * told first.
 *
 * THE SHANICE / DEAJA CASE, WHICH IS WHY 'refuse' EXISTS. Assignment
 * c4aed31c-0b2f-4856-85a1-707eae7c4a73, 2026-08-31, Legacy Lane Senior Living
 * II: created for Deaja Colline Malcolm, swapped to Shanice Downer, link emailed
 * to Shanice, swapped back to Deaja the next morning. Deaja got nothing; Shanice
 * submitted on her stale link and a lead approved it — approved hours on the
 * wrong home and the wrong company. The trigger already refuses to retire a
 * 'used' link and raises a critical alert instead; this is the same refusal,
 * moved to where the mistake is actually made.
 *
 * `submission` = { submitted, submitterName, via } from the point read.
 */
export function planSwap({ outgoingStaffId, incomingStaffId, confirmed = false, submission = null } = {}) {
  if (!outgoingStaffId) return { action: SWAP_ACTION.SWAP, kind: 'fill_empty' };
  if (outgoingStaffId === incomingStaffId) return { action: SWAP_ACTION.NONE, reason: 'no_change' };
  if (submission?.submitted) {
    return {
      action: SWAP_ACTION.REFUSE,
      reason: 'already_submitted',
      submitterName: submission.submitterName || null,
    };
  }
  if (!confirmed) return { action: SWAP_ACTION.NONE, reason: 'not_confirmed' };
  // Clearing the caregiver off a shift is NOT the same change and must not be
  // described as one: the trigger returns early when the new staff_id is null,
  // so nothing is revoked and nothing is re-issued. The shift simply stops
  // naming anyone, and the old link keeps working until the shift is removed.
  return { action: SWAP_ACTION.SWAP, kind: incomingStaffId ? 'replace' : 'unassign' };
}

// ── Wording ─────────────────────────────────────────────────────────────────

/**
 * The LLC's own name for the caregiver document. Caregivers here are 1099
 * contractors, so the word "timesheet" must never reach them or the scheduler
 * acting on their behalf unless that is literally the noun their company uses.
 * Mirrors docNounOf() in supabase/functions/_shared/caregiverEmails.ts.
 */
export function docNounOf(docNoun) {
  const n = typeof docNoun === 'string' ? docNoun.trim() : '';
  return n || 'Timesheet';
}

/**
 * A home named the way the office says it out loud: number AND name, never a
 * bare "#20". `withLlc` appends the company, also by name, for the places where
 * the paying company is the actual question.
 */
export function homeLabel(home, { withLlc = false } = {}) {
  if (!home) return '';
  const num = home.home_number ? `H${home.home_number} ` : '';
  const name = home.name || home.display_name || '';
  const base = `${num}${name}`.trim();
  if (!withLlc) return base;
  const llc = home.llc_label || home.llc_name || null;
  return llc ? `${base} — ${llc}` : base;
}

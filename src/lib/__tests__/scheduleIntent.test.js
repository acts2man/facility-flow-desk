import { describe, it, expect } from "vitest";
import {
  BOARD_CHANGE,
  DROP_ACTION,
  REMOVE_ACTION,
  SWAP_ACTION,
  MIN_TRAVEL_MINUTES,
  classifyBoardChange,
  otherHomeRowsThatDay,
  planDrop,
  resolveDropAnswer,
  validateSplitPlan,
  planRemoval,
  planSwap,
  homeLabel,
  docNounOf,
  hmMinutes,
} from "@/lib/scheduleIntent";

// The four board changes that used to strand a caregiver's document link
// silently. Each is tested for what it does when ANSWERED and — the case that
// matters just as much — for what it does when the scheduler cancels out, which
// must always be "nothing at all".

const GOLDEN = "fac-golden";      // H10 Golden Residence Senior Care II
const LOVING = "fac-loving";      // H11 Loving Legacy Senior Care II
const LEGACY = "fac-legacy";      // H23 Legacy Lane Senior Living II
const JONE = "staff-jone";        // Jone Tunidau
const DAY = "2026-08-22";

const row = (over = {}) => ({
  id: "row-1",
  staff_id: JONE,
  service_date: DAY,
  facility_id: GOLDEN,
  shift_start: `${DAY}T14:00:00Z`,
  shift_end: "2026-08-23T13:59:00Z",
  ...over,
});

describe("classifyBoardChange — which drags can even be a split", () => {
  it("dropping back on the same home and day is nothing", () => {
    expect(classifyBoardChange(row(), { facility_id: GOLDEN, service_date: DAY }))
      .toBe(BOARD_CHANGE.NONE);
  });

  it("a different home on the SAME day is the one that asks", () => {
    expect(classifyBoardChange(row(), { facility_id: LOVING, service_date: DAY }))
      .toBe(BOARD_CHANGE.SAME_DAY_OTHER_HOME);
  });

  it("a different DATE is a plain move, however the homes line up", () => {
    expect(classifyBoardChange(row(), { facility_id: LOVING, service_date: "2026-08-23" }))
      .toBe(BOARD_CHANGE.OTHER_DAY);
    expect(classifyBoardChange(row(), { facility_id: GOLDEN, service_date: "2026-08-23" }))
      .toBe(BOARD_CHANGE.OTHER_DAY);
  });
});

describe("1. DRAG TO A DIFFERENT HOME — move or split", () => {
  const target = { facility_id: LOVING, service_date: DAY };

  it("asks, naming the shift being dragged as the split partner", () => {
    const plan = planDrop({ kind: "move", row: row(), target });
    expect(plan).toMatchObject({ question: "move_or_split", kind: "move", toFacilityId: LOVING });
    expect(plan.candidates).toHaveLength(1);
  });

  it("does not ask when only the date changed", () => {
    expect(planDrop({ kind: "move", row: row(), target: { facility_id: LOVING, service_date: "2026-08-23" } }))
      .toBeNull();
  });

  it("does not ask for an unlinked spreadsheet name — it has no day to split", () => {
    expect(planDrop({ kind: "move", row: row({ staff_id: null, source_name: "J. Tunidau" }), target }))
      .toBeNull();
  });

  it("MOVE moves the dragged shift", () => {
    const plan = planDrop({ kind: "move", row: row(), target });
    const out = resolveDropAnswer({ plan, answer: { choice: "move" } });
    expect(out.action).toBe(DROP_ACTION.MOVE);
    expect(out.pairRow.id).toBe("row-1");
  });

  it("SPLIT builds the pair and carries the chosen paying home", () => {
    const plan = planDrop({ kind: "move", row: row(), target });
    const out = resolveDropAnswer({
      plan,
      answer: { choice: "split", payHomeId: LOVING, leaveTime: "15:00", arriveTime: "15:30" },
    });
    expect(out).toMatchObject({
      action: DROP_ACTION.SPLIT,
      toFacilityId: LOVING,
      payHomeId: LOVING,
      leaveTime: "15:00",
      arriveTime: "15:30",
    });
    expect(out.pairRow.facility_id).toBe(GOLDEN);
  });

  it("CANCELLING OUT writes nothing — the board is left untouched", () => {
    const plan = planDrop({ kind: "move", row: row(), target });
    expect(resolveDropAnswer({ plan, answer: null }))
      .toEqual({ action: DROP_ACTION.NONE, reason: "cancelled" });
    expect(resolveDropAnswer({ plan, answer: { choice: "cancel" } }))
      .toEqual({ action: DROP_ACTION.NONE, reason: "cancelled" });
  });
});

describe("2. ADDING SOMEONE ALREADY SCHEDULED ELSEWHERE THAT DAY", () => {
  const target = { staff_id: JONE, service_date: DAY, facility_id: LOVING };

  it("finds the shifts they already hold at OTHER homes that day", () => {
    const rows = [
      row({ id: "a", facility_id: GOLDEN }),
      row({ id: "b", facility_id: LOVING }),          // the home being added at
      row({ id: "c", facility_id: LEGACY, service_date: "2026-08-23" }), // another day
      row({ id: "d", facility_id: LEGACY, staff_id: "someone-else" }),
    ];
    expect(otherHomeRowsThatDay({
      staffId: JONE, serviceDate: DAY, facilityId: LOVING, rows,
    }).map((r) => r.id)).toEqual(["a"]);
  });

  it("asks BEFORE the row is created when they are already on another home", () => {
    const plan = planDrop({ kind: "add", target, dayRows: [row({ id: "a", facility_id: GOLDEN })] });
    expect(plan).toMatchObject({ question: "move_or_split", kind: "add", toFacilityId: LOVING });
  });

  it("does not ask when the day is genuinely free", () => {
    expect(planDrop({ kind: "add", target, dayRows: [] })).toBeNull();
  });

  it("MOVE moves the shift they already hold rather than creating a second", () => {
    const plan = planDrop({ kind: "add", target, dayRows: [row({ id: "a", facility_id: GOLDEN })] });
    const out = resolveDropAnswer({ plan, answer: { choice: "move" } });
    expect(out.action).toBe(DROP_ACTION.MOVE);
    expect(out.pairRow.id).toBe("a");
  });

  it("with TWO other homes it will not act until the scheduler says which shift", () => {
    const plan = planDrop({
      kind: "add",
      target,
      dayRows: [row({ id: "a", facility_id: GOLDEN }), row({ id: "b", facility_id: LEGACY })],
    });
    expect(plan.candidates).toHaveLength(2);
    expect(resolveDropAnswer({ plan, answer: { choice: "move" } }))
      .toEqual({ action: DROP_ACTION.NONE, reason: "no_shift_chosen" });
    expect(resolveDropAnswer({ plan, answer: { choice: "move", pairRowId: "b" } }))
      .toMatchObject({ action: DROP_ACTION.MOVE });
  });

  it("'keep both, separately' still creates the unlinked second shift", () => {
    const plan = planDrop({ kind: "add", target, dayRows: [row({ id: "a", facility_id: GOLDEN })] });
    expect(resolveDropAnswer({ plan, answer: { choice: "both" } }))
      .toMatchObject({ action: DROP_ACTION.CREATE });
  });

  it("CANCELLING OUT creates nothing", () => {
    const plan = planDrop({ kind: "add", target, dayRows: [row({ id: "a", facility_id: GOLDEN })] });
    expect(resolveDropAnswer({ plan, answer: null }).action).toBe(DROP_ACTION.NONE);
  });
});

describe("A SPLIT REQUIRES THE PAYING HOME", () => {
  const homeIds = [GOLDEN, LOVING];

  it("refuses a split with no paying home chosen", () => {
    expect(validateSplitPlan({ homeIds, leaveTime: "15:00", arriveTime: "15:30" }))
      .toEqual({ ok: false, error: "pay_home_required" });
  });

  it("refuses a paying home that is neither of the two homes", () => {
    expect(validateSplitPlan({ payHomeId: LEGACY, homeIds, leaveTime: "15:00", arriveTime: "15:30" }))
      .toEqual({ ok: false, error: "pay_home_unknown" });
  });

  it("refuses one home twice — that is not a split", () => {
    expect(validateSplitPlan({ payHomeId: GOLDEN, homeIds: [GOLDEN, GOLDEN], leaveTime: "15:00", arriveTime: "15:30" }))
      .toEqual({ ok: false, error: "same_home" });
  });

  it("refuses an arrival before the departure", () => {
    expect(validateSplitPlan({ payHomeId: GOLDEN, homeIds, leaveTime: "20:00", arriveTime: "19:30" }))
      .toEqual({ ok: false, error: "time_overlap" });
  });

  it("refuses the same instant at both homes, and anything under the travel gap", () => {
    expect(validateSplitPlan({ payHomeId: GOLDEN, homeIds, leaveTime: "20:00", arriveTime: "20:00" }))
      .toEqual({ ok: false, error: "travel_gap" });
    expect(validateSplitPlan({ payHomeId: GOLDEN, homeIds, leaveTime: "20:00", arriveTime: "20:10" }))
      .toEqual({ ok: false, error: "travel_gap" });
  });

  it("accepts exactly the travel gap, and either home as the payer", () => {
    expect(validateSplitPlan({ payHomeId: GOLDEN, homeIds, leaveTime: "20:00", arriveTime: "20:15" }))
      .toEqual({ ok: true, gapMinutes: MIN_TRAVEL_MINUTES });
    expect(validateSplitPlan({ payHomeId: LOVING, homeIds, leaveTime: "07:00", arriveTime: "15:00" }).ok)
      .toBe(true);
  });

  it("a missing or unreadable time is 'not answered yet', never midnight", () => {
    expect(hmMinutes("")).toBeNull();
    expect(hmMinutes("noon")).toBeNull();
    expect(hmMinutes("25:00")).toBeNull();
    expect(hmMinutes("00:00")).toBe(0);
    expect(validateSplitPlan({ payHomeId: GOLDEN, homeIds, leaveTime: "15:00", arriveTime: "" }))
      .toEqual({ ok: false, error: "times_required" });
  });

  it("the drop plan refuses a split that never named a paying home", () => {
    const plan = planDrop({ kind: "move", row: row(), target: { facility_id: LOVING, service_date: DAY } });
    expect(resolveDropAnswer({ plan, answer: { choice: "split", leaveTime: "15:00", arriveTime: "15:30" } }))
      .toEqual({ action: DROP_ACTION.NONE, reason: "pay_home_required" });
  });
});

describe("3. REMOVING SOMEONE — cancel their time report for this day?", () => {
  it("defaults to yes, and removes", () => {
    expect(planRemoval()).toEqual({ action: REMOVE_ACTION.REMOVE });
    expect(planRemoval({ cancelReport: true })).toEqual({ action: REMOVE_ACTION.REMOVE });
  });

  it("'no, they still need to submit' removes NOTHING", () => {
    expect(planRemoval({ cancelReport: false }))
      .toEqual({ action: REMOVE_ACTION.NONE, reason: "report_kept" });
  });

  it("a shift already submitted against is blocked and names the submitter", () => {
    expect(planRemoval({
      cancelReport: true,
      submission: { submitted: true, submitterName: "Shanice Downer" },
    })).toEqual({
      action: REMOVE_ACTION.BLOCKED,
      reason: "already_submitted",
      submitterName: "Shanice Downer",
    });
  });
});

describe("4. SWAPPING THE PERSON ON A SHIFT", () => {
  const base = { outgoingStaffId: "staff-deaja", incomingStaffId: "staff-shanice" };

  it("filling an EMPTY slot is a creation, not a swap — no question", () => {
    expect(planSwap({ outgoingStaffId: null, incomingStaffId: "staff-shanice" }))
      .toEqual({ action: SWAP_ACTION.SWAP, kind: "fill_empty" });
  });

  it("re-picking the same person changes nothing", () => {
    expect(planSwap({ outgoingStaffId: "staff-deaja", incomingStaffId: "staff-deaja" }))
      .toEqual({ action: SWAP_ACTION.NONE, reason: "no_change" });
  });

  it("an unconfirmed swap writes nothing", () => {
    expect(planSwap(base)).toEqual({ action: SWAP_ACTION.NONE, reason: "not_confirmed" });
  });

  it("a confirmed swap goes ahead — the trigger revokes and re-issues", () => {
    expect(planSwap({ ...base, confirmed: true }))
      .toEqual({ action: SWAP_ACTION.SWAP, kind: "replace" });
  });

  it("clearing the caregiver is reported as an unassign, not a replace", () => {
    expect(planSwap({ outgoingStaffId: "staff-deaja", incomingStaffId: null, confirmed: true }))
      .toEqual({ action: SWAP_ACTION.SWAP, kind: "unassign" });
  });

  // The Shanice / Deaja case: a link already used, hours possibly approved on the
  // wrong home and the wrong company. There is no "swap anyway".
  it("REFUSES the swap when the outgoing caregiver has already submitted", () => {
    const submission = { submitted: true, submitterName: "Shanice Downer", via: "link" };
    expect(planSwap({ ...base, submission }))
      .toEqual({ action: SWAP_ACTION.REFUSE, reason: "already_submitted", submitterName: "Shanice Downer" });
  });

  it("refuses even when the scheduler has already confirmed", () => {
    const submission = { submitted: true, submitterName: "Shanice Downer" };
    expect(planSwap({ ...base, submission, confirmed: true }).action).toBe(SWAP_ACTION.REFUSE);
  });
});

describe("wording rules", () => {
  it("names a home by number AND name, never a bare number", () => {
    const home = { home_number: "10", name: "Golden Residence Senior Care II", llc_label: "Abounding Peace LLC" };
    expect(homeLabel(home)).toBe("H10 Golden Residence Senior Care II");
    expect(homeLabel(home, { withLlc: true }))
      .toBe("H10 Golden Residence Senior Care II — Abounding Peace LLC");
  });

  it("names the company by name when there is one, and never invents one", () => {
    expect(homeLabel({ home_number: "11", name: "Loving Legacy Senior Care II" }, { withLlc: true }))
      .toBe("H11 Loving Legacy Senior Care II");
  });

  it("uses the LLC's own word for the document, falling back only when unset", () => {
    expect(docNounOf("Activity Log")).toBe("Activity Log");
    expect(docNounOf("  Time Log  ")).toBe("Time Log");
    expect(docNounOf("")).toBe("Timesheet");
    expect(docNounOf(null)).toBe("Timesheet");
  });
});

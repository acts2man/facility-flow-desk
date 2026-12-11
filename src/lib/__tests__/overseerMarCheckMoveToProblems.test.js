// "Move to problems": a notice row with fewer than 15 days of supply is a problem, and one tap puts it where problems live.
// Before this, such a row showed red text telling her to "put it under the problems above" while the problems block was
// not even rendered for a Yes resident, and Submit stayed disabled with a bottom line that named nobody. These checks pin
// the way out AND pin that nothing about canSubmit, the thresholds or Save draft moved.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  residentsFromServer, setStatus, addNotice, updateNotice, removeNotice, addMed, updateMed, toggleTick, setNote,
  moveNoticeToProblem, canMoveNotice, noticeIsProblem, incompleteRows, incompleteRowSentence, daysWord,
  canSubmit, hasIncompleteMed, missingResidents, missingIssues, medComplete, noticeComplete, problemCount, resultStatus,
  residentsToArray, counts, noticeProblem, parseDays, newNotice, newMed,
  DAYS_MET_AT, DAYS_URGENT_MAX, NOTICE_MAX, ISSUE_MAX, ORDER_TICK_NOTE,
} from "@/components/overseer/marcheck/marCheckLogic";

const LOGIC = "src/components/overseer/marcheck/marCheckLogic.js";
const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
const A = "res-a", B = "res-b";
const roster = (over = {}) => residentsFromServer([
  { resident_id: A, resident_name: "Alder Test", status: null, note: null, left: false, issues: [], notices: [], ...over },
  { resident_id: B, resident_name: "Birch Test", status: null, note: null, left: false, issues: [], notices: [] },
]);
/** add a notice row and type into it; returns [residents, key] */
function withNotice(r, id, patch) {
  const next = addNotice(r, id);
  const who = next.find((x) => x.resident_id === id);
  const key = who.notices[who.notices.length - 1].key;
  return [updateNotice(next, id, key, patch), key];
}
const who = (r, id) => r.find((x) => x.resident_id === id);

// ---------------------------------------------------------------------------------------------------------------------
// (a) Troy's screenshot case
// ---------------------------------------------------------------------------------------------------------------------
describe("Troy's case: a Yes resident with two running-low rows at 1 and 0 days", () => {
  function screenshotCase() {
    let r = setStatus(setStatus(roster(), A, "met"), B, "met");
    r = setNote(r, A, "She is doing well otherwise.");
    let k1, k2;
    [r, k1] = withNotice(r, A, { medication_name: "Metformin", days: "1" });
    [r, k2] = withNotice(r, A, { medication_name: "Lisinopril", days: "0" });
    return { r, k1, k2 };
  }

  it("before the taps: she is not flagged, both rows block Submit, and the save drops both", () => {
    const { r } = screenshotCase();
    expect(who(r, A).status).toBe("met");                     // not flagged -> no problems block on screen
    expect(canSubmit(r)).toBe(false);
    expect(hasIncompleteMed(r)).toBe(true);
    expect(residentsToArray(r).find((x) => x.resident_id === A).notices).toEqual([]);  // the silent drop, unchanged here
  });

  it("the way out is offered on both rows, and the bottom of the page names both", () => {
    const { r } = screenshotCase();
    const a = who(r, A);
    expect(a.notices.map((n) => canMoveNotice(a, n))).toEqual([true, true]);
    const rows = incompleteRows(r);
    expect(rows).toHaveLength(2);
    expect(rows.map(incompleteRowSentence)).toEqual([
      "Alder Test - Metformin: Tap Move to problems.",
      "Alder Test - Lisinopril: Tap Move to problems.",
    ]);
  });

  it("after one tap on each row: Needs attention, both meds are problem rows with the SAME names and days, 0 notices", () => {
    let { r, k1, k2 } = screenshotCase();
    r = moveNoticeToProblem(r, A, k1);
    expect(who(r, A).status).toBe("needs_attention");         // the first tap flags her
    r = moveNoticeToProblem(r, A, k2);

    const a = who(r, A);
    expect(a.status).toBe("needs_attention");
    expect(a.notices).toEqual([]);                            // 0 notice rows
    expect(a.meds.map((m) => [m.medication_name, m.days])).toEqual([["Metformin", "1"], ["Lisinopril", "0"]]);
    expect(a.meds.every(medComplete)).toBe(true);
    expect(problemCount(a)).toBe(2);
    expect(a.note).toBe("She is doing well otherwise.");      // nothing she typed is lost
    expect(who(r, B).status).toBe("met");                     // no other resident is touched
  });

  it("and then Submit is allowed, with the two rows going out as problems, not notices", () => {
    let { r, k1, k2 } = screenshotCase();
    r = moveNoticeToProblem(moveNoticeToProblem(r, A, k1), A, k2);
    expect(missingResidents(r)).toEqual([]);
    expect(missingIssues(r)).toEqual([]);
    expect(hasIncompleteMed(r)).toBe(false);
    expect(incompleteRows(r)).toEqual([]);
    expect(canSubmit(r)).toBe(true);

    const sent = residentsToArray(r).find((x) => x.resident_id === A);
    expect(sent.status).toBe("needs_attention");
    expect(sent.notices).toEqual([]);
    expect(sent.issues).toEqual([
      { item_code: "MAR5", medication_name: "Metformin", days: 1 },
      { item_code: "MAR5", medication_name: "Lisinopril", days: 0 },
    ]);
    // 1 and 0 days are both urgent, so the answer the database stores is No and both tasks will be high priority
    expect(resultStatus(who(r, A))).toBe("not_met");
    expect(sent.issues.every((i) => i.days <= DAYS_URGENT_MAX)).toBe(true);
    expect(counts(r)).toMatchObject({ tasks: 2, orders: 0, answered: 2, total: 2 });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// (b) 15 to 21 days: no button, nothing changed
// ---------------------------------------------------------------------------------------------------------------------
describe("a real notice (15 to 21 days) is left completely alone", () => {
  it("no button is offered anywhere from 15 to 21, and one is offered from 0 to 14", () => {
    for (let d = 0; d <= 30; d += 1) {
      const n = { medication_name: "Med", days: String(d) };
      expect([d, noticeIsProblem(n)]).toEqual([d, d < DAYS_MET_AT]);
      expect([d, canMoveNotice({ meds: [] }, n)]).toEqual([d, d < DAYS_MET_AT]);
    }
    expect(DAYS_MET_AT).toBe(15);
    expect(NOTICE_MAX).toBe(21);
    expect(DAYS_URGENT_MAX).toBe(7);
  });

  it("a blank, a part-typed and a non-number row offer no button (they are finished or removed on the row)", () => {
    for (const days of ["", "  ", "abc", "1.5", "-3", "99999"]) {
      expect([days, canMoveNotice({ meds: [] }, { medication_name: "Med", days })]).toEqual([days, false]);
    }
    expect(canMoveNotice({ meds: [] }, newNotice())).toBe(false);
  });

  it("22 or more offers no button either: it needs nothing, so the row is just removed", () => {
    expect(canMoveNotice({ meds: [] }, { medication_name: "Med", days: "22" })).toBe(false);
    expect(noticeProblem({ days: "22" })).toContain("22 or more days needs nothing");
  });

  it("a 15 to 21 day row survives a tap on it untouched, and a Yes resident keeps it", () => {
    let r = setStatus(setStatus(roster(), A, "met"), B, "met");
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Warfarin", days: "18", order_now: true });
    const before = JSON.stringify(r);
    const after = moveNoticeToProblem(r, A, key);            // refused: it is not a problem row
    expect(JSON.stringify(after)).toBe(before);
    expect(who(after, A).status).toBe("met");
    expect(who(after, A).notices).toHaveLength(1);
    expect(who(after, A).meds).toEqual([]);
    expect(canSubmit(after)).toBe(true);
    expect(counts(after)).toMatchObject({ orders: 1, tasks: 0 });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// (c) canSubmit did not move
// ---------------------------------------------------------------------------------------------------------------------
describe("canSubmit is byte-for-byte and case-for-case what it was", () => {
  // Copied verbatim from marCheckLogic.js on main at d86d4f5, so the table below compares the live rule against the old one.
  const OLD = {
    active: (residents) => (residents || []).filter((r) => !r.left),
    isFlagged: (s) => s === "needs_attention" || s === "not_met",
    medComplete(m) {
      if (!m || !String(m.medication_name || "").trim()) return false;
      const n = parseDays(m.days);
      return n !== null && n < DAYS_MET_AT;
    },
    noticeComplete(n) {
      if (!n || !String(n.medication_name || "").trim()) return false;
      const d = parseDays(n.days);
      return d !== null && d >= DAYS_MET_AT && d <= NOTICE_MAX;
    },
    problemCount(r) {
      return Object.entries(r.ticks || {}).filter(([code, on]) => on && !(r.na_codes || []).includes(code)).length
        + (r.meds || []).filter(OLD.medComplete).length;
    },
    missingResidents: (residents) => OLD.active(residents).filter((r) => !r.status && !r.on_hold).map((r) => r.resident_id),
    missingIssues: (residents) => OLD.active(residents).filter((r) => OLD.isFlagged(r.status) && OLD.problemCount(r) === 0).map((r) => r.resident_id),
    hasIncompleteMed: (residents) => OLD.active(residents).some((r) =>
      (OLD.isFlagged(r.status) && (r.meds || []).some((m) => !OLD.medComplete(m))) || (r.notices || []).some((n) => !OLD.noticeComplete(n))),
    canSubmit: (residents) => OLD.missingResidents(residents).length === 0 && OLD.missingIssues(residents).length === 0 && !OLD.hasIncompleteMed(residents),
  };

  /** Every combination of answer x medication row x notice row x who-she-is, built without the new button. */
  function table() {
    const out = [];
    const statuses = [null, "met", "needs_attention", "not_met"];
    const medDays = [null, "", "abc", "0", "7", "14", "15", "30"];
    const noticeDays = [null, "", "abc", "0", "9", "14", "15", "18", "21", "22"];
    for (const status of statuses) {
      for (const md of medDays) {
        for (const nd of noticeDays) {
          for (const shape of ["plain", "left", "on_hold", "ticked", "nameless_med", "nameless_notice"]) {
            const r = {
              resident_id: A, resident_name: "Alder Test", status, note: "", left: shape === "left",
              on_hold: shape === "on_hold", na_codes: [], ticks: shape === "ticked" ? { MAR3: true } : {},
              meds: md === null ? [] : [newMed({ medication_name: shape === "nameless_med" ? "" : "Med", days: md })],
              notices: nd === null ? [] : [newNotice({ medication_name: shape === "nameless_notice" ? "" : "Med", days: nd })],
            };
            out.push([r], [r, { ...r, resident_id: B, resident_name: "Birch Test", status: "met", meds: [], notices: [] }]);
          }
        }
      }
    }
    out.push([], [{ resident_id: A, resident_name: "Alder Test", status: null, left: true, ticks: {}, meds: [], notices: [] }]);
    return out;
  }

  it("the table: every case gives the same answer as the rule on main", () => {
    const cases = table();
    expect(cases.length).toBeGreaterThan(1500);
    let differed = 0;
    for (const residents of cases) {
      if (canSubmit(residents) !== OLD.canSubmit(residents)) differed += 1;
      expect([residents, hasIncompleteMed(residents)]).toEqual([residents, OLD.hasIncompleteMed(residents)]);
      expect(missingResidents(residents)).toEqual(OLD.missingResidents(residents));
      expect(missingIssues(residents)).toEqual(OLD.missingIssues(residents));
    }
    expect(differed).toBe(0);
  });

  it("the bottom list is exactly the set that blocks Submit: never empty while it waits, never naming a row that is fine", () => {
    for (const residents of table()) {
      expect([residents, incompleteRows(residents).length > 0]).toEqual([residents, hasIncompleteMed(residents)]);
    }
  });

  it("the rule functions are still the text that is on main (a later change cannot move them quietly)", () => {
    const src = read(LOGIC);
    const pinned = [
      "export function canSubmit(residents) {\n  const a = active(residents);\n"
        + "  // a home with no residents has nothing to check: the database re-reads the roster at submit, so an empty list can be submitted\n"
        + "  return missingResidents(residents).length === 0 && missingIssues(residents).length === 0 && !hasIncompleteMed(residents);\n}",
      "export function hasIncompleteMed(residents) {\n"
        + "  return active(residents).some((r) => (isFlagged(r.status) && (r.meds || []).some((m) => !medComplete(m))) || (r.notices || []).some((n) => !noticeComplete(n)));\n}",
      "export const DAYS_MET_AT = 15;",
      "export const DAYS_URGENT_MAX = 7;",
      "export const NOTICE_MAX = 21;",
    ];
    for (const p of pinned) expect(src).toContain(p);
    // Save draft still filters the incomplete notices out, exactly as before: REPORTED, deliberately not changed here.
    expect(src).toContain("entry.notices = (r.notices || []).filter(noticeComplete).map");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// (d) the bottom message, and the plural
// ---------------------------------------------------------------------------------------------------------------------
describe("the bottom of the page names the resident and the row", () => {
  it("one day, not one days", () => {
    expect(daysWord(0)).toBe("0 days");
    expect(daysWord(1)).toBe("1 day");
    expect(daysWord(2)).toBe("2 days");
    expect(noticeProblem({ days: "1" })).toBe("1 day is a problem, not a notice. Tap Move to problems.");
    expect(noticeProblem({ days: "0" })).toBe("0 days is a problem, not a notice. Tap Move to problems.");
    expect(noticeProblem({ days: "14" })).toBe("14 days is a problem, not a notice. Tap Move to problems.");
  });

  it("every blocking row is listed, for every resident, not just the first", () => {
    let r = setStatus(setStatus(roster(), A, "met"), B, "needs_attention");
    [r] = withNotice(r, A, { medication_name: "Metformin", days: "3" });
    [r] = withNotice(r, A, { medication_name: "", days: "" });                 // blank row: finish or remove
    r = toggleTick(r, B, "MAR3");
    r = addMed(r, B);
    r = updateMed(r, B, who(r, B).meds[0].key, { medication_name: "Warfarin", days: "40" });  // 40 is not a problem
    [r] = withNotice(r, B, { medication_name: "Digoxin", days: "2" });

    const rows = incompleteRows(r);
    expect(rows.map((x) => [x.resident_name, x.medication_name || x.label, x.action])).toEqual([
      ["Alder Test", "Metformin", "move"],
      ["Alder Test", "Running low row 2", "fix"],
      ["Birch Test", "Warfarin", "fix"],
      ["Birch Test", "Digoxin", "move"],
    ]);
    expect(rows.map(incompleteRowSentence)).toEqual([
      "Alder Test - Metformin: Tap Move to problems.",
      "Alder Test - Running low row 2: Finish it or remove it.",
      "Birch Test - Warfarin: Finish it or remove it.",
      "Birch Test - Digoxin: Tap Move to problems.",
    ]);
    for (const row of rows) expect(row.key).toBeTruthy();   // the jump needs a row key
  });

  it("a resident who left is never named, and a Yes resident's unfinished notice still is", () => {
    let r = setStatus(setStatus(roster(), A, "met"), B, "met");
    [r] = withNotice(r, A, { medication_name: "Metformin", days: "3" });
    expect(incompleteRows(r).map((x) => x.resident_name)).toEqual(["Alder Test"]);
    const left = r.map((x) => (x.resident_id === A ? { ...x, left: true } : x));
    expect(incompleteRows(left)).toEqual([]);
  });

  it("a medication row on a resident who is NOT flagged is not listed (it is not blocking either)", () => {
    let r = setStatus(setStatus(roster(), A, "needs_attention"), B, "met");
    r = addMed(r, A);                                        // blank med row, blocks while she is flagged
    expect(incompleteRows(r)).toHaveLength(1);
    r = setStatus(r, A, "met");                              // Yes clears her medication rows outright
    expect(who(r, A).meds).toEqual([]);
    expect(incompleteRows(r)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// "Order it now" on a moved row, and the edges of the move
// ---------------------------------------------------------------------------------------------------------------------
describe("the Order it now tick when a row moves", () => {
  it("a problem row has no tick, so the tick is carried into the row's note and nothing is created from it", () => {
    let r = setStatus(roster(), A, "met");
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "4", order_now: true });
    expect(counts(r).orders).toBe(0);                        // an incomplete notice was never counted as an order
    r = moveNoticeToProblem(r, A, key);
    const m = who(r, A).meds[0];
    expect(m).toMatchObject({ medication_name: "Metformin", days: "4", note: ORDER_TICK_NOTE });
    expect("order_now" in m).toBe(false);
    expect(who(r, A).notices).toEqual([]);
    const sent = residentsToArray(r).find((x) => x.resident_id === A);
    expect(sent.notices).toEqual([]);                        // no notice is sent, so no order task can be made from it
    expect(sent.issues).toEqual([{ item_code: "MAR5", medication_name: "Metformin", days: 4, note: ORDER_TICK_NOTE }]);
    expect(counts(r)).toMatchObject({ orders: 0, tasks: 1 }); // exactly one task: the problem. Not two, not none.
  });

  it("an unticked row moves with an empty note", () => {
    let r = setStatus(roster(), A, "met");
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "4" });
    r = moveNoticeToProblem(r, A, key);
    expect(who(r, A).meds[0].note).toBe("");
    expect(residentsToArray(r).find((x) => x.resident_id === A).issues[0]).toEqual(
      { item_code: "MAR5", medication_name: "Metformin", days: 4 });
  });

  it("moving one of several rows leaves the others exactly as they were", () => {
    let r = setStatus(roster(), A, "met");
    let bad, good;
    [r, good] = withNotice(r, A, { medication_name: "Warfarin", days: "18", order_now: true });
    [r, bad] = withNotice(r, A, { medication_name: "Metformin", days: "2" });
    r = moveNoticeToProblem(r, A, bad);
    expect(who(r, A).notices.map((n) => [n.key, n.medication_name, n.days, n.order_now])).toEqual([[good, "Warfarin", "18", true]]);
    expect(who(r, A).meds.map((m) => m.medication_name)).toEqual(["Metformin"]);
    expect(counts(r)).toMatchObject({ orders: 1, tasks: 1 });  // the real notice still makes its order task
  });

  it("a No stays a No; a Needs attention stays Needs attention", () => {
    for (const status of ["not_met", "needs_attention"]) {
      let r = setStatus(roster(), A, status);
      r = toggleTick(r, A, "MAR3");
      let key;
      [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "2" });
      r = moveNoticeToProblem(r, A, key);
      expect(who(r, A).status).toBe(status);
      expect(who(r, A).ticks).toEqual({ MAR3: true });        // her ticks are untouched
      expect(problemCount(who(r, A))).toBe(2);
    }
  });

  it("a resident with no answer yet is set to Needs attention by the tap", () => {
    let r = roster();
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "2" });
    expect(who(r, A).status).toBe(null);
    r = moveNoticeToProblem(r, A, key);
    expect(who(r, A).status).toBe("needs_attention");
  });

  it("a resident on hospital hold keeps her hold and her note", () => {
    let r = residentsFromServer([{ resident_id: A, resident_name: "Alder Test", status: null, note: "held", left: false, on_hold: true, na_codes: ["MAR3"], issues: [], notices: [] }]);
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "2" });
    r = moveNoticeToProblem(r, A, key);
    expect(who(r, A)).toMatchObject({ on_hold: true, note: "held", na_codes: ["MAR3"], status: "needs_attention" });
  });

  it("an unknown key, an unknown resident and a row that is not a problem all change nothing", () => {
    let r = setStatus(roster(), A, "met");
    [r] = withNotice(r, A, { medication_name: "Warfarin", days: "18" });
    const before = JSON.stringify(r);
    expect(JSON.stringify(moveNoticeToProblem(r, A, "no-such-key"))).toBe(before);
    expect(JSON.stringify(moveNoticeToProblem(r, "no-such-resident", "x"))).toBe(before);
  });

  it("at the medication-row limit the button is not offered and the tap changes nothing (the row is still removable)", () => {
    let r = setStatus(roster(), A, "needs_attention");
    for (let i = 0; i < ISSUE_MAX; i += 1) {
      r = addMed(r, A);
      r = updateMed(r, A, who(r, A).meds[i].key, { medication_name: `Med ${i}`, days: "5" });
    }
    expect(who(r, A).meds).toHaveLength(ISSUE_MAX);
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "2" });
    const a = who(r, A);
    expect(canMoveNotice(a, a.notices[0])).toBe(false);
    expect(incompleteRows(r)[0]).toMatchObject({ medication_name: "Metformin", action: "fix" });
    const before = JSON.stringify(r);
    expect(JSON.stringify(moveNoticeToProblem(r, A, key))).toBe(before);
  });

  it("removing the row by hand is still the other way out, and it also unblocks Submit", () => {
    let r = setStatus(setStatus(roster(), A, "met"), B, "met");
    let key;
    [r, key] = withNotice(r, A, { medication_name: "Metformin", days: "2" });
    expect(canSubmit(r)).toBe(false);
    r = removeNotice(r, A, key);
    expect(canSubmit(r)).toBe(true);
    expect(who(r, A).status).toBe("met");
  });
});

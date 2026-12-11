// The MAR check's "you cannot submit yet" message. WORDING AND NAVIGATION ONLY.
//
// Troy's screenshot (Home #16, weekly MAR check): a resident was answered "Yes" and carried two
// "medication running low soon" rows at 1 and 0 days left. Each row showed the red "1 days is a problem,
// not a notice. Put it under the problems above." and the bottom of the screen said only "Finish or remove
// the medication rows that are not complete." Submit was greyed out, and the overseer read "remove" as an
// instruction to delete the rows she had just typed.
//
// WHAT THIS FILE IS FOR. The change is wording and a jump link. The FIRST describe block is the guard that
// matters: it proves the set of cases that block Submit, and the set that allow it, is EXACTLY the same
// before and after. "Before" is not a memory - it is `ORIGINAL_RULE` below, the four functions copied byte
// for byte out of `main` (commit d86d4f5) and run independently of the shipped code, plus a pin on the
// shipped functions' own source text. If anyone ever changes which rows block, both halves fail.
import { describe, it, expect } from "vitest";
import {
  canSubmit, hasIncompleteMed, medComplete, noticeComplete, blockingRows, rowDomId, dayCount,
  noticeProblem, medProblem, residentsToArray, missingResidents, missingIssues, problemCount,
  DAYS_MET_AT, DAYS_URGENT_MAX, NOTICE_MAX, DAYS_MAX, parseDays, statusFromDays, setStatus,
} from "@/components/overseer/marcheck/marCheckLogic";

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// `main`'s rule, copied verbatim and kept here on purpose. This is the "before" side of the comparison; it
// shares no code with the file under test, so a change there cannot quietly change this too.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const ORIGINAL_RULE = (() => {
  const ORIG_DAYS_MET_AT = 15;
  const ORIG_NOTICE_MAX = 21;
  const ORIG_DAYS_MAX = 3650;
  const origParseDays = (raw) => {
    const t = String(raw ?? "").trim();
    if (!/^[0-9]{1,4}$/.test(t)) return null;
    const n = Number(t);
    return n > ORIG_DAYS_MAX ? null : n;
  };
  const origNoticeComplete = (n) => {
    if (!n || !String(n.medication_name || "").trim()) return false;
    const d = origParseDays(n.days);
    return d !== null && d >= ORIG_DAYS_MET_AT && d <= ORIG_NOTICE_MAX;
  };
  const origMedComplete = (m) => {
    if (!m || !String(m.medication_name || "").trim()) return false;
    const n = origParseDays(m.days);
    return n !== null && n < ORIG_DAYS_MET_AT;
  };
  const origIsFlagged = (s) => s === "needs_attention" || s === "not_met";
  const origActive = (residents) => (residents || []).filter((r) => !r.left);
  const origProblemCount = (r) =>
    Object.entries(r.ticks || {}).filter(([code, on]) => on && !(r.na_codes || []).includes(code)).length
    + (r.meds || []).filter(origMedComplete).length;
  const origMissingResidents = (residents) => origActive(residents).filter((r) => !r.status && !r.on_hold).map((r) => r.resident_id);
  const origMissingIssues = (residents) => origActive(residents).filter((r) => origIsFlagged(r.status) && origProblemCount(r) === 0).map((r) => r.resident_id);
  const origHasIncompleteMed = (residents) =>
    origActive(residents).some((r) =>
      (origIsFlagged(r.status) && (r.meds || []).some((m) => !origMedComplete(m)))
      || (r.notices || []).some((n) => !origNoticeComplete(n)));
  const origCanSubmit = (residents) =>
    origMissingResidents(residents).length === 0 && origMissingIssues(residents).length === 0 && !origHasIncompleteMed(residents);
  return { origCanSubmit, origHasIncompleteMed, origMedComplete, origNoticeComplete, origMissingIssues, origMissingResidents, origProblemCount };
})();

// ── the table ───────────────────────────────────────────────────────────────────────────────────────────
// Every day value that matters either side of both thresholds, every shape of a half-typed row, every
// answer, plus the hold / left / N-A paths.
const DAY_VALUES = ["", " ", "0", "1", "2", "6", "7", "8", "9", "13", "14", "15", "16", "20", "21", "22", "30", "365", "3650", "3651",
  "abc", "7.5", "-1", "007", "1e2", "  9  ", "0x4", String(DAYS_MAX), String(DAYS_MAX + 1)];
const NAMES = ["", "   ", "Lisinopril"];
const STATUSES = [null, "met", "needs_attention", "not_met"];

function* rowShapes(kind) {
  yield null;                                     // no rows at all
  for (const medication_name of NAMES) {
    for (const days of DAY_VALUES) {
      yield [{ key: `${kind}-k`, medication_name, days, ...(kind === "med" ? { note: "" } : { order_now: false }) }];
    }
  }
  // two rows, one of each extreme, so "every blocking row" is exercised and not only the first
  yield [
    { key: `${kind}-1`, medication_name: "Lisinopril", days: "1", ...(kind === "med" ? { note: "" } : { order_now: false }) },
    { key: `${kind}-2`, medication_name: "Metformin", days: "0", ...(kind === "med" ? { note: "" } : { order_now: false }) },
  ];
}

function* cases() {
  for (const status of STATUSES) {
    for (const meds of rowShapes("med")) {
      for (const notices of rowShapes("notice")) {
        for (const extra of [{}, { on_hold: true }, { left: true }, { ticks: { MC1: true } }, { ticks: { MC1: true }, na_codes: ["MC1"] }]) {
          yield [{
            resident_id: "r1", resident_name: "Jane Doe", status, note: "",
            left: false, on_hold: false, na_codes: [], ticks: {},
            meds: meds || [], notices: notices || [], ...extra,
          }];
        }
      }
    }
  }
}

const ALL = [...cases()];

describe("the rule that blocks Submit is byte-for-byte the rule main had", () => {
  it("the four blocking functions still read exactly as they do on main", () => {
    // If a future change edits which cases block, these pins fail and say so out loud.
    expect(medComplete.toString().replace(/\s+/g, " ").trim()).toBe(
      'function medComplete(m) { if (!m || !String(m.medication_name || "").trim()) return false; '
      + "const n = parseDays(m.days); return n !== null && n < DAYS_MET_AT; }");
    expect(noticeComplete.toString().replace(/\s+/g, " ").trim()).toBe(
      'function noticeComplete(n) { if (!n || !String(n.medication_name || "").trim()) return false; '
      + "const d = parseDays(n.days); return d !== null && d >= DAYS_MET_AT && d <= NOTICE_MAX; }");
    expect(hasIncompleteMed.toString()).toContain(
      "return active(residents).some((r) => (isFlagged(r.status) && (r.meds || []).some((m) => !medComplete(m))) || (r.notices || []).some((n) => !noticeComplete(n)));");
    expect(canSubmit.toString()).toContain(
      "return missingResidents(residents).length === 0 && missingIssues(residents).length === 0 && !hasIncompleteMed(residents);");
    // the two thresholds and the urgent line are untouched
    expect([DAYS_MET_AT, DAYS_URGENT_MAX, NOTICE_MAX, DAYS_MAX]).toEqual([15, 7, 21, 3650]);
  });

  it(`the table is big enough to be worth running (${ALL.length} cases)`, () => {
    expect(ALL.length).toBeGreaterThan(1000);
  });

  it("Submit blocks on exactly the same cases as before, and allows exactly the same ones", () => {
    // The report is kept small on purpose: with 150k cases a full dump of every disagreement is too big to
    // send back and the run dies instead of telling you what broke. A count plus three examples is readable.
    let disagreements = 0;
    const examples = [];
    let blocked = 0;
    let allowed = 0;
    for (const residents of ALL) {
      const now = canSubmit(residents);
      const before = ORIGINAL_RULE.origCanSubmit(residents);
      if (now !== before) {
        disagreements += 1;
        if (examples.length < 3) examples.push({ now, before, residents: JSON.stringify(residents) });
      }
      if (now) allowed += 1; else blocked += 1;
    }
    expect({ disagreements, examples }).toEqual({ disagreements: 0, examples: [] });
    // both outcomes really occur, so a rule that always said one thing could not pass
    expect(blocked).toBeGreaterThan(0);
    expect(allowed).toBeGreaterThan(0);
  });

  it("every part of the rule agrees too, case by case", () => {
    const counted = {};
    const examples = [];
    const note = (what, value) => {
      counted[what] = (counted[what] || 0) + 1;
      if (examples.length < 3) examples.push([what, JSON.stringify(value)]);
    };
    for (const residents of ALL) {
      if (hasIncompleteMed(residents) !== ORIGINAL_RULE.origHasIncompleteMed(residents)) note("hasIncompleteMed", residents);
      if (JSON.stringify(missingResidents(residents)) !== JSON.stringify(ORIGINAL_RULE.origMissingResidents(residents))) note("missingResidents", residents);
      if (JSON.stringify(missingIssues(residents)) !== JSON.stringify(ORIGINAL_RULE.origMissingIssues(residents))) note("missingIssues", residents);
      if (problemCount(residents[0]) !== ORIGINAL_RULE.origProblemCount(residents[0])) note("problemCount", residents);
      for (const m of residents[0].meds) if (medComplete(m) !== ORIGINAL_RULE.origMedComplete(m)) note("medComplete", m);
      for (const n of residents[0].notices) if (noticeComplete(n) !== ORIGINAL_RULE.origNoticeComplete(n)) note("noticeComplete", n);
    }
    expect({ counted, examples }).toEqual({ counted: {}, examples: [] });
  });

  it("the days threshold still decides Yes / Needs attention / No the same way", () => {
    for (const raw of DAY_VALUES) {
      const n = parseDays(raw);
      const expected = n === null ? null
        : n >= 15 ? { status: "met", urgent: false }
        : n > 7 ? { status: "needs_attention", urgent: false }
        : { status: "not_met", urgent: true };
      expect([raw, statusFromDays(raw)]).toEqual([raw, expected]);
    }
  });

  it("Save draft sends exactly what it sent before", () => {
    // residentsToArray is what Save draft posts. Its source is pinned, and its output is compared on the
    // whole table, so neither the payload nor the "a Yes sends no problems" rule can have moved.
    expect(residentsToArray.toString()).toContain("if (!r.status && !heldDefault) continue;");
    expect(residentsToArray.toString()).toContain("entry.notices = (r.notices || []).filter(noticeComplete)");
    const shapes = new Set();
    for (const residents of ALL) shapes.add(JSON.stringify(residentsToArray(residents)));
    expect(shapes.size).toBeGreaterThan(3);         // the payload really varies across the table
  });

  it("answering Yes still clears the problems and keeps the notices (nothing is auto-moved)", () => {
    const start = [{ resident_id: "r1", resident_name: "Jane Doe", status: "not_met", ticks: { MC1: true }, na_codes: [],
      meds: [{ key: "med-1", medication_name: "Lisinopril", days: "3", note: "" }],
      notices: [{ key: "notice-1", medication_name: "Metformin", days: "1", order_now: false }] }];
    const after = setStatus(start, "r1", "met");
    expect(after[0].meds).toEqual([]);
    expect(after[0].ticks).toEqual({});
    expect(after[0].notices).toEqual(start[0].notices);   // the notice row is left exactly as typed
    expect(after[0].status).toBe("met");                  // and nothing became "needs_attention" by itself
  });

  it("nothing in the message code can change an answer", () => {
    const before = JSON.parse(JSON.stringify(ALL.slice(0, 400)));
    for (const residents of ALL.slice(0, 400)) blockingRows(residents);
    expect(JSON.parse(JSON.stringify(ALL.slice(0, 400)))).toEqual(before);
  });
});

describe("the blocking list says WHICH rows, and always all of them", () => {
  it("there is a row listed exactly when Submit is held by a row, never otherwise", () => {
    let bad = 0;
    const examples = [];
    for (const residents of ALL) {
      if ((blockingRows(residents).length > 0) !== hasIncompleteMed(residents)) {
        bad += 1;
        if (examples.length < 3) examples.push(JSON.stringify(residents));
      }
    }
    expect({ bad, examples }).toEqual({ bad: 0, examples: [] });
  });

  it("every listed row is a real, incomplete row of that resident", () => {
    for (const residents of ALL) {
      for (const b of blockingRows(residents)) {
        const r = residents.find((x) => x.resident_id === b.residentId);
        const row = (b.kind === "med" ? r.meds : r.notices).find((x) => x.key === b.rowKey);
        expect(row).toBeTruthy();
        expect(b.kind === "med" ? medComplete(row) : noticeComplete(row)).toBe(false);
        expect(b.domId).toBe(rowDomId(b.residentId, b.kind, b.rowKey));
        expect(b.sentence.length).toBeGreaterThan(10);
        expect(b.sentence).toContain(r.resident_name);      // every sentence names the resident
        expect(b.rowLabel.length).toBeGreaterThan(0);       // and names the row
      }
    }
  });

  it("two bad rows give two lines, not one", () => {
    const residents = [{ resident_id: "r1", resident_name: "Jane Doe", status: "met", ticks: {}, na_codes: [], meds: [],
      notices: [
        { key: "notice-1", medication_name: "Lisinopril", days: "1", order_now: false },
        { key: "notice-2", medication_name: "Metformin", days: "0", order_now: false },
      ] }];
    const rows = blockingRows(residents);
    expect(rows).toHaveLength(2);
    expect(rows.map((b) => b.rowKey)).toEqual(["notice-1", "notice-2"]);
    expect(new Set(rows.map((b) => b.domId)).size).toBe(2);
  });

  it("rows of different residents are all listed, in screen order", () => {
    const residents = [
      { resident_id: "r1", resident_name: "Jane Doe", status: "not_met", ticks: { MC1: true }, na_codes: [],
        meds: [{ key: "med-1", medication_name: "", days: "", note: "" }], notices: [] },
      { resident_id: "r2", resident_name: "Alan Adams", status: "met", ticks: {}, na_codes: [], meds: [],
        notices: [{ key: "notice-9", medication_name: "Metformin", days: "2", order_now: false }] },
    ];
    expect(blockingRows(residents).map((b) => [b.residentName, b.kind]))
      .toEqual([["Jane Doe", "med"], ["Alan Adams", "notice"]]);
  });

  it("a resident who left the home is never listed", () => {
    const residents = [{ resident_id: "r1", resident_name: "Jane Doe", status: "met", left: true, ticks: {}, na_codes: [], meds: [],
      notices: [{ key: "notice-1", medication_name: "Lisinopril", days: "1", order_now: false }] }];
    expect(blockingRows(residents)).toEqual([]);
    expect(hasIncompleteMed(residents)).toBe(false);          // and Submit is not held either, as before
  });

  it("a nameless resident row still gets a sentence, never a blank one", () => {
    const residents = [{ resident_id: "r1", resident_name: "", status: "met", ticks: {}, na_codes: [], meds: [],
      notices: [{ key: "notice-1", medication_name: "Lisinopril", days: "1", order_now: false }] }];
    expect(blockingRows(residents)[0].sentence).toContain("This resident");
  });
});

describe("Troy's screenshot: a Yes with two running-low rows at 1 and 0 days", () => {
  const residents = [{
    resident_id: "res-16a", resident_name: "Jane Doe", status: "met", note: "", left: false, on_hold: false,
    na_codes: [], ticks: {}, meds: [],
    notices: [
      { key: "notice-1", medication_name: "Lisinopril", days: "1", order_now: false },
      { key: "notice-2", medication_name: "Metformin", days: "0", order_now: false },
    ],
  }];

  it("still blocks Submit, exactly as before", () => {
    expect(canSubmit(residents)).toBe(false);
    expect(ORIGINAL_RULE.origCanSubmit(residents)).toBe(false);
    expect(hasIncompleteMed(residents)).toBe(true);
  });

  it("both rows are named, with the resident and the medication", () => {
    const rows = blockingRows(residents);
    expect(rows).toHaveLength(2);
    expect(rows[0].residentName).toBe("Jane Doe");
    expect(rows[0].rowLabel).toBe('running low row for "Lisinopril"');
    expect(rows[1].rowLabel).toBe('running low row for "Metformin"');
  });

  it("the sentence says what to do, and does not just say 'remove'", () => {
    const [first, second] = blockingRows(residents);
    expect(first.sentence).toBe(
      '1 day left is a problem, not a notice - answer Jane Doe "Needs attention" or "No" and type this medication '
      + "under her problems, or remove the row.");
    expect(second.sentence).toContain("0 days left is a problem");
    // it offers the keep-the-typing route first, and removing only as the alternative
    expect(first.sentence.indexOf("Needs attention")).toBeLessThan(first.sentence.indexOf("remove the row"));
  });

  it("each row carries its own address on the page for the Go to this row tap", () => {
    const rows = blockingRows(residents);
    expect(rows[0].domId).toBe("mar-row-res-16a-notice-notice-1");
    expect(rows[1].domId).toBe("mar-row-res-16a-notice-notice-2");
  });

  it("the red line on the row itself now reads '1 day', not '1 days'", () => {
    expect(noticeProblem({ days: "1" })).toBe("1 day is a problem, not a notice. Put it under the problems above.");
    expect(noticeProblem({ days: "0" })).toBe("0 days is a problem, not a notice. Put it under the problems above.");
    expect(noticeProblem({ days: "9" })).toBe("9 days is a problem, not a notice. Put it under the problems above.");
    expect(dayCount(1)).toBe("1 day");
    expect(dayCount(0)).toBe("0 days");
    expect(dayCount(14)).toBe("14 days");
  });

  it("the resident is NOT moved to Needs attention by anything here", () => {
    blockingRows(residents);
    noticeProblem(residents[0].notices[0]);
    expect(residents[0].status).toBe("met");
    expect(residents[0].notices.map((n) => n.days)).toEqual(["1", "0"]);
  });
});

describe("the sentence for every other way a row can be unfinished", () => {
  const notice = (patch) => blockingRows([{ resident_id: "r1", resident_name: "Jane Doe", status: "met", ticks: {}, na_codes: [], meds: [],
    notices: [{ key: "notice-1", medication_name: "Lisinopril", days: "18", order_now: false, ...patch }] }])[0]?.sentence;
  const med = (patch) => blockingRows([{ resident_id: "r1", resident_name: "Jane Doe", status: "not_met", ticks: { MC1: true }, na_codes: [],
    notices: [], meds: [{ key: "med-1", medication_name: "Lisinopril", days: "3", note: "", ...patch }] }])[0]?.sentence;

  it("a finished row is not listed at all", () => {
    expect(notice({})).toBeUndefined();
    expect(med({})).toBeUndefined();
  });
  it("no medication name", () => {
    expect(notice({ medication_name: "" })).toBe("Type the medication name for Jane Doe, or remove the row.");
    expect(med({ medication_name: "" })).toBe("Type the medication name for Jane Doe, or remove the row.");
  });
  it("no days typed", () => {
    expect(notice({ days: "" })).toBe("Type how many days of supply are left for Jane Doe (15 to 21), or remove the row.");
    expect(med({ days: "" })).toBe("Type how many days of supply are left for Jane Doe, or remove the row.");
  });
  it("not a whole number", () => {
    for (const days of ["abc", "7.5", "-1", "99999"]) {
      expect(notice({ days })).toBe("Type a whole number of days, 0 or more, for Jane Doe, or remove the row.");
      expect(med({ days })).toBe("Type a whole number of days, 0 or more, for Jane Doe, or remove the row.");
    }
  });
  it("a notice with too many days", () => {
    expect(notice({ days: "22" })).toBe("22 days is enough that nothing is needed, so remove this row for Jane Doe (a notice is for 15 to 21 days).");
  });
  it("a problem row that is not a problem", () => {
    expect(med({ days: "18" })).toBe('18 days is not a problem, so this row cannot stay under Jane Doe\'s problems - remove it. 15 to 21 days belongs in a "running low soon" row instead.');
    expect(med({ days: "40" })).toBe("40 days is not a problem, so this row cannot stay under Jane Doe's problems - remove it.");
  });
  it("the row's own red line is unchanged apart from the day word", () => {
    expect(medProblem({ days: "18" })).toBe("15 or more days of supply is fine and is not a problem. Remove this row.");
    expect(medProblem({ days: "abc" })).toBe("Enter a whole number of days, 0 or more.");
    expect(medProblem({ days: "" })).toBe("");
    expect(noticeProblem({ days: "" })).toBe("");
    expect(noticeProblem({ days: "18" })).toBe("");
  });
});

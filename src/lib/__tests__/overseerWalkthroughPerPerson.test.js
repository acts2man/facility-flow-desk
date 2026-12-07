// Contract v1.5 addendum R1: per-person rows on the walkthrough's person items (per_resident = true).
// The database already holds many rows per item, unique on (walkthrough, item, lower(btrim(resident_label))). These tests pin the
// client rules that sit on top of that: one row per person, the same name (ignoring case and spaces) is the SAME row, a never-saved
// row is deleted, a saved row is "removed" by re-saving it as N/A, a saved name is locked, and nothing here needs a database change.
import { describe, it, expect } from "vitest";
import {
  LABEL_MAX, normLabel, cleanLabel, rowKey, rowsOf, visibleRows, addBlankRow, changeRow, answerRow, commitName, removeRow,
  answersToArray, commitAllNames, clearSent, markSaved, orphanTombstones, itemBlocker, rowBlocker, firstBlocker, reviewCounts, sectionProgress, itemDone,
  mergeAnswer, EMPTY_PERSON_ITEM,
} from "@/lib/overseerWalkthroughLogic";

const PERSON = { id: "r1", per_resident: true, photo_requirement: "optional" };
const PLAIN = { id: "p1", per_resident: false, photo_requirement: "optional" };

/** Add a named row (name committed) with an optional answer, the way the screen does. */
function person(map, name, patch = {}) {
  const added = addBlankRow(map, PERSON.id);
  let m = changeRow(added.map, added.key, { resident_label: name });
  const c = commitName(m, added.key);
  m = c.map;
  if (Object.keys(patch).length) m = answerRow(m, c.key, patch).map;
  return { map: m, key: c.key };
}
const saveAll = (map) => markSaved(map, map); // pretend everything sendable reached the server

describe("names: the client matches the database's lower(btrim(label))", () => {
  it("treats case and leading/trailing spaces as the same name", () => {
    expect(normLabel("  Mary ")).toBe("mary");
    expect(normLabel("MARY")).toBe(normLabel("mary"));
    expect(normLabel("Mary Ann")).not.toBe(normLabel("Mary"));
    expect(normLabel(null)).toBe("");
  });
  it("cuts a name at 60 characters, the database limit", () => {
    expect(LABEL_MAX).toBe(60);
    expect(cleanLabel("x".repeat(80))).toHaveLength(60);
    const a = addBlankRow({}, "r1");
    expect(changeRow(a.map, a.key, { resident_label: "y".repeat(90) })[a.key].resident_label).toHaveLength(60);
  });
});

describe("several rows on one item", () => {
  it("keeps one row per person, each with its own answer", () => {
    let m = person({}, "Mary", { status: "met" }).map;
    m = person(m, "Jose", { status: "needs_attention", note: "needs a walker" }).map;
    expect(visibleRows(m, "r1").map((r) => r.resident_label)).toEqual(["Mary", "Jose"]);
    const sent = answersToArray(m);
    expect(sent).toEqual([
      { item_id: "r1", status: "met", note: undefined, urgent: false, photo_paths: [], resident_label: "Mary" },
      { item_id: "r1", status: "needs_attention", note: "needs a walker", urgent: false, photo_paths: [], resident_label: "Jose" },
    ]);
  });
  it("sends only database fields: no local row flags", () => {
    const m = person({}, "Mary", { status: "met" }).map;
    expect(Object.keys(answersToArray(m)[0]).sort()).toEqual(["item_id", "note", "photo_paths", "resident_label", "status", "urgent"]);
  });
  it("an ordinary item is untouched: keyed by the item id, no name", () => {
    const m = mergeAnswer({}, "p1", { status: "met" });
    expect(answersToArray(m)).toEqual([{ item_id: "p1", status: "met", note: undefined, urgent: false, photo_paths: [] }]);
    expect(rowsOf(m, "p1")).toEqual([]);
  });
  it("a row with no name, or a name not yet committed, is not sent", () => {
    const a = addBlankRow({}, "r1");
    let m = answerRow(a.map, a.key, { status: "met" }).map; // answering commits the (empty) name
    expect(answersToArray(m)).toEqual([]);
    m = changeRow(m, a.key, { resident_label: "Mar" }); // typing reopens the name
    m = { ...m, [a.key]: { ...m[a.key], status: "met" } };
    expect(answersToArray(m)).toEqual([]);
    m = commitName(m, a.key).map;
    expect(answersToArray(m).map((r) => r.resident_label)).toEqual(["Mar"]);
  });
});

describe("settling names before moving on", () => {
  it("commits every name still being typed, and merges a same-name row", () => {
    const first = person({}, "Mary", { status: "met" });
    const a = addBlankRow(first.map, "r1");
    let m = changeRow(a.map, a.key, { resident_label: "mary ", status: "needs_attention" });
    const b = addBlankRow(m, "r1");
    m = changeRow(b.map, b.key, { resident_label: "Jose", status: "met" });
    expect(answersToArray(m).map((r) => r.resident_label)).toEqual(["Mary"]); // neither pending name is sendable yet
    const r = commitAllNames(m);
    expect(rowsOf(r.map, "r1")).toHaveLength(2); // Mary (reused) and Jose
    expect(r.drop).toEqual([a.key]);
    expect(answersToArray(r.map).map((x) => [x.resident_label, x.status])).toEqual([["Mary", "needs_attention"], ["Jose", "met"]]);
  });
  it("changes nothing when every name is settled", () => {
    const m = person({}, "Mary", { status: "met" }).map;
    expect(commitAllNames(m).map).toBe(m);
  });
});

describe("the same name is the same row (the unique rule is never hit)", () => {
  it("a second row typed as the same name, in another case with spaces, reuses the first", () => {
    const first = person({}, "Mary", { status: "met" });
    const a = addBlankRow(first.map, "r1");
    const typed = changeRow(a.map, a.key, { resident_label: "  mARY " });
    const c = commitName(typed, a.key);
    expect(c.reused).toBe(true);
    expect(c.droppedKey).toBe(a.key);
    expect(c.key).toBe(first.key);
    expect(rowsOf(c.map, "r1")).toHaveLength(1);
    expect(c.map[first.key].status).toBe("met"); // the first row's answer is kept
  });
  it("if the new row was already answered, that newer answer is the one kept", () => {
    const first = person({}, "Mary", { status: "met" });
    const a = addBlankRow(first.map, "r1");
    let m = changeRow(a.map, a.key, { resident_label: "mary", status: "not_met", note: "new" });
    m = commitName(m, a.key).map;
    expect(rowsOf(m, "r1")).toHaveLength(1);
    expect(answersToArray(m)).toEqual([expect.objectContaining({ resident_label: "Mary", status: "not_met", note: "new" })]);
  });
  it("two rows that somehow share a name are sent as one answer, never two", () => {
    let m = {};
    for (const id of ["a", "b"]) {
      m[rowKey("r1", id)] = { item_id: "r1", row_id: id, resident_label: id === "a" ? "Mary" : "mary ", status: "met", named: true, photo_paths: [] };
    }
    expect(answersToArray(m)).toHaveLength(1);
  });
  it("the same name on a different item is a different row", () => {
    let m = person({}, "Mary", { status: "met" }).map;
    const other = addBlankRow(m, "r2");
    const typed = changeRow(other.map, other.key, { resident_label: "Mary" });
    expect(commitName(typed, other.key).reused).toBe(false);
  });
});

describe("removing a row", () => {
  it("a never-saved row is deleted outright and nothing is sent for it", () => {
    const p = person({}, "Tom", { status: "met" });
    const r = removeRow(p.map, p.key);
    expect(r.deleted).toBe(true);
    expect(r.map[p.key]).toBeUndefined();
    expect(answersToArray(r.map)).toEqual([]);
  });
  it("a saved row is re-saved as N/A, hidden, with its note, photos and urgent flag cleared", () => {
    const p = person({}, "Mary", { status: "needs_attention", note: "x", urgent: true, photo_paths: ["w/a.jpg"] });
    const saved = saveAll(p.map);
    const r = removeRow(saved, p.key);
    expect(r.deleted).toBe(false);
    expect(visibleRows(r.map, "r1")).toEqual([]);
    expect(answersToArray(r.map)).toEqual([{ item_id: "r1", status: "na", note: "", urgent: false, photo_paths: [], resident_label: "Mary" }]);
  });
  it("a saved name is locked: a name change is ignored", () => {
    const p = person({}, "Mary", { status: "met" });
    const saved = saveAll(p.map);
    expect(saved[p.key].saved).toBe(true);
    const typed = changeRow(saved, p.key, { resident_label: "Marie" });
    expect(typed[p.key].resident_label).toBe("Mary");
    expect(commitName(typed, p.key).map[p.key].resident_label).toBe("Mary");
  });
  it("a name removed as N/A and then added again reuses the same row, unanswered", () => {
    const p = person({}, "Mary", { status: "met", note: "old" });
    const removed = removeRow(saveAll(p.map), p.key).map;
    const a = addBlankRow(removed, "r1");
    const typed = changeRow(a.map, a.key, { resident_label: " MARY" });
    const c = commitName(typed, a.key);
    expect(c.reused).toBe(true);
    expect(c.restored).toBe(true);
    expect(c.key).toBe(p.key);
    expect(rowsOf(c.map, "r1")).toHaveLength(1);
    expect(visibleRows(c.map, "r1")).toHaveLength(1);
    expect(c.map[p.key].saved).toBe(true);
    expect(c.map[p.key].status).toBeUndefined();
    expect(c.map[p.key].note).toBe("");
    // answering it again sends one Mary row, not two
    const answered = answerRow(c.map, c.key, { status: "met" }).map;
    expect(answersToArray(answered)).toEqual([expect.objectContaining({ resident_label: "Mary", status: "met" })]);
  });
});

describe("every row of an item removed", () => {
  const items = [PERSON, PLAIN];
  const allGone = () => {
    let m = mergeAnswer({}, "p1", { status: "met" });
    const a = person(m, "Mary", { status: "met" });
    const b = person(a.map, "Jose", { status: "not_met" });
    m = saveAll(b.map);
    m = removeRow(m, a.key).map;
    m = removeRow(m, b.key).map;
    return m;
  };
  it("the item lists nobody and says so", () => {
    expect(visibleRows(allGone(), "r1")).toEqual([]);
    expect(EMPTY_PERSON_ITEM).toBe("No one is listed. This item stays unanswered. You can still submit.");
  });
  it("it does not block moving on or Submit: no blocker is raised", () => {
    expect(firstBlocker(items, allGone())).toBeNull();
    expect(firstBlocker([PERSON], {})).toBeNull(); // and an item nobody ever listed is the same
  });
  it("it counts as one unanswered item, and the item is not 'done'", () => {
    const c = reviewCounts(items, allGone());
    expect(c).toMatchObject({ met: 1, unanswered: 1, na: 0, not_met: 0 });
    expect(itemDone(PERSON, allGone())).toBe(false);
    expect(sectionProgress(items, allGone())).toEqual({ done: 1, total: 2 });
  });
  it("the saved rows still go to the database as N/A (so no task is made from them at Submit)", () => {
    const sent = answersToArray(allGone());
    expect(sent.filter((r) => r.item_id === "r1").map((r) => r.status)).toEqual(["na", "na"]);
  });
});

describe("counts, progress and blockers on person items", () => {
  it("counts each person once", () => {
    let m = person({}, "Mary", { status: "met" }).map;
    m = person(m, "Jose", { status: "needs_attention", urgent: true }).map;
    m = person(m, "Ann", {}).map; // named, not answered
    expect(reviewCounts([PERSON], m)).toMatchObject({ met: 1, needs_attention: 1, unanswered: 1, urgent: 1 });
  });
  it("an item is done only when someone is listed and everyone listed is answered", () => {
    let m = person({}, "Mary", { status: "met" }).map;
    expect(itemDone(PERSON, m)).toBe(true);
    m = person(m, "Jose", {}).map;
    expect(itemDone(PERSON, m)).toBe(false);
  });
  it("blocks a row with an answer and no name, and two rows with one name", () => {
    const a = addBlankRow({}, "r1");
    const m = answerRow(a.map, a.key, { status: "met" }).map;
    expect(firstBlocker([PERSON], m).message).toBe("Type a first name or room for this row.");
    const dup = { x: { key: "x", status: "met", resident_label: "Mary" }, y: { key: "y", status: "met", resident_label: " mary" } };
    expect(rowBlocker(PERSON, dup.x, Object.values(dup))).toBe("Another row on this item already has this name.");
  });
  it("applies the photo rule to each person", () => {
    const REQ = { id: "r1", per_resident: true, photo_requirement: "required" };
    const m = person({}, "Mary", { status: "met" }).map;
    expect(firstBlocker([REQ], m).message).toMatch(/photo/);
    const ok = person({}, "Mary", { status: "met", photo_paths: ["w/a.jpg"] }).map;
    expect(firstBlocker([REQ], ok)).toBeNull();
    expect(itemBlocker(REQ, { status: "met" })).toMatch(/photo/);
  });
});

describe("saving: what was sent, what stays queued, and a row removed while it was being sent", () => {
  it("clearSent keeps a row that changed while the save was in flight", () => {
    const a = { status: "met" }; const b = { status: "met" };
    const snapshot = { k1: a, k2: b };
    const dirty = { k1: a, k2: { status: "not_met" } }; // k2 changed after the snapshot
    expect(clearSent(dirty, snapshot)).toEqual({ k2: { status: "not_met" } });
  });
  it("markSaved locks only rows that were sent under the name that is still on screen", () => {
    const p = person({}, "Mary", { status: "met" });
    const snapshot = p.map;
    const renamed = changeRow(p.map, p.key, { resident_label: "Marie" }); // typed while the save was in flight
    const out = markSaved(renamed, snapshot);
    expect(out[p.key].saved).toBeFalsy();
    expect(markSaved(p.map, snapshot)[p.key].saved).toBe(true);
  });
  it("a row deleted while it was being sent comes back as a hidden N/A row to send next", () => {
    const p = person({}, "Mary", { status: "met" });
    const snapshot = p.map;
    const current = removeRow(p.map, p.key).map; // not saved yet at that moment, so it was deleted
    const t = orphanTombstones(snapshot, current);
    expect(Object.keys(t)).toEqual([p.key]);
    expect(answersToArray(t)).toEqual([expect.objectContaining({ resident_label: "Mary", status: "na", urgent: false })]);
    expect(visibleRows({ ...current, ...t }, "r1")).toEqual([]);
  });
  it("a row renamed while it was being sent leaves the old name as a hidden N/A row", () => {
    const p = person({}, "Mary", { status: "met" });
    const renamed = changeRow(p.map, p.key, { resident_label: "Marie" });
    const t = orphanTombstones(p.map, renamed);
    expect(Object.values(t).map((r) => r.resident_label)).toEqual(["Mary"]);
    expect(Object.values(t)[0].status).toBe("na");
  });
  it("nothing is orphaned when the row is still there under the name that was sent", () => {
    const p = person({}, "Mary", { status: "met" });
    expect(orphanTombstones(p.map, p.map)).toEqual({});
  });
});

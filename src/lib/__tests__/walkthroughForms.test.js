// Forms (Stage 4, owner rules 2026-12-18): the pure rules behind the Forms section, pinned against the migration's own text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  isFormItem, isCaregiverFileItem, isResidentItem, FORM_CHOICES, FORM_ISSUE_LABEL, formChoiceOf, tickTag, caregiverFileNames,
  residentNames, CAREGIVER, mapRows, rowItemsOf,
} from "@/lib/walkthroughResidents";
import { answersToArray, addBlankRow, changeRow, commitName } from "@/lib/walkthroughAnswers";
import { findings, findingLabel } from "@/lib/walkthroughWrap";

const MIG = readFileSync("supabase/migrations/20261218160500_walkthrough_forms_choices.sql", "utf8");
const res = { id: "a", code: "F01-602", label: "LIC 602", per_resident: true, category: "files" };
const care = { id: "b", code: "F02-CPR", label: "CPR", per_resident: true, category: "files" };
const home = { id: "c", code: "F04", label: "Emergency plan", per_resident: false, category: "safety" };
const bath = { id: "d", code: "P21B", label: "Hot water", per_resident: true };

describe("which items are forms, and whose", () => {
  it("F01- items are residents' files, F02- items are caregivers' files, the rest are not forms", () => {
    expect([isFormItem(res), isFormItem(care), isFormItem(home), isFormItem(bath)]).toEqual([true, true, false, false]);
    expect([isResidentItem(res), isResidentItem(care), isResidentItem(bath)]).toEqual([true, false, false]);
    expect([isCaregiverFileItem(res), isCaregiverFileItem(care)]).toEqual([false, true]);
    expect(rowItemsOf([res, care, home, bath]).map((i) => i.id)).toEqual(["d"]);
  });
  it("the old one-question F01 / F02 items are not forms (they are switched off by the migration)", () => {
    expect(isFormItem({ code: "F01", per_resident: true })).toBe(false);
    expect(isFormItem({ code: "F02", per_resident: true })).toBe(false);
    expect(MIG).toMatch(/set active = false[\s\S]*'F01', 'F02'/);
  });
});

describe("the choices", () => {
  it("Missing and Out of date are Not met, Worn is Needs attention, N/A has no form_issue", () => {
    expect(FORM_CHOICES.map((c) => [c.key, c.status, c.form_issue])).toEqual([
      ["missing", "not_met", "missing"], ["out_of_date", "not_met", "out_of_date"], ["worn", "needs_attention", "worn"], ["na", "na", null],
    ]);
  });
  it("the form_issue values are exactly the database's CHECK list", () => {
    const m = MIG.match(/form_issue in \(([^)]*)\)/);
    const sql = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
    expect(Object.keys(FORM_ISSUE_LABEL).sort()).toEqual(sql);
  });
  it("formChoiceOf and tickTag read the answer", () => {
    expect(formChoiceOf({ status: "not_met", form_issue: "out_of_date" })).toBe("out_of_date");
    expect(formChoiceOf({ status: "na" })).toBe("na");
    expect(formChoiceOf({ status: "not_met" })).toBe(null);
    expect(formChoiceOf({})).toBe(null);
    expect(tickTag(res, { status: "needs_attention", form_issue: "worn" })).toBe("Worn");
    expect(tickTag(res, { status: "not_met" })).toBe("Not met");
    expect(tickTag(res, { status: "met" })).toBe(null);
    expect(tickTag(home, { status: "not_met", form_issue: "missing" })).toBe("Not met");
  });
});

describe("sending", () => {
  const row = (map, item, name, patch) => {
    const r = addBlankRow(map, item.id);
    const c = commitName(changeRow(r.map, r.key, { resident_label: name }), r.key);
    return changeRow(c.map, c.key, patch);
  };
  it("form_issue goes with the answer; an answer without one sends none", () => {
    let m = row({}, res, "Mary", { status: "not_met", form_issue: "missing" });
    m = row(m, care, "Ana P.", { status: "met", form_issue: null });
    const wire = answersToArray(m);
    expect(wire.find((w) => w.item_id === "a")).toEqual(expect.objectContaining({ form_issue: "missing", resident_label: "Mary" }));
    expect("form_issue" in wire.find((w) => w.item_id === "b")).toBe(false);
  });
});

describe("caregiverFileNames: on shift today plus 2 at random", () => {
  const pool = ["1", "2", "3", "4", "5", "6"].map((id) => ({ id, first: `P${id}`, last: `Last${id}` }));
  it("everyone on shift, then exactly 2 more, as First L.", () => {
    const out = caregiverFileNames([{ id: "9", first: "Ana", last: "perez" }], pool, "wt-1");
    expect(out[0]).toBe("Ana P.");
    expect(out).toHaveLength(3);
    for (const n of out.slice(1)) expect(n).toMatch(/^P\d L\.$/);
  });
  it("the same walkthrough always picks the same 2; someone on shift is never picked twice", () => {
    expect(caregiverFileNames([], pool, "wt-1")).toEqual(caregiverFileNames([], [...pool].reverse(), "wt-1"));
    const on = [pool[0]];
    const out = caregiverFileNames(on, pool, "wt-2");
    expect(out.filter((n) => n === "P1 L.")).toHaveLength(1);
    expect(out).toHaveLength(3);
  });
  it("a small home gives what it has; nobody gives nobody", () => {
    expect(caregiverFileNames([], pool.slice(0, 1), "x")).toEqual(["P1 L."]);
    expect(caregiverFileNames([], [], "x")).toEqual([]);
  });
});

describe("the map and the wrap-up", () => {
  const answers = {};
  let m = answers;
  const add = (item, name, patch) => {
    const r = addBlankRow(m, item.id);
    const c = commitName(changeRow(r.map, r.key, { resident_label: name }), r.key);
    m = changeRow(c.map, c.key, patch);
  };
  add(res, "Mary", { status: "not_met", form_issue: "out_of_date" });
  add(care, "Ana P.", { status: "needs_attention", form_issue: "worn" });
  add(care, "Ben T.", { status: "met" });
  const sections = [{ section: "forms", label: "Forms", items: [res, care, home] }];
  it("the map counts residents and caregivers apart", () => {
    expect(residentNames(sections[0].items, m, CAREGIVER)).toEqual(["Ana P.", "Ben T."]);
    expect(mapRows(sections, m)[0].count).toBe("1 resident · 2 caregivers");
  });
  it("a form finding reads like its task: Resident file: LIC 602 (Out of date)", () => {
    expect(findings(sections, m).map((f) => f.label)).toEqual(["Resident file: LIC 602 (Out of date)", "Caregiver file: CPR (Worn)"]);
    expect(findingLabel(home, {})).toBe("Emergency plan");
    expect(MIG).toContain("'Resident file: '");
    expect(MIG).toContain("'Caregiver file: '");
  });
});

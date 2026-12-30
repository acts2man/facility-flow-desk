// The client's photo verdicts must equal the SERVER's for every (requirement x status x photo) combination in PR #1462's proof matrix
// (supabase/tests/walkthrough_photo_rule/01_matrix.sql: 3 settings x 4 statuses x with/without a photo = 24 cases).
//
// Where the server's verdict comes from, in this order of trust:
//   1. supabase/tests/walkthrough_photo_rule/PROOF_RESULT.txt: the lines a real PostgreSQL 16 run of that matrix printed
//      ("<requirement> + <status> + <photo|nophoto> -> ALLOWED|BLOCKED"), parsed here, not retyped.
//   2. serverVerdict() below: the migration's one condition written out in JavaScript. It is checked against (1) for every line (1)
//      has, and its SQL text is checked against the migration, so a change to either side of the rule fails here.
// Then the client (itemBlocker, via the screen's own functions) is compared with it for all 24 combinations.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  PHOTO_REQUIREMENTS, itemBlocker, photoMissing, missingRequiredPhoto, firstBlocker, PHOTO_BLOCKER_MESSAGE,
} from "@/lib/walkthroughAnswers";

const STATUSES = ["met", "needs_attention", "not_met", "na"];
const ROOT = process.cwd();
const migrationText = () => {
  const dir = join(ROOT, "supabase", "migrations");
  const f = readdirSync(dir).filter((n) => n.includes("walkthrough_photo_required_if_problem"));
  expect(f.length).toBe(1);
  return readFileSync(join(dir, f[0]), "utf8");
};

// walkthrough_submit's photo condition, verbatim in meaning:
//   a.status <> 'na' and cardinality(a.photo_paths) = 0
//   and (i.photo_requirement = 'required' or (i.photo_requirement = 'required_if_problem' and a.status in ('needs_attention','not_met')))
// plus (20261230190500) every active 'always' item needs an answer with a photo, whatever the status, N/A included.
function serverVerdict(req, status, hasPhoto) {
  if (req === "always") return hasPhoto ? "ALLOWED" : "BLOCKED";
  const blocked = status !== "na" && !hasPhoto
    && (req === "required" || (req === "required_if_problem" && ["needs_attention", "not_met"].includes(status)));
  return blocked ? "BLOCKED" : "ALLOWED";
}

describe("the server oracle is the one #1462 proved", () => {
  it("serverVerdict() reproduces every case line in PROOF_RESULT.txt", () => {
    const txt = readFileSync(join(ROOT, "supabase/tests/walkthrough_photo_rule/PROOF_RESULT.txt"), "utf8");
    const lines = [...txt.matchAll(/^PASS\|(?:\([a-z]\) )?(optional|required|required_if_problem) \+ (met|needs_attention|not_met|na) \+ (photo|nophoto) -> (ALLOWED|BLOCKED)$/gm)];
    // 8 'required' lines + 8 'required_if_problem' lines are printed one by one; the 8 'optional' cases are summarised as "never blocks".
    expect(lines.length).toBe(16);
    for (const m of lines) expect(serverVerdict(m[1], m[2], m[3] === "photo"), m[0]).toBe(m[4]);
    expect(txt).toMatch(/PASS\|\(c\) 'optional' never blocks \(8 cases\)/);
    expect(txt).toMatch(/PASS\|24 cases ran after the migration/);
  });
  it("the migration's SQL condition says what serverVerdict() says", () => {
    const sql = migrationText();
    expect(sql).toMatch(/a\.status <> 'na' and cardinality\(a\.photo_paths\) = 0/);
    expect(sql).toMatch(/i\.photo_requirement = 'required'\s*\n\s*or \(i\.photo_requirement = 'required_if_problem' and a\.status in \('needs_attention', 'not_met'\)\)/);
  });
});

describe("the 'always' setting (front / back main photo) is the one 20261230190500 proved", () => {
  it("serverVerdict() reproduces every 'always' line in that proof", () => {
    const txt = readFileSync(join(ROOT, "supabase/tests/walkthrough_photos_food_monthly/PROOF_RESULT.txt"), "utf8");
    const lines = [...txt.matchAll(/^PASS\|always \+ (met|needs_attention|not_met|na) \+ (photo|no photo) -> (ALLOWED|BLOCKED)$/gm)];
    expect(lines.length).toBe(8);
    for (const m of lines) expect(serverVerdict("always", m[1], m[2] === "photo"), m[0]).toBe(m[3]);
    expect(txt).toMatch(/PASS\|the 24 old cases give the same verdict and message/);
    expect(txt).toMatch(/ALL CHECKS PASSED/);
  });
  it("the migration's SQL refuses an 'always' item with no photo, any status", () => {
    const dir = join(ROOT, "supabase", "migrations");
    const f = readdirSync(dir).filter((n) => n.includes("walkthrough_photos_food_monthly"));
    expect(f.length).toBe(1);
    const sql = readFileSync(join(dir, f[0]), "utf8");
    expect(sql).toMatch(/i\.active and i\.photo_requirement = 'always'\s*\n\s*and not exists \(select 1 from public\.walkthrough_answer a\s*\n\s*where a\.walkthrough_id = w\.id and a\.item_id = i\.id and coalesce\(cardinality\(a\.photo_paths\), 0\) > 0\)/);
  });
});

describe("the client equals the server for all 32 cases", () => {
  const rows = [];
  for (const req of PHOTO_REQUIREMENTS) for (const status of STATUSES) for (const hasPhoto of [false, true]) rows.push([req, status, hasPhoto]);
  it("covers exactly 32 combinations", () => expect(rows.length).toBe(32));
  for (const [req, status, hasPhoto] of rows) {
    it(`${req} + ${status} + ${hasPhoto ? "photo" : "nophoto"}`, () => {
      const item = { id: "i1", photo_requirement: req };
      const answer = { status, photo_paths: hasPhoto ? ["w/a.jpg"] : [] };
      const expected = serverVerdict(req, status, hasPhoto);
      const client = itemBlocker(item, answer) === PHOTO_BLOCKER_MESSAGE ? "BLOCKED" : "ALLOWED";
      expect(client).toBe(expected);
      expect(photoMissing(item, answer) ? "BLOCKED" : "ALLOWED").toBe(expected);
      // and the list that stops Continue / Submit
      expect(missingRequiredPhoto([item], { i1: answer }).length > 0 ? "BLOCKED" : "ALLOWED").toBe(expected);
      expect(firstBlocker([item], { i1: answer }) ? "BLOCKED" : "ALLOWED").toBe(expected);
    });
  }
});

describe("what did NOT change", () => {
  const item = (req) => ({ id: "i1", photo_requirement: req });
  it("'required' + Met / Needs attention / Not met with no photo still block", () => {
    for (const s of ["met", "needs_attention", "not_met"]) expect(itemBlocker(item("required"), { status: s, photo_paths: [] })).toBe(PHOTO_BLOCKER_MESSAGE);
  });
  it("'required' still owes its photo before the item is answered (the server only sees answered items; this is the screen's old behaviour)", () => {
    expect(missingRequiredPhoto([item("required")], {}).length).toBe(1);
  });
  it("'required_if_problem' and 'optional' give the same verdicts they gave before N/A was aligned", () => {
    const before = { optional: [0, 0, 0, 0], required_if_problem: [0, 1, 1, 0] }; // met, needs_attention, not_met, na (1 = blocked, no photo)
    for (const [req, row] of Object.entries(before)) {
      STATUSES.forEach((s, k) => expect(photoMissing(item(req), { status: s, photo_paths: [] }), `${req} ${s}`).toBe(!!row[k]));
    }
  });
});

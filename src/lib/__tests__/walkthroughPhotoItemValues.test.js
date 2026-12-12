// The item-values migration says exactly what the owner decided, and nothing else.
// The behaviour proof is SQL: supabase/tests/walkthrough_photo_item_values/run_local_proof.sh (24 pass, 0 fail).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PHOTO_REQUIRED, PHOTO_REQUIRED_IF_PROBLEM, PHOTO_OPTIONAL } from "@/lib/walkthroughAnswers";

const ROOT = process.cwd();
const one = (dir, part) => {
  const f = readdirSync(join(ROOT, dir)).filter((n) => n.includes(part));
  expect(f.length, `exactly one *${part}* in ${dir}`).toBe(1);
  return { name: f[0], sql: readFileSync(join(ROOT, dir, f[0]), "utf8") };
};
const mig = one("supabase/migrations", "walkthrough_photo_item_values");
const rb = one("supabase/rollbacks", "rollback_walkthrough_photo_item_values");

const ALWAYS = ["P21", "P22", "P39"];
const IF_PROBLEM = ["P18", "P33", "P34", "P40"];
const STAY_OPTIONAL = ["P14", "P19"];

describe("which items need a photo", () => {
  it("the owner's three lists, and nothing in two of them", () => {
    expect(ALWAYS.length + IF_PROBLEM.length).toBe(7);
    expect(new Set([...ALWAYS, ...IF_PROBLEM, ...STAY_OPTIONAL]).size).toBe(9);
    expect(ALWAYS.filter((c) => IF_PROBLEM.includes(c))).toEqual([]);
  });
  it(`sets ${ALWAYS.join(", ")} to '${PHOTO_REQUIRED}'`, () => {
    expect(mig.sql).toMatch(new RegExp(`set photo_requirement = '${PHOTO_REQUIRED}'\\s*\\n\\s*where code in \\('P21', 'P22', 'P39'\\)`));
  });
  it(`sets ${IF_PROBLEM.join(", ")} to '${PHOTO_REQUIRED_IF_PROBLEM}'`, () => {
    expect(mig.sql).toMatch(new RegExp(`set photo_requirement = '${PHOTO_REQUIRED_IF_PROBLEM}'\\s*\\n\\s*where code in \\('P18', 'P33', 'P34', 'P40'\\)`));
  });
  it("names P14 and P19 only to check they stay optional, never to change them", () => {
    for (const c of STAY_OPTIONAL) {
      expect(mig.sql).toContain(`'${c}'`);                                      // the code appears
      expect(mig.sql).not.toMatch(new RegExp(`set photo_requirement = '(?!${PHOTO_OPTIONAL})[a-z_]+'[^;]*${c}`));
    }
    expect(mig.sql).toMatch(/P14=optional,P19=optional/);
    expect(mig.sql).toMatch(/P14 and P19 must stay optional/);
  });
  it("fails unless exactly 3 + 4 = 7 rows were updated", () => {
    expect(mig.sql).toMatch(/n_req <> 3 or n_ifp <> 4/);
    expect(mig.sql).toMatch(/expected to update exactly 3 \+ 4 = 7 rows/);
    expect(mig.sql).toMatch(/get diagnostics n_req = row_count/);
    expect(mig.sql).toMatch(/get diagnostics n_ifp = row_count/);
  });
  it("checks afterwards that the non-optional items are exactly those seven", () => {
    expect(mig.sql).toContain("'P18=required_if_problem,P21=required,P22=required,P33=required_if_problem,P34=required_if_problem,P39=required,P40=required_if_problem'");
  });
  it("refuses to run if a code is missing, inactive or renamed (the 'stop if one differs' check)", () => {
    expect(mig.sql).toMatch(/refusing to run\. These items are not what this migration was written against/);
    expect(mig.sql).toMatch(/when i\.id is null\s+then 'no such item'/);
    expect(mig.sql).toMatch(/when not i\.active\s+then 'the item is not active'/);
    expect(mig.sql).toMatch(/when i\.label <> c\.label then 'the label is now/);
    for (const c of [...ALWAYS, ...IF_PROBLEM, ...STAY_OPTIONAL]) expect(mig.sql, c).toContain(`('${c}', '`);
  });
  it("is data only: two UPDATEs of one column, and no DDL, no other table, no function", () => {
    const bare = mig.sql.replace(/^--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
    expect(bare.match(/update public\.walkthrough_item set photo_requirement/g)?.length).toBe(2);
    expect(bare).not.toMatch(/\b(create|alter|drop|truncate|grant|revoke|insert\s+into|delete\s+from)\b/i);
    expect(bare).not.toMatch(/public\.(?!walkthrough_item\b)[a-z_]+/);
  });
  it("the rollback sets exactly those seven back to optional and nothing else", () => {
    expect(rb.sql).toMatch(/set photo_requirement = 'optional'\s*\n\s*where code in \('P18', 'P21', 'P22', 'P33', 'P34', 'P39', 'P40'\)/);
    expect(rb.sql).toMatch(/expected to update exactly 7 rows/);
    expect(rb.sql).toMatch(/some item is still not optional/);
    const bare = rb.sql.replace(/^--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
    expect(bare.match(/update public\.walkthrough_item/g)?.length).toBe(1);
    expect(bare).not.toMatch(/\b(create|alter|drop|truncate|grant|revoke|insert\s+into|delete\s+from)\b/i);
  });
  it("its stamp is later than the ability migration's, so the merge order is forced", () => {
    const ability = readdirSync(join(ROOT, "supabase/migrations")).find((n) => n.includes("walkthrough_photo_required_if_problem"));
    expect(ability).toBeTruthy();
    expect(mig.name.slice(0, 14) > ability.slice(0, 14)).toBe(true);
    expect(mig.name.slice(0, 14) > "20261211133000").toBe(true);  // the live ledger max, read 2026-12-11
  });
});

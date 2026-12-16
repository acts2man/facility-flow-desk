// P21 (hot water): urgent above 120 or below 105, Met from 105 to 120. Owner decision 2026-12-07.
// File checks only (no database): the migration touches exactly one row and two columns, the rollback restores the seed's exact
// text, and the seed migration itself is left alone. The behaviour proof is supabase/tests/walkthrough_p21_hot_water/ (rolled back, live).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");
const MIG = join(ROOT, "supabase", "migrations");
const ROLL = join(ROOT, "supabase", "rollbacks");

const NEW_TEXT = "Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.";
const OLD_TEXT = "Photo of the thermometer display. Above 120: urgent. Below 105: Maintenance task, not urgent. 105 to 120: Met.";

const only = (dir, suffix) => {
  const f = readdirSync(dir).filter((n) => n.endsWith(suffix));
  expect(f, `exactly one *${suffix} in ${dir}`).toHaveLength(1);
  return { name: f[0], sql: readFileSync(join(dir, f[0]), "utf8") };
};
// SQL with its comment lines removed, so a word in a comment cannot satisfy or fail a check.
const code = (sql) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("P21 hot water urgency migration", () => {
  const mig = only(MIG, "_walkthrough_p21_hot_water_urgent.sql");
  const roll = only(ROLL, "_rollback_walkthrough_p21_hot_water_urgent.sql");
  const seed = readFileSync(join(MIG, readdirSync(MIG).find((n) => n.endsWith("_walkthrough_item_seed.sql"))), "utf8");

  it("file names carry a 14-digit stamp and the rollback uses the same one", () => {
    expect(mig.name).toMatch(/^\d{14}_walkthrough_p21_hot_water_urgent\.sql$/);
    expect(roll.name.slice(0, 14)).toBe(mig.name.slice(0, 14));
  });

  it("sets the new hint text and force_urgent on code P21 and nothing else", () => {
    const sql = code(mig.sql);
    expect(sql).toContain(`then_text    = '${NEW_TEXT}'`);
    expect(sql).toMatch(/force_urgent = true/);
    expect(sql.match(/\bupdate\s+public\.walkthrough_item\b/gi)).toHaveLength(1);
    expect(sql).toMatch(/where code = 'P21';/);
    // exactly two columns are assigned
    const assigned = [...sql.matchAll(/^\s*(?:set\s+)?([a-z_]+)\s*=\s*(?:'|true|false)/gim)].map((m) => m[1]);
    expect(assigned).toEqual(["then_text", "force_urgent"]);
  });

  it("refuses to run unless exactly one row was updated", () => {
    const sql = code(mig.sql);
    expect(sql).toMatch(/get diagnostics n = row_count/);
    expect(sql).toMatch(/if n <> 1 then\s+raise exception/);
  });

  it("is data only: no schema, function, trigger, grant, insert, delete or other table", () => {
    const sql = code(mig.sql).toLowerCase();
    for (const bad of ["create ", "alter ", "drop ", "grant ", "revoke ", "insert ", "delete ", "truncate ", "cron.", "security definer"]) {
      expect(sql.includes(bad), bad).toBe(false);
    }
    expect(sql.match(/public\.[a-z_]+/g).every((t) => t === "public.walkthrough_item")).toBe(true);
  });

  it("new text says urgent on both sides and never says 'not urgent'", () => {
    expect(NEW_TEXT.toLowerCase()).not.toContain("not urgent");
    expect(NEW_TEXT).toMatch(/Above 120 or below 105: urgent\. 105 to 120: Met\./);
  });

  it("the rollback restores the seed's exact text and force_urgent = false, on P21 only", () => {
    const seedRow = seed.split("\n").find((l) => l.startsWith("  ('P21',"));
    expect(seedRow).toBeTruthy();
    expect(seedRow.endsWith(`'${OLD_TEXT}'),`)).toBe(true); // the seed's last column is then_text
    const sql = code(roll.sql);
    expect(sql).toContain(`then_text    = '${OLD_TEXT}'`);
    expect(sql).toMatch(/force_urgent = false/);
    expect(sql).toMatch(/where code = 'P21';/);
    expect(sql.match(/\bupdate\s+public\.walkthrough_item\b/gi)).toHaveLength(1);
  });

  it("the seed migration still carries the old text (it is pinned byte for byte by the S2 file checks, so it is not edited)", () => {
    expect(seed).toContain(OLD_TEXT);
  });
});

// The guided-visit switch (overseer_rule 'page_open.visit_guide') ships "false" and is flipped only by the owner, by hand, outside this repository's
// merge flow: nothing committed under supabase/migrations or src may turn it on. The two SQL files in supabase/tests/guided_visit are the dry run
// (always rolled back) and the one-statement commit that the owner runs himself.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
function walk(dir, keep, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== "__tests__") walk(rel, keep, out); } else if (keep(rel)) out.push(rel);
  }
  return out;
}

describe("page_open.visit_guide is never turned on by committed code", () => {
  it("no migration writes the switch, and the one seed row says \"false\"", () => {
    const files = walk("supabase/migrations", (f) => f.endsWith(".sql"));
    const writers = [];
    const seeds = [];
    for (const f of files) {
      for (const stmt of read(f).replace(/--[^\n]*/g, "").split(";")) {
        if (!/visit_guide/.test(stmt)) continue;
        if (/\bupdate\s+(public\.)?overseer_rule\b/i.test(stmt) || /overseer_rule_set/i.test(stmt)) writers.push(f);
        for (const m of stmt.matchAll(/\(\s*'page_open\.visit_guide'\s*,\s*('[^']*'(?:::jsonb)?)/g)) seeds.push([f, m[1]]);
      }
    }
    expect(writers).toEqual([]);
    expect(seeds.length).toBeGreaterThan(0);
    for (const [, v] of seeds) expect(v).toBe(`'"false"'::jsonb`);
  });
  it("no screen or library code writes an overseer rule", () => {
    const files = walk("src", (f) => /\.(jsx?|tsx?)$/.test(f));
    expect(files.filter((f) => /overseer_rule_set|from\(["']overseer_rule["']\)/.test(read(f)))).toEqual([]);
  });
  it("the only code that names the switch is the entry, which only READS it", () => {
    const files = walk("src", (f) => /\.(jsx?|tsx?)$/.test(f)).filter((f) => /visit_guide/.test(read(f)));
    expect(files).toEqual([path.join("src", "components", "overseer", "WalkthroughEntry.jsx")]);
    expect(read(files[0])).toMatch(/pageOpen\(rules, VISIT_GUIDE_PAGE\)/);
  });
  it("the commit file is outside migrations and is exactly one update of that one row", () => {
    expect(fs.existsSync(path.join(root, "supabase/migrations/02_switch_commit.sql"))).toBe(false);
    const sql = read("supabase/tests/guided_visit/02_switch_commit.sql").replace(/--[^\n]*/g, "").trim();
    expect(sql).toBe(`update public.overseer_rule set value = '"true"'::jsonb, updated_at = now() where key = 'page_open.visit_guide';`);
  });
  it("the dry run always ends in RAISE EXCEPTION and names the same row", () => {
    const sql = read("supabase/tests/guided_visit/01_switch_dry_run.sql");
    expect(sql).toMatch(/raise exception 'DRY RUN, rolled back/);
    expect(sql).not.toMatch(/\bcommit\b\s*;/i);
    expect((sql.match(/update public\.overseer_rule/g) || []).length).toBe(1);
    expect(sql).toMatch(/where key = 'page_open\.visit_guide'/);
  });
});

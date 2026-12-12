// Text pins for the 2026-12-12 walkthrough build: the exterior / hot-water items (inactive), the one-row P23 change, the Today carry-over,
// and the two hand-run statements. The live behaviour was shown by rolled-back runs (see the PR body); these keep the files honest.
import { describe, it, expect } from "vitest";
import fs from "node:fs";

const read = (p) => fs.readFileSync(p, "utf8");
const strip = (s) => s.replace(/--[^\n]*/g, "");
const ITEMS = "supabase/migrations/20261212161000_walkthrough_exterior_and_hot_water_items.sql";
const ITEMS_RB = "supabase/rollbacks/20261212161000_rollback_walkthrough_exterior_and_hot_water_items.sql";
const TODAY = "supabase/migrations/20261212161500_overseer_today_carry_over.sql";
const TODAY_RB = "supabase/rollbacks/20261212161500_rollback_overseer_today_carry_over.sql";
const P23 = "supabase/migrations/20261212162000_walkthrough_p23_photo_if_problem.sql";
const P23_RB = "supabase/rollbacks/20261212162000_rollback_walkthrough_p23_photo_if_problem.sql";

describe("exterior and hot-water items", () => {
  const sql = strip(read(ITEMS));
  const rows = [...sql.matchAll(/^\s*\('([A-Z0-9]+)',\s*'([a-z_]+)',\s*'([^']*)',\s*(\d+),/gm)];
  it("adds exactly 13 items: the two water items and X01 to X11", () => {
    expect(rows.map((r) => r[1])).toEqual(["P21K", "P21B", ...Array.from({ length: 11 }, (_, i) => `X${String(i + 1).padStart(2, "0")}`)]);
    expect(rows.filter((r) => r[2] === "exterior").length).toBe(11);
  });
  it("every new row is inserted INACTIVE, and re-running can never switch one off or change one", () => {
    expect(sql).toMatch(/on conflict \(code\) do nothing/);
    const body = sql.slice(sql.indexOf("\nvalues"), sql.indexOf("on conflict"));
    const chunks = body.split(/\n  \('(?=[A-Z0-9]+',)/).slice(1);
    expect(chunks.length).toBe(13);
    for (const c of chunks) expect(c.trim()).toMatch(/,\s*false\)[,;]?$/); // the last column, active, is false on every row
    expect(sql).not.toMatch(/\bupdate\s+public\.walkthrough_item\b/i); // no existing row is changed
    expect(sql).not.toMatch(/\bdelete\s+from\b/i);
  });
  it("only widens the section check; touches no other constraint, table or function", () => {
    expect(sql).toMatch(/drop constraint if exists walkthrough_item_section_check/);
    expect(sql).toMatch(/'exterior'/);
    expect(sql).not.toMatch(/create (or replace )?function/i);
    expect(sql).not.toMatch(/\bwalkthrough_answer\b/);
  });
  it("invents no Title 22 section number: every exterior row says House standard", () => {
    const body = strip(read(ITEMS));
    const chunks = body.slice(body.indexOf("\nvalues"), body.indexOf("on conflict")).split(/\n  \('(?=[A-Z0-9]+',)/).slice(1);
    const ext = chunks.filter((c) => c.startsWith("X"));
    expect(ext.length).toBe(11);
    for (const c of ext) { expect(c).toMatch(/House standard\./); expect(c).not.toMatch(/\b8\d{4}\b/); }
  });
  it("rollback refuses when an answer uses a new item, and deletes exactly the 13 rows", () => {
    const rb = strip(read(ITEMS_RB));
    expect(rb).toMatch(/walkthrough_answer/);
    expect(rb).toMatch(/raise exception/);
    expect(rb).toMatch(/delete from public\.walkthrough_item/);
    expect(rb).toMatch(/13/);
  });
  it("the ON statement turns on only the 11 exterior rows; the SWAP one is guarded against draft answers", () => {
    const on = strip(read("supabase/manual/walkthrough_exterior_on.sql"));
    expect(on).toMatch(/section = 'exterior'/);
    expect(on).toMatch(/11/);
    const swap = strip(read("supabase/manual/walkthrough_hot_water_swap.sql"));
    expect(swap).toMatch(/w\.status = 'draft'/);
    expect(swap).toMatch(/code in \('P21K', 'P21B'\)/);
    expect(swap).toMatch(/code = 'P21'/);
    expect(swap).toMatch(/n_on <> 2 or n_off <> 1/);
  });
});

describe("overseer_today carry-over", () => {
  const sql = strip(read(TODAY));
  it("reuses the duty engine's due-day function and the work-day helper, and keeps the grants", () => {
    expect(sql).toMatch(/overseer__duty_due\('walkthrough'/);
    expect(sql).toMatch(/prev_work_day_on_or_before\(public\.overseer__today\(\) - 1\)/);
    expect(sql).toMatch(/revoke all on function public\.overseer_today\(uuid\) from public, anon/);
    expect(sql).toMatch(/grant execute on function public\.overseer_today\(uuid\) to authenticated, service_role/);
  });
  it("carries only a home with no submitted walkthrough, after its due day, and only on the next work day", () => {
    expect(sql).toMatch(/coalesce\(w0\.status, 'none'\) <> 'submitted' and v_due is not null and v_today > v_due and v_prev = v_due/);
    expect(sql).toMatch(/order by x\.carried desc, x\.hn/);
  });
  it("changes no table, trigger or cron job, and the rollback puts back the live body", () => {
    expect(sql).not.toMatch(/\b(create|alter|drop)\s+(table|trigger)\b/i);
    expect(sql).not.toMatch(/cron\./);
    expect(read(TODAY_RB)).toMatch(/create or replace function public\.overseer_today/);
  });
});

describe("P23 photo rule (owner decision 2026-12-12)", () => {
  const sql = strip(read(P23));
  it("changes the one row P23 to required_if_problem and nothing else", () => {
    expect(sql).toMatch(/set photo_requirement = 'required_if_problem' where code = 'P23'/);
    expect([...sql.matchAll(/update public\.walkthrough_item/g)].length).toBe(1);
    expect(sql).toMatch(/v_n <> 1/);
    expect(sql).not.toMatch(/create (or replace )?function/i);
    for (const code of ["P21", "P22", "P39", "P18", "P33", "P34", "P40"]) expect(sql).not.toContain(`'${code}'`);
  });
  it("the rollback puts P23 back to optional, one row", () => {
    const rb = strip(read(P23_RB));
    expect(rb).toMatch(/set photo_requirement = 'optional' where code = 'P23'/);
    expect(rb).toMatch(/v_n <> 1/);
  });
});

describe("N/A with no photo on P21, P22 and P39 (the server rule, read from the repo's newest copy of walkthrough_submit)", () => {
  it("the submit function's photo check skips N/A", () => {
    const dir = "supabase/migrations";
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const last = files.reverse().find((f) => /create or replace function public\.walkthrough_submit/i.test(read(`${dir}/${f}`)));
    expect(last).toBeTruthy();
    expect(read(`${dir}/${last}`)).toMatch(/a\.status <> 'na' and cardinality\(a\.photo_paths\) = 0/);
  });
});

describe("guided visit: the jump from check-out (source pin)", () => {
  const src = read("src/components/overseer/visit/GuidedVisit.jsx");
  it("goes back to the walkthrough step, and Back to check-out returns without marking the step again", () => {
    expect(src).toMatch(/phase === "checkout"[\s\S]{0,200}returnStep\.current = stepIndex[\s\S]{0,120}setPhase\("visit"\)[\s\S]{0,80}setStepIndex\(WALKTHROUGH_STEP\)/);
    expect(src).toMatch(/returnStep\.current != null[\s\S]{0,400}setPhase\("checkout"\)/);
    expect(src).toMatch(/Back to check-out/);
  });
});

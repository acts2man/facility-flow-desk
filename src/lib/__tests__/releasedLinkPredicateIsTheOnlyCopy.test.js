import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const MIGDIR = path.join(process.cwd(), "supabase/migrations");
const LITERAL = "Report path review cleared this stopped implementation under the automatic billing policy.";

// Every migration, newest first, so "what does live run now" is the last
// definition of each function rather than the first.
const files = fs.readdirSync(MIGDIR).filter((f) => f.endsWith(".sql")).sort();
const text = (f) => fs.readFileSync(path.join(MIGDIR, f), "utf8");

describe("the released-link rule has exactly one definition", () => {
  it("20261202090000 replaces the second copy with the shared predicate", () => {
    const sql = text("20261202090000_reserve_honours_released_links.sql");
    expect(sql).toMatch(/create or replace function public\.ai_dev_implement_reserve/);
    expect(sql).toMatch(/not \(status = 'superseded' and public\.ai_dev_link_is_released\(failure\)\)/);
    // the literal must not be used as a comparison in the new body
    expect(sql).not.toMatch(new RegExp(`coalesce\\(failure = '${LITERAL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
  });

  it("the predicate itself is the only place the sentence is compared", () => {
    // Walk every migration; the literal may appear as prose in a comment, but a
    // `failure = '<literal>'` comparison may only appear inside the predicate's
    // own definition. A third copy is how the queue stayed blocked after
    // 20261202080000 fixed only one of two.
    const offenders = [];
    for (const f of files) {
      const sql = text(f);
      if (!sql.includes(LITERAL)) continue;
      const comparisons = sql.match(/failure\s*=\s*'Report path review cleared[^']*'/g) || [];
      if (!comparisons.length) continue;
      const definesPredicate = /create or replace function public\.ai_dev_link_is_released/.test(sql);
      // 20261130162657 and 20261202080000 predate / introduce the predicate and
      // are the historical record; only files AFTER the predicate exists must
      // use it.
      const isHistorical = f < "20261202090000_";
      if (!definesPredicate && !isHistorical) offenders.push(f);
    }
    expect(offenders, `these migrations compare the literal instead of calling ai_dev_link_is_released: ${offenders.join(", ")}`).toEqual([]);
  });

  it("both release reasons are accepted, nothing else is", () => {
    const sql = text("20261202080000_recover_stalled_runs.sql");
    expect(sql).toMatch(/coalesce\(p_failure, ''\) = 'Report path review cleared/);
    expect(sql).toMatch(/or coalesce\(p_failure, ''\) like 'Recovered automatically: %'/);
  });

  it("the candidate list and the reservation now agree", () => {
    // The whole defect: candidates said yes, reserve said no.
    const cand = text("20261202080000_recover_stalled_runs.sql");
    const res = text("20261202090000_reserve_honours_released_links.sql");
    expect(cand).toMatch(/public\.ai_dev_link_is_released\(l\.failure\)/);
    expect(res).toMatch(/public\.ai_dev_link_is_released\(failure\)/);
  });
});

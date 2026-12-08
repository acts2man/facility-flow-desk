import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

// Every place that tells the agent what it may change. A contradiction between
// any two of these is what stopped three tickets for ~12 hours and one for 6.5
// days: the agent met "write the migration" and "the database is protected",
// took the safe reading, and posted a plan.
const INSTRUCTION_FILES = [
  "supabase/functions/_shared/githubHandoff.ts",
  ".claude/skills/crm-assignment/SKILL.md",
  ".claude/agents/crm-engineer.md",
  "docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md",
];

describe("every instruction file gives the same answer about migrations", () => {
  it.each(INSTRUCTION_FILES)("%s does not list the database as a protected category", (f) => {
    const s = read(f);
    for (const bad of [
      "access control, database",
      "disclosure, database",
      "the database, CI",
      "database schema, CI",
      "payroll behavior, the database",
    ]) {
      expect(s, `${f} still says "${bad}"`).not.toContain(bad);
    }
  });

  it("the agent definition no longer forbids supabase/ outright", () => {
    const s = read(".claude/agents/crm-engineer.md");
    // the never-edit list must not contain a bare supabase/ entry
    const neverEdit = /You never edit:[^\n]*/.exec(s)[0];
    expect(neverEdit).not.toMatch(/`supabase\/`/);
    expect(s).toMatch(/`supabase\/migrations\/` and `supabase\/tests\/` ARE yours to write/);
  });

  it("each file says a migration is not a reason to stop", () => {
    for (const f of INSTRUCTION_FILES) {
      expect(read(f), f).toMatch(/migration is (never a reason to stop|NOT )/i);
    }
  });

  it("each file still names the two things that DO hold a migration", () => {
    for (const f of INSTRUCTION_FILES) {
      const s = read(f);
      expect(s, `${f}: billing hold`).toMatch(/billing_profile|resident-billing object|resident billing/);
      expect(s, `${f}: destructive hold`).toMatch(/drop table|destructive|DESTROYS/i);
    }
  });
});

describe("a dead run is recovered, not only a parked plan", () => {
  const SQL = read("supabase/migrations/20261202120000_recover_dead_runs.sql");

  it("recovers an in-flight run that went silent", () => {
    expect(SQL).toMatch(/l\.status in \('reserved', 'sent', 'accepted', 'investigating', 'in_progress'\)/);
    expect(SQL).toMatch(/p_dead_run_minutes integer default 120/);
  });

  it("will not call a run dead inside an hour", () => {
    expect(SQL).toMatch(/p_dead_run_minutes, 0\) < 60/);
    expect(SQL).toMatch(/not dead until it has been silent for at least 60 minutes/);
  });

  it("still never touches needs_info, a PR, or a computed protected finding", () => {
    expect(SQL).toMatch(/`needs_info` is deliberately absent/);
    expect(SQL).toMatch(/l\.pr_number is null/);
    expect(SQL).toMatch(/coalesce\(l\.policy_state, 'none'\) <> 'protected'/);
    expect(SQL).toMatch(/not a\.protected_area/);
  });

  it("clears an unverified plan-time claim itself instead of waiting for a person", () => {
    expect(SQL).toMatch(/set protected_review_required = false/);
    expect(SQL).toMatch(/coalesce\(policy_state, 'none'\) = 'none'/);
    expect(SQL).toMatch(/Protected-code review cleared automatically/);
  });

  it("drops the old 3-argument signature so the cron job is not ambiguous", () => {
    expect(SQL).toMatch(/drop function if exists public\.ai_dev_recover_stalled_runs\(boolean, integer, integer\)/);
    expect(SQL).toMatch(/cron\.schedule\('ai-dev-recover-stalled'/);
  });

  it("is still bounded, so it cannot loop", () => {
    expect(SQL).toMatch(/v_prior >= greatest\(coalesce\(p_max_recoveries, 2\), 0\)/);
    expect(SQL).toMatch(/Automatic recovery is exhausted/);
  });
});

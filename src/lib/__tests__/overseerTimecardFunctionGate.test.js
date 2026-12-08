// Administrator Overseer: three nightly detectors that read (and write) time-card data stop answering to an overseer.
// Migration 20261204016500_overseer_timecard_function_gate.sql. Owner decision 2026-12-04: anyone holding a home_overseer role row gets nothing
// from check_mismatched_timesheet_links(boolean), check_missing_timesheet_links() and check_pay_period_coverage(); everyone else, and the three
// pg_cron jobs that call them, are unchanged. These tests pin the migration TEXT, that the rollback is mechanically "the migration minus the
// guard blocks", the md5 of the three original bodies as read from live, and the premise that nothing in the app calls the three functions.
// The behaviour is proven by supabase/tests/overseer_timecard_function_gate (local cluster, scripts/verify-overseer-timecard-function-gate-sql.sh)
// and by the rolled-back live batch (PROOF_RESULT.txt).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(__dirname, "../../..");
const MIGS = path.join(ROOT, "supabase/migrations");
const file = fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_timecard_function_gate.sql"));
const SQL = fs.readFileSync(path.join(MIGS, file), "utf8");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks/20261204016500_rollback_overseer_timecard_function_gate.sql"), "utf8");
const FNS = ["check_mismatched_timesheet_links", "check_missing_timesheet_links", "check_pay_period_coverage"];
// md5(prosrc) and length of the three bodies as READ FROM LIVE on 2026-12-04, before this change
const LIVE = {
  check_mismatched_timesheet_links: { md5: "2cf3eeafec2e0b03ac1a5a9235b7c0fc", len: 5507 },
  check_missing_timesheet_links: { md5: "8646f3f0501f9dd97535558dcc2ef99d", len: 4696 },
  check_pay_period_coverage: { md5: "8ce0991be68d876f1b84ff73a5634f2f", len: 3548 },
};
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
const BLOCK = /^[ \t]*-- guard begin (\w+)\n[\s\S]*?^[ \t]*-- guard end \1\n/gm;
const bodies = (t) => Object.fromEntries([...t.matchAll(/create or replace function public\.(\w+)\([\s\S]*?\bas \$function\$([\s\S]*?)\$function\$;/g)].map((m) => [m[1], m[2]]));
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(jsx?|tsx?|mjs|ts)$/.test(e.name)) out.push(p);
  }
  return out;
};

describe("migration shape", () => {
  it("is stamped right after the time card lock (20261204016000, #1413) and BEFORE the files stamped 20261204017000 and 20261204018000 (owner decision 2026-12-04)", () => {
    const v = Number(file.slice(0, 14));
    expect(v).toBe(20261204016500);
    expect(v).toBeGreaterThan(20261204016000);
    expect(v).toBeLessThan(20261204017000);
  });
  it("replaces exactly the three functions, and creates nothing else", () => {
    const code = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(Object.keys(bodies(SQL)).sort()).toEqual([...FNS].sort());
    const creates = [...SQL.matchAll(/create (or replace )?(function|view|table|policy|trigger|index|type)\s+(?:public\.)?([a-z_]+)/gi)].map((m) => `${m[1] ? "replace " : ""}${m[2].toLowerCase()} ${m[3]}`);
    expect(creates.sort()).toEqual(FNS.map((f) => `replace function ${f}`).sort());
    expect(code).not.toMatch(/\bcreate policy\b|\bcreate view\b|\bcreate table\b|\balter table\b|\btruncate\b|\bdrop function\b|\bdrop policy\b/i);
  });
  it("carries every attribute of the live functions (security definer, search_path, the same signature and return type)", () => {
    for (const f of FNS) {
      const m = SQL.match(new RegExp(`create or replace function public\\.${f}\\(([^)]*)\\)([\\s\\S]*?)as \\$function\\$`));
      expect(m, f).toBeTruthy();
      expect(m[2]).toMatch(/language plpgsql/);
      expect(m[2]).toMatch(/security definer/);
      expect(m[2]).toMatch(/set search_path to 'public'/);
    }
    expect(SQL).toMatch(/check_mismatched_timesheet_links\(p_dry_run boolean default true\)/);
    expect(SQL).toMatch(/returns table\(link_id uuid, schedule_assignment_id uuid, service_date date, home text, llc_id text, link_holder text, on_board text, mismatch_on text, link_status text, used boolean, timecard_id uuid, timecard_status text, paid boolean, severity text\)/);
    expect(SQL).toMatch(/check_missing_timesheet_links\(\)\n returns jsonb/);
    expect(SQL).toMatch(/check_pay_period_coverage\(\)\n returns jsonb/);
  });
  it("revokes public and anon on each (a no-op on live; the definer-grants lint needs it) and grants nothing", () => {
    for (const sig of ["check_mismatched_timesheet_links(boolean)", "check_missing_timesheet_links()", "check_pay_period_coverage()"]) {
      expect(SQL).toContain(`revoke all on function public.${sig} from public, anon;`);
    }
    expect(SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n")).not.toMatch(/\bgrant\b/i);
  });
});

describe("the guard blocks", () => {
  const guards = Object.fromEntries([...SQL.matchAll(BLOCK)].map((m) => [m[1], m[0]]));
  it("there is exactly one per function, placed first in the body, and uses the one existing lock predicate", () => {
    expect(Object.keys(guards).sort()).toEqual([...FNS].sort());
    for (const f of FNS) {
      expect(SQL.split(guards[f]).length - 1, f).toBe(1);
      expect(guards[f]).toContain("if (select public.overseer_lock_applies()) then");
      // nothing but declarations and `begin` sits between the function's AS line and its guard
      const body = bodies(SQL)[f];
      const pre = body.slice(0, body.indexOf(guards[f]));
      expect(pre.trimEnd().endsWith("begin"), f).toBe(true);
    }
  });
  it("check_mismatched_timesheet_links: a dry run returns no rows, a real run is refused with 42501 (like check_unbacked_paid_timecards)", () => {
    const g = guards.check_mismatched_timesheet_links;
    expect(g).toContain("if not p_dry_run then");
    expect(g).toContain("errcode = '42501'");
    expect(g).toMatch(/end if;\n\s+return;\n\s+end if;/);
  });
  it("the two that always write are refused with 42501 (like record_contractor_payment)", () => {
    for (const f of ["check_missing_timesheet_links", "check_pay_period_coverage"]) {
      expect(guards[f]).toContain("errcode = '42501'");
      expect(guards[f]).not.toContain("return");
    }
  });
  it("the guard lets the pg_cron jobs through by construction: the lock reads auth.uid(), which is null for a job with no login", () => {
    const lock = fs.readFileSync(path.join(MIGS, fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_lock_fail_closed.sql"))), "utf8");
    expect(lock).toMatch(/where up\.id = auth\.uid\(\)/);
  });
});

describe("the rollback", () => {
  it("is exactly the migration with every guard block removed (so it cannot drift), and its bodies are the md5 read from live", () => {
    const expected = SQL.slice(SQL.indexOf("create or replace function")).replace(BLOCK, "");
    expect(RB.slice(RB.indexOf("create or replace function"))).toBe(expected);
    const b = bodies(RB);
    for (const f of FNS) {
      expect(b[f].length, f).toBe(LIVE[f].len);
      expect(md5(b[f]), f).toBe(LIVE[f].md5);
    }
  });
  it("lives outside supabase/migrations on purpose", () => {
    expect(fs.existsSync(path.join(MIGS, "20261204016500_rollback_overseer_timecard_function_gate.sql"))).toBe(false);
  });
  it("the migration's bodies, minus the guards, are the same bodies", () => {
    const m = bodies(SQL.replace(BLOCK, ""));
    for (const f of FNS) expect(md5(m[f]), f).toBe(LIVE[f].md5);
  });
});

describe("the premise: nothing in the app calls these three functions, only the nightly jobs do", () => {
  it("no file under src/ or supabase/functions calls any of them", () => {
    const hits = [];
    for (const dir of ["src", "supabase/functions", "scripts"]) {
      for (const p of walk(path.join(ROOT, dir))) {
        if (p.includes("__tests__") || p.includes(`${path.sep}tests${path.sep}`)) continue;
        const t = fs.readFileSync(p, "utf8");
        for (const f of FNS) if (new RegExp(`(rpc\\(\\s*['"\`]${f}|\\.${f}\\(|['"\`]${f}['"\`])`).test(t)) hits.push(`${path.relative(ROOT, p)}: ${f}`);
      }
    }
    expect(hits).toEqual([]);
  });
  it("the only SQL callers are the three nightly cron jobs: the committed live baseline lists all three, the migrations register two of them", () => {
    // check-pay-period-coverage-daily (jobid 11) was created on live outside any migration; docs/agent/context/db-baseline.json is the committed record of it
    const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/agent/context/db-baseline.json"), "utf8"));
    const jobs = JSON.stringify(baseline).match(/\{"jobname":"[^"}]*","schedule":"[^"}]*","active":(?:true|false),"calls_edge_function":[^,}]*,"calls_sql_function":"[^"}]*"\}/g) || [];
    const fromBaseline = jobs.map((j) => JSON.parse(j)).filter((j) => FNS.includes(j.calls_sql_function)).map((j) => j.calls_sql_function);
    expect(new Set(fromBaseline)).toEqual(new Set(FNS));
    const registered = new Set();
    for (const f of fs.readdirSync(MIGS)) {
      const t = fs.readFileSync(path.join(MIGS, f), "utf8");
      for (const m of t.matchAll(/\$job\$\s*select\s+(?:\*\s+from\s+)?(?:public\.)?(check_mismatched_timesheet_links|check_missing_timesheet_links|check_pay_period_coverage)\(/gi)) registered.add(m[1].toLowerCase());
    }
    expect(registered).toEqual(new Set(["check_mismatched_timesheet_links", "check_missing_timesheet_links"]));
  });
});

describe("the proof", () => {
  const T = path.join(ROOT, "supabase/tests/overseer_timecard_function_gate");
  it("exists, always ends in RAISE EXCEPTION, and expects exactly the live md5 of the three original bodies", () => {
    const tpl = fs.readFileSync(path.join(T, "01_proof.sql.in"), "utf8");
    expect(tpl).toMatch(/raise exception E'PROOF_REPORT/);
    expect(tpl).not.toMatch(/\bcommit\b(?! drop)|\bsavepoint\b|apply_migration/i);
    for (const f of FNS) expect(tpl).toContain(`"${f}":"${LIVE[f].md5}"`);
    for (const x of ["assemble_proof.sh", "check_outgoing.sh", "make_rollback.py", "00_fixture.sql"]) expect(fs.existsSync(path.join(T, x)), x).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "scripts/verify-overseer-timecard-function-gate-sql.sh"))).toBe(true);
  });
});

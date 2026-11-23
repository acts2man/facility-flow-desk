// The definer-grant guard (scripts/lint-definer-grants.mjs). A SECURITY DEFINER function runs as its owner and so
// bypasses RLS; PostgreSQL grants EXECUTE to PUBLIC on every new function and Supabase's `anon` inherits PUBLIC. That
// default has already produced two real holes (migrations 20261122042112 and 20261123011500), one of which returned a
// resident's rate to an unauthenticated caller. These cases pin the guard that stops the third.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/lint-definer-grants.mjs");

/** Run the guard over one throwaway migration in a throwaway git repo, so nothing here depends on this branch. */
function guardOn(sql, { exceptions = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "definer-guard-"));
  try {
    fs.mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".github"), { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(dir, "scripts/lint-definer-grants.mjs"));
    if (exceptions !== null) fs.writeFileSync(path.join(dir, ".github/public-definer-functions.txt"), exceptions);
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "README"), "x");
    git("add", "-A"); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    fs.writeFileSync(path.join(dir, "supabase/migrations/20990101000000_under_test.sql"), sql);
    try {
      const out = execFileSync("node", ["scripts/lint-definer-grants.mjs", "--changed-since", base],
        { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { ok: true, out };
    } catch (e) {
      return { ok: false, out: String(e.stdout ?? "") + String(e.stderr ?? "") };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const DEFINER = (extra = "") => `create or replace function public.reader(p_id uuid) returns jsonb
language sql security definer set search_path to 'public' as $$ select jsonb_build_object('x', 1) $$;
${extra}`;

describe("the definer-grant guard", () => {
  it("fails a new SECURITY DEFINER function that leaves the PUBLIC default in place", () => {
    const r = guardOn(DEFINER());
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/reader/);
    expect(r.out).toMatch(/bypasses RLS/);
  });

  it("passes when the same migration revokes PUBLIC and anon", () => {
    const r = guardOn(DEFINER("revoke all on function public.reader(uuid) from public, anon;\n" +
                              "grant execute on function public.reader(uuid) to authenticated, service_role;\n"));
    expect(r.ok).toBe(true);
  });

  it("accepts a revoke that names only anon, or only public", () => {
    expect(guardOn(DEFINER("revoke all on function public.reader(uuid) from anon;\n")).ok).toBe(true);
    expect(guardOn(DEFINER("revoke all on function public.reader(uuid) from public;\n")).ok).toBe(true);
  });

  it("accepts the dynamic revoke loop the AI Developer migrations use", () => {
    const r = guardOn(DEFINER(`do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p where p.proname = 'reader' loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
  end loop;
end $$;
`));
    expect(r.ok).toBe(true);
  });

  it("does not flag a SECURITY INVOKER function", () => {
    expect(guardOn(`create or replace function public.plain(p uuid) returns int
language sql as $$ select 1 $$;`).ok).toBe(true);
  });

  it("does not flag a trigger function, which cannot be called usefully anyway", () => {
    expect(guardOn(`create or replace function public.stamp() returns trigger
language plpgsql security definer as $$ begin return NEW; end $$;`).ok).toBe(true);
  });

  it("honours a reviewed exception, and demands a real reason for one", () => {
    expect(guardOn(DEFINER(), { exceptions: "reader: a public signup form must call this before anyone is signed in\n" }).ok)
      .toBe(true);
    // a token reason is refused, so the list cannot become a rubber stamp
    const thin = guardOn(DEFINER(), { exceptions: "reader: fine\n" });
    expect(thin.ok).toBe(false);
    expect(thin.out).toMatch(/too short to be a review decision/);
    // and a malformed line is refused rather than silently ignored
    const bad = guardOn(DEFINER(), { exceptions: "reader\n" });
    expect(bad.ok).toBe(false);
    expect(bad.out).toMatch(/is not "function_name: why it is public"/);
  });

  it("judges several functions in one migration independently", () => {
    const r = guardOn(`${DEFINER("revoke all on function public.reader(uuid) from public, anon;")}
create or replace function public.second(p uuid) returns int
language sql security definer as $$ select 2 $$;`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/second/);
    expect(r.out).not.toMatch(/-> {2}reader/);
  });

  it("is wired into the existing lint job, with no new workflow or service", () => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/verify-migrations.yml"), "utf8");
    expect(wf).toMatch(/lint-definer-grants\.mjs --changed-since/);
    expect(wf).toMatch(/fetch-depth: 0/);           // the guard needs the base commit
    // it lives in the job that already runs the other migration guard
    const lintJob = wf.slice(wf.indexOf("lint:"), wf.indexOf("verify:"));
    expect(lintJob).toMatch(/lint-migrations\.mjs/);
    expect(lintJob).toMatch(/lint-definer-grants\.mjs/);
    // no new workflow file was added for it
    const files = fs.readdirSync(path.join(ROOT, ".github/workflows"));
    expect(files.filter((f) => /definer/i.test(f))).toEqual([]);
  });

  it("reads no database and needs no credential", () => {
    const src = fs.readFileSync(SCRIPT, "utf8");
    for (const bad of ["SUPABASE", "DATABASE_URL", "pg", "fetch(", "https://"]) {
      expect(src.split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//"))
        .join("\n")).not.toContain(bad);
    }
  });
});

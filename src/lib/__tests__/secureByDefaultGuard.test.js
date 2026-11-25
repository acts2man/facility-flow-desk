// The secure-by-default guard (scripts/lint-secure-by-default.mjs). Roughly half this schema is reachable by any
// signed-in login (docs/agent/SECURITY_REVIEW_BACKLOG.md item 1) because a table starts out open, Supabase's default
// privileges hand `anon` and `authenticated` everything, a bucket starts public and an edge function deployed without
// a flag answers anybody. Closing those afterwards needs an owner decision per table; locking them at the moment they
// are created costs nothing. These cases pin the check that makes that compulsory - one passing and one failing
// example per rule, each run against the REAL script in a throwaway git repository, so nothing here depends on the
// state of this branch.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/lint-secure-by-default.mjs");

/** The cutoff the script carries. A version above it is checked; one on or below it is the untouched backlog. */
const AFTER = "20991231000000";
const BEFORE = "20260101000000";

/**
 * Run the guard over throwaway files in a throwaway git repository.
 * @param migrations  { "<version>_name.sql": sql }
 * @param configToml  supabase/config.toml contents, or null to leave the file out
 * @param tableExceptions / fnExceptions  the reviewed exception files, or null to leave them out
 */
function guardOn({ migrations = {}, configToml = null, tableExceptions = null, fnExceptions = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "secure-default-guard-"));
  try {
    fs.mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".github"), { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(dir, "scripts/lint-secure-by-default.mjs"));
    if (tableExceptions !== null) fs.writeFileSync(path.join(dir, ".github/open-table-exceptions.txt"), tableExceptions);
    if (fnExceptions !== null) fs.writeFileSync(path.join(dir, ".github/public-edge-functions.txt"), fnExceptions);
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "README"), "x");
    git("add", "-A");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    for (const [name, sql] of Object.entries(migrations)) {
      fs.writeFileSync(path.join(dir, "supabase/migrations", name), sql);
    }
    if (configToml !== null) fs.writeFileSync(path.join(dir, "supabase/config.toml"), configToml);
    try {
      const out = execFileSync("node", ["scripts/lint-secure-by-default.mjs", "--changed-since", base],
        { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { ok: true, out };
    } catch (e) {
      return { ok: false, out: String(e.stdout ?? "") + String(e.stderr ?? "") };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One migration stamped after the cutoff, which is what CI actually checks. */
const after = (sql) => guardOn({ migrations: { [`${AFTER}_under_test.sql`]: sql } });

/** A table created the way the rule asks for: row security on, nothing for anon, reads gated on a real predicate. */
const LOCKED = `create table public.widget (id uuid primary key, label text);
alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
grant select on public.widget to authenticated;
grant all on public.widget to service_role;
create policy widget_read on public.widget for select to authenticated using (public.can_see_widget());
`;

describe("rule 1 — a new table has row security enabled", () => {
  it("fails a new table with row security left off", () => {
    const r = after(`create table public.widget (id uuid primary key);
revoke all on public.widget from public, anon, authenticated;`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/row security is off/);
    expect(r.out).toMatch(/widget/);
    expect(r.out).toMatch(/enable row level security/);
  });

  it("passes the locked table", () => {
    expect(after(LOCKED).ok).toBe(true);
  });

  it("accepts the table and its lock arriving in two files of the SAME pull request", () => {
    const r = guardOn({
      migrations: {
        [`${AFTER}_a_create.sql`]: "create table public.widget (id uuid primary key);",
        [`20991231000001_b_lock.sql`]:
          `alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
create policy widget_read on public.widget for select to authenticated using (public.can_see_widget());`,
      },
    });
    expect(r.ok).toBe(true);
  });

  it("ignores a temp table, which lives for one session and nobody can reach later", () => {
    expect(after("create temp table scratch (x int);\ncreate temporary table scratch2 (x int);").ok).toBe(true);
  });

  it("ignores a table in another schema", () => {
    expect(after("create table storage.something_odd (id uuid primary key);").ok).toBe(true);
  });
});

describe("rule 2 — a new table is not granted to anon or PUBLIC", () => {
  it("fails a grant to anon", () => {
    const r = after(LOCKED + "grant select on public.widget to anon;");
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/granted to anon or PUBLIC/);
    expect(r.out).toMatch(/logged-out caller inherits PUBLIC/);
  });

  it("fails a grant to PUBLIC", () => {
    expect(after(LOCKED + "grant select on public.widget to public;").ok).toBe(false);
  });

  it("fails a blanket grant on every table in the schema", () => {
    const r = after(LOCKED + "grant select on all tables in schema public to anon;");
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/all tables in schema public/);
  });

  it("passes grants to authenticated and service_role", () => {
    expect(after(LOCKED + "grant insert, update on public.widget to authenticated;").ok).toBe(true);
  });

  it("does not mistake a function grant for a table grant (that is the definer guard's job)", () => {
    expect(after(LOCKED + "grant execute on function public.can_see_widget() to anon;").ok).toBe(true);
  });
});

describe("rule 3 — TRUNCATE is revoked from authenticated (row security does not cover it)", () => {
  it("fails a new table whose TRUNCATE privilege is left in place", () => {
    const r = after(`create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
create policy widget_read on public.widget for select to authenticated using (public.can_see_widget());`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/TRUNCATE not revoked/);
    expect(r.out).toMatch(/does not apply to TRUNCATE/);
  });

  it("passes `revoke all ... from authenticated`, which covers TRUNCATE", () => {
    expect(after(LOCKED).ok).toBe(true);
  });

  it("passes an explicit revoke of TRUNCATE, REFERENCES and TRIGGER", () => {
    const r = after(`create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
revoke truncate, references, trigger on public.widget from anon, authenticated;
revoke insert, update, delete on public.widget from anon;
create policy widget_read on public.widget for select to authenticated using (public.can_see_widget());`);
    expect(r.ok).toBe(true);
  });

  it("accepts a revoke that names several tables across more than one line", () => {
    const r = after(`create table public.widget (id uuid primary key);
create table public.gadget (id uuid primary key);
alter table public.widget enable row level security;
alter table public.gadget enable row level security;
revoke all on public.widget,
  public.gadget
  from public, anon, authenticated;`);
    expect(r.ok).toBe(true);
  });
});

describe("rule 4 — no policy says 'any signed-in login can do anything'", () => {
  it("fails a policy named authenticated_all", () => {
    const r = after(`create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
create policy authenticated_all on public.widget for all to authenticated using (true) with check (true);`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/any signed-in login can do anything/);
    expect(r.out).toMatch(/named authenticated_all/);
  });

  it("fails a differently named policy whose predicate is literally true", () => {
    const r = after(`create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
create policy widget_everyone on public.widget for select to authenticated using (true);`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/using \(true\)/);
  });

  it("fails a policy with no `to` clause, which means PUBLIC", () => {
    const r = after(`create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
create policy widget_open on public.widget for select using (true);`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/public/);
  });

  it("passes a predicate that calls a gate", () => {
    expect(after(LOCKED).ok).toBe(true);
  });

  it("passes `using (true)` for service_role only, which bypasses row security anyway", () => {
    const r = after(`create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
create policy widget_service on public.widget for all to service_role using (true);`);
    expect(r.ok).toBe(true);
  });

  it("passes when the table is on the reviewed exception list", () => {
    const sql = `create table public.widget (id uuid primary key);
alter table public.widget enable row level security;
revoke all on public.widget from public, anon, authenticated;
grant select on public.widget to authenticated;
create policy widget_read on public.widget for select to authenticated using (true);`;
    expect(guardOn({ migrations: { [`${AFTER}_under_test.sql`]: sql } }).ok).toBe(false);
    const r = guardOn({
      migrations: { [`${AFTER}_under_test.sql`]: sql },
      tableExceptions: "widget: a shared lookup list every signed-in seat reads\n",
    });
    expect(r.ok).toBe(true);
  });

  it("still requires row security and the revokes on an exempted table", () => {
    const r = guardOn({
      migrations: { [`${AFTER}_under_test.sql`]: "create table public.widget (id uuid primary key);" },
      tableExceptions: "widget: a shared lookup list every signed-in seat reads\n",
    });
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/row security is off/);
    expect(r.out).toMatch(/TRUNCATE not revoked/);
  });

  it("does NOT flag an open policy on an EXISTING table - closing an old table is the opposite problem", () => {
    // This is the shape of PR #1122 (app_config): reads stay open, writes get a gate. It must keep passing.
    const r = after(`alter table public.app_config enable row level security;
drop policy if exists authenticated_all on public.app_config;
create policy app_config_read on public.app_config for select to authenticated using (true);
create policy app_config_update on public.app_config for update to authenticated
  using (public.can_write_app_config()) with check (public.can_write_app_config());
revoke truncate, references, trigger on public.app_config from anon, authenticated;`);
    expect(r.ok).toBe(true);
  });
});

describe("rule 5 — a new storage bucket is private", () => {
  it("fails a bucket inserted with public = true", () => {
    const r = after(`insert into storage.buckets (id, name, public)
values ('widget-images', 'widget-images', true)
on conflict (id) do nothing;`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/public storage bucket/);
    expect(r.out).toMatch(/widget-images/);
    expect(r.out).toMatch(/anyone with the URL/);
  });

  it("fails a bucket reopened by `on conflict ... set public = true`", () => {
    const r = after(`insert into storage.buckets (id, name, public)
values ('widget-images', 'widget-images', false)
on conflict (id) do update set public = true;`);
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/on conflict/);
  });

  it("fails `update storage.buckets set public = true`", () => {
    expect(after("update storage.buckets set public = true where id = 'widget-images';").ok).toBe(false);
  });

  it("passes a private bucket, including one with a size limit and a mime list", () => {
    const r = after(`insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('widget-images', 'widget-images', false, 5242880, array['image/png', 'image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;`);
    expect(r.ok).toBe(true);
  });
});

describe("rule 6 — a new edge function verifies the caller's login", () => {
  const toml = (slug, verify) => `project_id = "x"\n\n[db]\nmajor_version = 17\n\n[functions.${slug}]\nverify_jwt = ${verify}\n`;

  it("fails verify_jwt = false with no approved reason", () => {
    const r = guardOn({ configToml: toml("widget-webhook", "false") });
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/edge function answers without a login/);
    expect(r.out).toMatch(/widget-webhook/);
    expect(r.out).toMatch(/anyone on the internet/);
  });

  it("passes verify_jwt = true", () => {
    expect(guardOn({ configToml: toml("widget-webhook", "true") }).ok).toBe(true);
  });

  it("passes verify_jwt = false once it is on the reviewed allow-list", () => {
    const r = guardOn({
      configToml: toml("widget-webhook", "false"),
      fnExceptions: "widget-webhook: an inbound webhook from Telnyx, which cannot send a CRM login; it checks a signature\n",
    });
    expect(r.ok).toBe(true);
  });

  it("is not fooled by a commented-out setting", () => {
    const r = guardOn({ configToml: `[functions.widget-webhook]\n# verify_jwt = false\nverify_jwt = true\n` });
    expect(r.ok).toBe(true);
  });

  it("does not read verify_jwt from a section that is not a function", () => {
    expect(guardOn({ configToml: `[functions.a]\nverify_jwt = true\n\n[auth]\nverify_jwt = false\n` }).ok).toBe(true);
  });
});

describe("the cutoff and the exception files themselves", () => {
  it("never fails a migration stamped on or before the cutoff, however open it is", () => {
    const r = guardOn({
      migrations: {
        [`${BEFORE}_old_and_open.sql`]: `create table public.legacy_thing (id uuid primary key);
grant all on public.legacy_thing to anon, authenticated;
create policy authenticated_all on public.legacy_thing for all to authenticated using (true) with check (true);
insert into storage.buckets (id, name, public) values ('legacy', 'legacy', true);`,
      },
    });
    expect(r.ok).toBe(true);
  });

  it("carries the cutoff that was the last migration on main when it was written", () => {
    expect(fs.readFileSync(SCRIPT, "utf8")).toMatch(/const CUTOFF = "20261124033500"/);
  });

  it("refuses an exception with a reason too short to be a review decision", () => {
    const r = guardOn({ migrations: {}, tableExceptions: "widget: ok\n" });
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/too short to be a review decision/);
  });

  it("refuses a malformed exception line, so the list cannot become a rubber stamp", () => {
    const r = guardOn({ migrations: {}, fnExceptions: "just-a-slug-with-no-reason\n" });
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/is not "function-slug: why it is allowed"/);
  });

  it("ignores comments and blank lines in an exception file", () => {
    const r = guardOn({ migrations: {}, tableExceptions: "# a comment\n\n   \n" });
    expect(r.ok).toBe(true);
  });
});

describe("reading the SQL", () => {
  it("is not fooled by a comment that mentions a create table or a grant", () => {
    const r = after(`-- create table public.decoy (id uuid) and grant all on public.decoy to anon
/* create policy authenticated_all on public.decoy for all to authenticated using (true); */
${LOCKED}`);
    expect(r.ok).toBe(true);
  });

  it("is not fooled by a semicolon inside a quoted string", () => {
    const r = after(`${LOCKED}comment on table public.widget is 'Widgets; readable by can_see_widget(); nobody else.';`);
    expect(r.ok).toBe(true);
  });

  it("does not read the inside of a function body as top-level SQL", () => {
    const r = after(`${LOCKED}
create or replace function public.can_see_widget() returns boolean language plpgsql as $$
begin
  create temp table t (x int);
  return true;
end $$;`);
    expect(r.ok).toBe(true);
  });
});

describe("it is wired into CI and documented", () => {
  it("runs in the lint job of verify-migrations", () => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/verify-migrations.yml"), "utf8");
    expect(wf).toMatch(/lint-secure-by-default\.mjs/);
    expect(wf).toMatch(/--changed-since origin/);
  });

  it("both reviewed exception files exist, so the escape hatch is discoverable", () => {
    for (const f of [".github/open-table-exceptions.txt", ".github/public-edge-functions.txt"]) {
      expect(fs.existsSync(path.join(ROOT, f))).toBe(true);
    }
  });

  it("CLAUDE.md carries the rule the check enforces, views included", () => {
    const claude = fs.readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8");
    expect(claude).toMatch(/SECURE BY DEFAULT/);
    expect(claude).toMatch(/lint-secure-by-default\.mjs/);
    expect(claude).toMatch(/view/i);
    expect(claude).toMatch(/to lock later/);
  });
});

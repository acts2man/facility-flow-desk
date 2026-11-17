// The knowledge system: the SQL statement splitter, the schema model folded from the migrations, the live baseline, and the
// knowledge store's provenance and staleness rules. These are what the engineering agent reads instead of guessing, so the
// tests are about being WRONG in the right direction: an unreadable statement must be counted, not silently dropped; a record
// whose evidence moved must stop being a fact; an assumption must never be served as one.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { splitStatements, splitTopLevel, firstParenBody } from "../../../infra/agent/lib/sqlStatements.mjs";
import { foldSql, foldStatement, prepareInner, buildDbIndex, describeTable, describeFunction, tableUsers, searchDb, compareWithBaseline, migrationFiles } from "../../../infra/agent/lib/dbIndex.mjs";
import { loadKnowledge, loadBaseline, validateKnowledge, checkFreshness, queryKnowledge, makeEntry, isAuthoritative, recordsNeedingRepin, sectionText, evidenceSha, LEVELS, AUTHORITATIVE_LEVELS } from "../../../infra/agent/lib/knowledge.mjs";
import { buildIndex } from "../../../infra/agent/lib/archIndex.mjs";

const ROOT = path.resolve(__dirname, "../../..");
const fold = (sql, file = "supabase/migrations/20260101000000_test.sql") => foldSql([{ path: file, sql }]);
const D = "$"; const dq = (body, tag = "") => `${D}${tag}${D}${body}${D}${tag}${D}`;

describe("the SQL splitter survives real migrations", () => {
  it("keeps a dollar-quoted body whole, even with semicolons, quotes and nested comments inside", () => {
    const sql = `create function f() returns void language plpgsql as ${dq("begin update t set a = 'x;y'; end")};\n/* a ; /* nested */ comment */\nselect 1;`;
    const st = splitStatements(sql);
    expect(st).toHaveLength(2);
    expect(st[0].sql).toContain("update t set a = 'x;y'");
    expect(st[1].sql).toBe("select 1");
  });
  it("ignores semicolons in line comments, strings and quoted identifiers, and reports the starting line", () => {
    const st = splitStatements(`-- drop table x;\nselect 'a;b' as "c;d";\n\nselect 2;`);
    expect(st.map((s) => s.sql)).toEqual([`select 'a;b' as "c;d"`, "select 2"]);
    expect(st[1].line).toBe(4);
  });
  it("splits a column list on top-level commas only, so numeric(12,2) stays one column", () => {
    expect(splitTopLevel(firstParenBody("create table t (a numeric(12,2) not null, b text default 'x,y')")))
      .toEqual(["a numeric(12,2) not null", "b text default 'x,y'"]);
  });
  it("an unterminated dollar quote does not swallow the rest of the file silently", () => {
    const st = splitStatements(`select 1; create function g() as ${D}${D}begin`);
    expect(st).toHaveLength(2);
  });
});

describe("the schema model folded from migrations", () => {
  it("reads a CREATE TABLE into columns, constraints and the file each came from", () => {
    const m = fold(`create table public.widget (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      price numeric(12,2),
      owner_id uuid references public.staff(id),
      constraint widget_name_len check (length(name) < 80)
    );`);
    const t = describeTable(m, "widget");
    expect(t.created_in).toBe("supabase/migrations/20260101000000_test.sql");
    expect(t.predates_the_ledger).toBeFalsy();
    expect(t.columns.map((c) => c.name)).toEqual(["id", "name", "price", "owner_id"]);
    expect(t.columns.find((c) => c.name === "name")).toMatchObject({ type: "text", nullable: false });
    expect(t.columns.find((c) => c.name === "price")).toMatchObject({ type: "numeric(12,2)", nullable: true });
    expect(t.columns.find((c) => c.name === "owner_id").references).toMatchObject({ table: "staff" });
    expect(t.constraints.find((c) => c.name === "widget_name_len")).toMatchObject({ kind: "check" });
  });
  it("follows ALTER TABLE: added, dropped, retyped, renamed columns, constraints and row level security", () => {
    const m = fold(`create table public.w (id uuid primary key, old_name text);
      alter table public.w add column if not exists note text;
      alter table public.w add column amount numeric not null default 0;
      alter table public.w drop column if exists old_name;
      alter table public.w alter column note set not null;
      alter table public.w rename column amount to total;
      alter table public.w add constraint w_total_pos check (total >= 0);
      alter table public.w enable row level security;`);
    const t = describeTable(m, "w");
    expect(t.columns.map((c) => c.name).sort()).toEqual(["id", "note", "total"]);
    expect(t.columns.find((c) => c.name === "note").nullable).toBe(false);
    expect(t.columns.find((c) => c.name === "total").renamed_from).toBe("amount");
    expect(t.rls).toMatchObject({ enabled: true });
    expect(t.constraints.map((c) => c.name)).toContain("w_total_pos");
  });
  it("a table RENAME keeps the table's identity and its unknown origin instead of inventing a creation", () => {
    const m = fold(`alter table public.compliance_thing rename to thing;
      alter table public.thing add column title text;`);
    const t = describeTable(m, "thing");
    expect(t.created_in).toBeNull();
    expect(t.predates_the_ledger).toBe(true);
    expect(m.tables.thing.renamed_from).toBe("compliance_thing");
    expect(m.tables.compliance_thing).toBeUndefined();
    expect(m.table_renames).toEqual([{ from: "compliance_thing", to: "thing", in: "supabase/migrations/20260101000000_test.sql" }]);
  });
  it("records policies, triggers, indexes and functions with their predicates and security", () => {
    const m = fold(`create table public.t2 (id uuid primary key, owner uuid);
      create policy t2_read on public.t2 for select to authenticated using (owner = auth.uid());
      create policy t2_all on public.t2 for all to authenticated using (true) with check (true);
      create or replace function public.can_touch_t2() returns boolean language sql stable security definer set search_path = public as ${dq("select true", "fn")};
      create trigger trg_t2 before insert or update on public.t2 for each row execute function public.set_updated_at();
      create unique index if not exists t2_owner_uniq on public.t2 (owner) where owner is not null;`);
    const t = describeTable(m, "t2");
    expect(t.policies.map((p) => `${p.name}:${p.command}`).sort()).toEqual(["t2_all:all", "t2_read:select"]);
    expect(t.policies.find((p) => p.name === "t2_all").using).toBe("true");
    expect(t.triggers[0]).toMatchObject({ name: "trg_t2", timing: "before", function: "set_updated_at", for_each: "row" });
    expect(t.triggers[0].events.sort()).toEqual(["insert", "update"]);
    expect(t.indexes[0]).toMatchObject({ name: "t2_owner_uniq", unique: true });
    const f = describeFunction(m, "can_touch_t2")[0];
    expect(f).toMatchObject({ language: "sql", security: "definer", volatility: "stable" });
    expect(f.returns).toContain("boolean");
  });
  it("reads guarded DDL inside a DO block and counts what is dynamic instead of pretending the block was empty", () => {
    const m = fold(`do ${dq(`begin
      if not exists (select 1 from pg_policies where policyname = 'p') then
        create policy p on public.t3 for select to authenticated using (true);
      end if;
      perform cron.schedule('nightly-thing', '0 9 * * *', 'select public.do_thing();');
      execute 'alter table public.t3 add column added_by_execute text';
      execute format('create index %I on public.t3 (id)', 'dyn_idx');
    end`)};`);
    expect(m.policies["t3.p"]).toMatchObject({ command: "select", using: "true" });
    expect(m.crons["nightly-thing"]).toMatchObject({ schedule: "0 9 * * *", calls_sql_function: "do_thing" });
    expect(Object.keys(m.tables.t3.columns)).toContain("added_by_execute");
    expect(m.counts.statements_dynamic_in_do_blocks).toBeGreaterThan(0);
    expect(m.dynamic_blocks[0].statements_read).toBeGreaterThan(0);
  });
  it("prepareInner strips plpgsql wrappers and refuses to guess at dynamic SQL", () => {
    expect(prepareInner("perform cron.schedule('a','b','c')")).toBe("cron.schedule('a','b','c')");
    expect(prepareInner("if x then create policy q on public.t for select using (true) end if")).toMatch(/^create policy q/);
    expect(prepareInner("execute 'create table public.z (id uuid)'")).toBe("create table public.z (id uuid)");
    expect(prepareInner("execute format('create table %I (id uuid)', t)")).toBeNull();
  });
  it("cron.schedule, unschedule and alter_job are followed; a dropped object keeps the file that dropped it", () => {
    const m = fold(`select cron.schedule('job-a', '*/5 * * * *', $$select net.http_post(url:='https://x/functions/v1/send-things')$$);
      select cron.unschedule('job-a');
      create table public.gone (id uuid primary key);
      drop table if exists public.gone;`);
    expect(m.crons["job-a"]).toMatchObject({ calls_edge_function: "send-things", unscheduled_in: expect.any(String) });
    expect(m.tables.gone.dropped_in).toBeTruthy();
    expect(describeTable(m, "gone").table).toBe("gone");
    expect(m.counts.tables).toBe(0);
  });
  it("tableUsers answers what inside the database touches a table", () => {
    const m = fold(`create table public.t4 (id uuid primary key);
      create or replace function public.reads_t4() returns int language sql as ${dq("select count(*) from public.t4", "a")};
      create trigger trg_t4 after insert on public.t4 for each row execute function public.noop();
      create or replace view public.v_t4 as select * from public.t4;`);
    const u = tableUsers(m, "t4");
    expect(u.functions.map((f) => f.signature)).toContain("reads_t4()");
    expect(u.triggers.map((t) => t.name)).toContain("trg_t4");
    expect(u.views).toContain("v_t4");
  });
  it("a statement it cannot classify is counted, never dropped", () => {
    const m = fold("create materialized view public.mv as select 1; frobnicate the thing;");
    expect(m.counts.unclassified).toBe(1);
    expect(m.unclassified[0].head).toContain("frobnicate");
  });
});

describe("the real repository folds cleanly", () => {
  const model = buildDbIndex({ root: ROOT });
  it("every migration file is read and almost nothing is left unclassified", () => {
    expect(model.migrations).toBe(migrationFiles(ROOT).length);
    expect(model.migrations).toBeGreaterThan(450);
    expect(model.counts.unclassified).toBeLessThan(10);
  });
  it("the base tables are reported as predating the ledger rather than invented", () => {
    for (const t of ["resident", "lead", "accounting_invoice", "staff", "task"]) {
      expect(describeTable(model, t)?.predates_the_ledger, t).toBe(true);
    }
  });
  it("it finds the lead duplicate-person guard, which is the kind of invisible rule a plan must account for", () => {
    const lead = describeTable(model, "lead");
    expect(lead.triggers.map((t) => t.name)).toContain("trg_lead_duplicate_person_guard");
    expect(describeFunction(model, "guard_duplicate_person").at(-1).security).toBe("definer");
    expect(searchDb(model, "duplicate person").functions.map((f) => f.name).join(" ")).toContain("find_possible_duplicate_people");
  });
});

describe("the live baseline", () => {
  const baseline = loadBaseline(ROOT);
  const model = buildDbIndex({ root: ROOT });
  it("is committed, dated, and says what it is not", () => {
    expect(baseline.schema_version).toBe(1);
    expect(baseline.read_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(baseline.source).toMatch(/schema only/);
    expect(baseline.limits.join(" ")).toMatch(/no function body|no rows/i);
  });
  it("carries no data, no function body and no cron command text", () => {
    const raw = fs.readFileSync(path.join(ROOT, "docs/agent/context/db-baseline.json"), "utf8");
    expect(raw).not.toMatch(/\bbegin\b[\s\S]{0,40}\bend\b/i);          // no plpgsql body made it in
    expect(raw).not.toMatch(/net\.http_post|Authorization|Bearer /);    // no cron command text, no header
    expect(raw).not.toMatch(/\b[0-9a-f]{32,}\b/);                       // no long hex secret
    for (const c of baseline.crons) expect(Object.keys(c).sort()).toEqual(["active", "calls_edge_function", "calls_sql_function", "jobname", "schedule"]);
    for (const f of baseline.functions) expect(Object.keys(f).sort()).toEqual(["name", "security_definer"]);
  });
  it("describes every live table either by captured columns or by a CREATE TABLE in the migrations", () => {
    expect(baseline.tables_not_described_anywhere).toEqual([]);
    const captured = baseline.tables.filter((t) => t.columns);
    for (const t of captured) expect(t.columns.length, t.name).toBe(t.column_count);
    const drift = compareWithBaseline(model, baseline);
    for (const n of drift.live_only_tables) expect(baseline.tables.find((t) => t.name === n)?.columns, n).toBeTruthy();
  });
  it("records the open-policy count, which is the fact that stops 'RLS will stop it' reasoning", () => {
    const open = baseline.policies.filter((p) => p.permissive === "permissive" && p.command === "all" && p.using === "OPEN");
    expect(open.length).toBe(baseline.counts.policies_open_to_any_authenticated_user);
    expect(open.length).toBeGreaterThan(50);
    for (const t of ["resident", "accounting_invoice", "accounting_payment", "communication_thread", "lead", "task"]) {
      const policies = baseline.policies.filter((p) => p.table === t);
      expect(policies.length, t).toBeGreaterThan(0);
    }
  });
  it("the comparison names what the repository cannot explain, in both directions", () => {
    const drift = compareWithBaseline(model, baseline);
    expect(drift.known).toBe(true);
    expect(drift.live_only_tables.length).toBeGreaterThan(50);
    expect(drift.tables_without_a_create_file).toContain("task");
    expect(drift.column_count_gaps[0].live).toBeGreaterThan(drift.column_count_gaps[0].from_migrations);
    expect(compareWithBaseline(model, null)).toMatchObject({ known: false });
  });
});

describe("the knowledge store keeps facts, beliefs and holes apart", () => {
  const knowledge = loadKnowledge(ROOT);
  const index = buildIndex({ root: ROOT });
  const baseline = loadBaseline(ROOT);
  it("the committed store is valid: known levels, real domains, real tables, pinned evidence", () => {
    const v = validateKnowledge({ knowledge, root: ROOT, index, baseline });
    expect(v.problems).toEqual([]);
    expect(knowledge.entries.length).toBeGreaterThan(15);
    for (const e of knowledge.entries) expect(LEVELS).toContain(e.provenance);
  });
  it("every evidence file still exists, so nothing is pinned to a deleted file", () => {
    const f = checkFreshness({ knowledge, root: ROOT });
    expect(f.stale.filter((s) => s.reasons.some((r) => r.includes("gone")))).toEqual([]);
  });
  it("refuses a record that cannot be checked: no evidence, bad id, unknown table, missing how_to_verify", () => {
    const bad = (e) => validateKnowledge({ knowledge: { schema_version: 1, entries: [e] }, root: ROOT, index, baseline }).problems.join(" ");
    expect(bad({ id: "no-evidence-here", topic: "x", statement: "A statement that is long enough.", provenance: "documented", added_at: "2026-01-01", added_by: "t", evidence: [] })).toMatch(/needs at least one evidence path/);
    expect(bad({ id: "BAD_ID", topic: "x", statement: "A statement that is long enough.", provenance: "documented", added_at: "2026-01-01", added_by: "t" })).toMatch(/kebab-case/);
    expect(bad({ id: "unknown-table-ref", topic: "x", statement: "A statement that is long enough.", provenance: "documented", added_at: "2026-01-01", added_by: "t", tables: ["no_such_table"], evidence: [{ path: "CLAUDE.md", sha: "a".repeat(40) }] })).toMatch(/unknown table/);
    expect(bad({ id: "bare-assumption", topic: "x", statement: "A statement that is long enough.", provenance: "assumption", added_at: "2026-01-01", added_by: "t" })).toMatch(/how_to_verify/);
    expect(bad({ id: "bare-question", topic: "x", statement: "A statement that is long enough.", provenance: "open_question", added_at: "2026-01-01", added_by: "t" })).toMatch(/what_would_answer_it/);
    expect(bad({ id: "unpinned-evidence", topic: "x", statement: "A statement that is long enough.", provenance: "verified_code", added_at: "2026-01-01", added_by: "t", evidence: [{ path: "CLAUDE.md" }] })).toMatch(/pin a 40-character sha/);
  });
  it("a record whose evidence changed goes stale and stops being a fact", () => {
    const e = makeEntry({ root: ROOT, id: "pinned-to-claude-md", topic: "x", statement: "Something that CLAUDE.md said when this was written.", provenance: "documented", evidence: ["CLAUDE.md"], addedBy: "t" });
    const k = { schema_version: 1, entries: [e] };
    expect(checkFreshness({ knowledge: k, root: ROOT }).stale).toEqual([]);
    expect(isAuthoritative(e, checkFreshness({ knowledge: k, root: ROOT }))).toBe(true);
    const moved = { ...e, evidence: [{ path: "CLAUDE.md", sha: "b".repeat(40) }] };
    const f2 = checkFreshness({ knowledge: { schema_version: 1, entries: [moved] }, root: ROOT });
    expect(f2.stale[0].reasons[0]).toMatch(/evidence changed/);
    expect(isAuthoritative(moved, f2)).toBe(false);
    const q = queryKnowledge({ schema_version: 1, entries: [moved] }, { text: "something" }, { root: ROOT });
    expect(q.facts).toEqual([]);
    expect(q.unverified[0].reason).toMatch(/evidence changed/);
  });
  it("a live-read record expires on its own", () => {
    const e = makeEntry({ root: ROOT, id: "read-from-live-once", topic: "x", statement: "Something read out of the live database.", provenance: "verified_live", verifiedAt: "2026-01-01", maxAgeDays: 30, howToVerify: "select 1", addedBy: "t" });
    const f = checkFreshness({ knowledge: { schema_version: 1, entries: [e] }, root: ROOT, today: "2026-06-01" });
    expect(f.stale[0].reasons[0]).toMatch(/read from live \d+ days ago/);
    expect(checkFreshness({ knowledge: { schema_version: 1, entries: [e] }, root: ROOT, today: "2026-01-15" }).stale).toEqual([]);
  });
  it("an assumption and an open question are never served as facts", () => {
    const k = { schema_version: 1, entries: [
      makeEntry({ root: ROOT, id: "a-working-belief", topic: "billing", statement: "A belief about billing nobody has checked yet.", provenance: "assumption", howToVerify: "read the function", addedBy: "t" }),
      makeEntry({ root: ROOT, id: "a-known-hole", topic: "billing", statement: "A question about billing nobody has answered.", provenance: "open_question", whatWouldAnswerIt: "ask the owner", addedBy: "t" }),
    ] };
    const q = queryKnowledge(k, { topic: "billing" }, { root: ROOT });
    expect(q.facts).toEqual([]);
    expect(q.unverified.map((x) => x.id)).toEqual(["a-working-belief"]);
    expect(q.questions.map((x) => x.id)).toEqual(["a-known-hole"]);
    expect(AUTHORITATIVE_LEVELS).not.toContain("assumption");
    expect(AUTHORITATIVE_LEVELS).not.toContain("open_question");
  });
  it("the seeded store answers the questions an agent actually asks", () => {
    const access = queryKnowledge(knowledge, { text: "rls policy authenticated" }, { root: ROOT });
    expect(access.facts.map((f) => f.id)).toContain("rls-is-not-the-authorization-layer");
    const money = queryKnowledge(knowledge, { table: "accounting_invoice" }, { root: ROOT });
    expect(money.facts.map((f) => f.id)).toContain("invoice-balance-is-the-ar-number");
    const deploy = queryKnowledge(knowledge, { topic: "deployment" }, { root: ROOT });
    expect([...deploy.facts, ...deploy.questions].map((f) => f.id)).toContain("netlify-deploy-signal-on-main-is-unobserved");
    expect(deploy.questions.map((q) => q.id)).toContain("netlify-deploy-signal-on-main-is-unobserved");
  });
  it("a documented record pins the SECTION it cites, so an unrelated edit elsewhere in the document does not stale it", () => {
    const heading = "3. ABSOLUTE ARCHITECTURE RULES";
    const sec = sectionText(ROOT, "CLAUDE.md", heading);
    expect(sec).toMatch(/Assignment is the source of truth/i);
    expect(sec.length).toBeLessThan(fs.readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8").length / 2);
    const pinned = evidenceSha(ROOT, { path: "CLAUDE.md", heading });
    expect(pinned).toMatch(/^[0-9a-f]{40}$/);
    expect(evidenceSha(ROOT, { path: "CLAUDE.md" })).not.toBe(pinned);        // not the file's blob sha
    expect(sectionText(ROOT, "CLAUDE.md", "a heading that does not exist")).toBeNull();
    // every committed record that cites a heading still resolves to a section
    for (const e of loadKnowledge(ROOT).entries) for (const x of e.evidence ?? []) {
      if (x.heading) expect(sectionText(ROOT, x.path, x.heading), `${e.id} -> ${x.heading}`).not.toBeNull();
    }
  });
  it("makeEntry pins what it is given and never claims a sha it did not read", () => {
    const e = makeEntry({ root: ROOT, id: "made-by-hand", topic: "x", statement: "A statement long enough to be valid.", provenance: "verified_code", evidence: ["src/lib/dateLA.js", "does/not/exist.js"], addedBy: "t" });
    expect(e.evidence[0].sha).toMatch(/^[0-9a-f]{40}$/);
    expect(e.evidence[1].sha).toBeNull();
  });
});

// The re-pin gate is the only mechanical reason an engineering run has to OPEN the knowledge store rather than only write to
// it: change a file the store cites and CI makes you re-read the record. These tests are about who the gate blames.
describe("the re-pin gate blames the change that staled a record, nobody else", () => {
  const knowledge = {
    entries: [
      { id: "a", provenance: "verified_code", evidence: [{ path: "src/a.js", sha: "old" }] },
      { id: "b", provenance: "documented", evidence: [{ path: "CLAUDE.md", heading: "H", sha: "old" }] },
      { id: "fresh", provenance: "verified_code", evidence: [{ path: "src/a.js", sha: "current" }] },
    ],
  };
  const freshness = { stale: [
    { id: "a", reasons: ["evidence changed since it was recorded: src/a.js"] },
    { id: "b", reasons: ["evidence changed since it was recorded: CLAUDE.md (\"H\")"] },
  ] };

  it("lists a stale record whose evidence THIS change touched", () => {
    const r = recordsNeedingRepin({ knowledge, freshness, changedFiles: ["src/a.js", "src/unrelated.js"] });
    expect(r.map((x) => x.id)).toEqual(["a"]);
    expect(r[0].changed_evidence).toEqual(["src/a.js"]);
    expect(r[0].reasons[0]).toMatch(/changed since it was recorded/);
  });

  it("does NOT list a record that was already stale before this change - that is somebody else's re-read", () => {
    expect(recordsNeedingRepin({ knowledge, freshness, changedFiles: ["src/elsewhere.js"] })).toEqual([]);
    expect(recordsNeedingRepin({ knowledge, freshness, changedFiles: [] })).toEqual([]);
  });

  it("does NOT list a record that is still fresh, even when the change touched the file it cites", () => {
    // "fresh" cites src/a.js too but is not in the stale list, so touching that file is not by itself a failure.
    const r = recordsNeedingRepin({ knowledge, freshness, changedFiles: ["src/a.js", "CLAUDE.md"] });
    expect(r.map((x) => x.id)).toEqual(["a", "b"]);
    expect(r.map((x) => x.id)).not.toContain("fresh");
  });

  it("takes a Set as readily as an array, because the caller builds one from git output", () => {
    expect(recordsNeedingRepin({ knowledge, freshness, changedFiles: new Set(["CLAUDE.md"]) }).map((x) => x.id)).toEqual(["b"]);
  });

  it("the committed store is clean against itself: nothing cited is stale right now", () => {
    const k = loadKnowledge(ROOT);
    const f = checkFreshness({ knowledge: k, root: ROOT });
    const every = new Set(k.entries.flatMap((e) => (e.evidence ?? []).map((x) => x.path)));
    // Pretend this change touched EVERY cited file: with a clean store nothing is owed, which is what main must look like.
    expect(recordsNeedingRepin({ knowledge: k, freshness: f, changedFiles: every })).toEqual([]);
  });

  it("the CI job actually runs the gate against the pull request's base", () => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/care-hub-pr.yml"), "utf8");
    expect(wf).toMatch(/knowledge\.mjs check --changed-since/);
    expect(wf).toMatch(/fetch-depth: 0/);                                   // the diff needs the base commit
  });

  it("a section pin covers the heading's own body and NOT its subsections", () => {
    // A `##` section of CLAUDE.md runs to the next `##`, which is tens of thousands of characters and dozens of unrelated
    // `###` subsections. Pinning that is barely narrower than pinning the file, so every record would stale on every edit.
    const own = sectionText(ROOT, "CLAUDE.md", "10. USER ROLES AND ACCESS");
    expect(own).toMatch(/FULL_ACCESS_ROLES/);                                 // the claim it is cited for
    expect(own).not.toMatch(/Bed Lease access/);                              // a sibling subsection beneath it
    expect(own.length).toBeLessThan(4000);
    // and a heading with no subsections is unaffected
    expect(sectionText(ROOT, "CLAUDE.md", "3. ABSOLUTE ARCHITECTURE RULES")).toMatch(/Assignment is the source of truth/i);
    // every committed record that cites a heading must find its claim in that heading's OWN body, not a subsection
    for (const e of loadKnowledge(ROOT).entries) for (const x of e.evidence ?? []) {
      if (!x.heading) continue;
      const sec = sectionText(ROOT, x.path, x.heading);
      expect(sec, `${e.id} -> ${x.heading}`).not.toBeNull();
      expect(sec.length, `${e.id} -> ${x.heading} is too wide to be a useful pin`).toBeLessThan(10000);
    }
  });
  it("repin keeps a section pin a section pin", () => {
    // Re-pinning a record that cites one SECTION must not widen it to the whole document: that would make the record go stale
    // on every unrelated edit, which is exactly what section pinning exists to prevent.
    const heading = "3. ABSOLUTE ARCHITECTURE RULES";
    const e = makeEntry({ root: ROOT, id: "x", topic: "t", statement: "A statement long enough to be valid.", provenance: "documented",
                          evidence: [{ path: "CLAUDE.md", heading }], addedBy: "t" });
    expect(e.evidence[0].heading).toBe(heading);
    expect(e.evidence[0].sha).toBe(evidenceSha(ROOT, { path: "CLAUDE.md", heading }));
    expect(e.evidence[0].sha).not.toBe(evidenceSha(ROOT, { path: "CLAUDE.md" }));
    const cli = fs.readFileSync(path.join(ROOT, "scripts/agent/knowledge.mjs"), "utf8");
    expect(cli).toMatch(/x\.heading \? \{ path: x\.path, heading: x\.heading \} : x\.path/);
  });
});

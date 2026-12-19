// db-baseline.mjs builds docs/agent/context/db-baseline.json, which is what the
// engineering agent reads instead of guessing at the schema.
//
// It had two problems worth a test. It could only be fed by hand - seven .txt
// files somebody saved from seven queries - so the agent planned against a
// photograph whose age depended on who remembered. And it had no test at all,
// so the hand-fed path could break silently.
//
// --snapshot takes the single JSON document public.ai_dev_schema_snapshot()
// returns. Both paths must produce the same shape, and neither may write a
// secret: the builder's own scanner refuses, and these cases prove it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CLI = path.join(ROOT, "scripts/agent/db-baseline.mjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "dbbaseline-"));
const build = (args, { expectFail = false } = {}) => {
  try {
    const out = execFileSync("node", [CLI, ...args], { encoding: "utf8", cwd: ROOT });
    if (expectFail) assert.fail(`expected a failure, got:\n${out}`);
    return out;
  } catch (e) {
    if (!expectFail) assert.fail(`unexpected failure: ${e.stderr || e.message}`);
    return String(e.stderr || "");
  }
};

const SNAPSHOT = {
  read_at: "2026-12-01",
  tables: [{ name: "widget", rls: true, column_count: 2,
    columns: [{ name: "id", type: "uuid", nullable: false }, { name: "amount", type: "numeric(12,2)", nullable: true }] }],
  views: [{ name: "widget_view", column_count: 1, security_invoker: true }],
  functions: [{ name: "do_thing", security_definer: true }, { name: "plain", security_definer: false }],
  policies: [{ table: "widget", name: "widget_all", command: "ALL", roles: ["authenticated"], permissive: "PERMISSIVE", using: "OPEN", check: "OPEN" }],
  triggers: [{ table: "widget", name: "t1", timing: "BEFORE", events: ["INSERT"], for_each: "ROW", function: "f", enabled: true }],
  crons: [{ jobname: "nightly", schedule: "0 14 * * *", active: true, calls_edge_function: "sweep", calls_sql_function: null }],
};

const writeSnapshot = (dir, body = SNAPSHOT) => {
  const p = path.join(dir, "snapshot.json");
  fs.writeFileSync(p, JSON.stringify(body));
  return p;
};

test("the snapshot builds a baseline with the schema intact", () => {
  const dir = tmp();
  const out = path.join(dir, "out.json");
  build(["--snapshot", writeSnapshot(dir), "--out", out]);
  const b = JSON.parse(fs.readFileSync(out, "utf8"));

  assert.equal(b.read_at, "2026-12-01", "the date the database was read comes from the snapshot");
  assert.deepEqual(b.tables.map((t) => t.name), ["widget"]);
  assert.equal(b.tables[0].rls, true);
  assert.equal(b.tables[0].columns[1].type, "numeric(12,2)", "an exact column type survives");
  assert.equal(b.views[0].security_invoker, true, "whether a view runs as the caller is carried through");
  assert.equal(b.policies[0].using, "OPEN");
  assert.equal(b.policies[0].command, "all", "the command is normalised to lower case");
  assert.equal(b.crons[0].calls_edge_function, "sweep");
  assert.equal(b.counts.functions_security_definer, 1);
  assert.equal(b.counts.policies_open_to_any_authenticated_user, 1);
});

test("the hand-fed .txt path still works and agrees with the snapshot path", () => {
  const dir = tmp();
  const w = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  w("tables.txt", "widget|2|1");
  w("cols.txt", "widget|id:uuid:1,amount:numeric(12,2):0");
  w("views.txt", "widget_view|1");
  w("fns.txt", "do_thing*, plain");
  w("policies.txt", "widget|widget_all|ALL|authenticated|PERMISSIVE|OPEN|OPEN");
  w("triggers.txt", "widget|t1|BEFORE|INSERT|ROW|f|enabled");
  w("crons.txt", "nightly|0 14 * * *|1|sweep|");

  const fromTxt = path.join(dir, "txt.json");
  build(["--in", dir, "--read-at", "2026-12-01", "--out", fromTxt]);
  const a = JSON.parse(fs.readFileSync(fromTxt, "utf8"));

  const sdir = tmp();
  const fromSnap = path.join(sdir, "snap.json");
  build(["--snapshot", writeSnapshot(sdir), "--out", fromSnap]);
  const b = JSON.parse(fs.readFileSync(fromSnap, "utf8"));

  // the parts both inputs describe must come out identical
  for (const key of ["tables", "functions", "policies", "triggers", "crons"]) {
    assert.deepEqual(a[key], b[key], `${key} differs between the two input paths`);
  }
  assert.equal(a.read_at, b.read_at);
});

test("neither path will write a secret into a committed file", () => {
  const dir = tmp();
  const leaky = structuredClone(SNAPSHOT);
  // a cron command is never returned by the snapshot function, but if one ever
  // reached this builder it must still refuse rather than commit it.
  leaky.crons[0].calls_sql_function = "sk-ant-api03-" + "a".repeat(40);
  const err = build(["--snapshot", writeSnapshot(dir, leaky), "--out", path.join(dir, "o.json")], { expectFail: true });
  assert.match(err, /refusing to write/);
  assert.equal(fs.existsSync(path.join(dir, "o.json")), false, "nothing is written when a secret is found");
});

test("it refuses an unusable snapshot instead of writing a half-built baseline", () => {
  const dir = tmp();
  const p = path.join(dir, "snapshot.json");
  fs.writeFileSync(p, JSON.stringify({ read_at: "2026-12-01", tables: [] }));
  const err = build(["--snapshot", p, "--out", path.join(dir, "o.json")], { expectFail: true });
  assert.match(err, /missing the "views" list/);
});

test("it will not take both inputs at once", () => {
  const dir = tmp();
  const err = build(["--snapshot", writeSnapshot(dir), "--in", dir, "--out", path.join(dir, "o.json")], { expectFail: true });
  assert.match(err, /not both/);
});

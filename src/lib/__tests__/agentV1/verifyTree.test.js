import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { spawnPlan, runCommand } from "../../../../infra/agent/lib/cmd.mjs";
import { initSnapshotRepo } from "../../../../infra/agent/lib/snapshotRepo.mjs";
import { judgeChange } from "../../../../infra/agent/lib/judge.mjs";
import { validateTask } from "../../../../infra/agent/lib/task.mjs";
import { tempRepo, G, REPO_ROOT } from "./helpers.js";

// Why this file exists: the first real hosted implementation produced a CORRECT change that the full `npx vitest run` rejected, for reasons
// that had nothing to do with the change. (1) The repository's own infrastructure tests used "the current checkout" as the pre-change
// snapshot, so once the agent had created the files the task asks for, they objected to those files existing. (2) The verification tree was
// not a git repository, which a large part of the suite needs. (3) A test shelled out to `ps`, which the image does not have. (4) The task's
// "never mention money fields" patterns also rejected the TEST that proves the fields are excluded. These tests pin the corrected behaviour
// with the REAL pilot task and a stand-in implementation of it. Nothing here weakens a check: a genuinely failing test still fails.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vt-"));
const pilot = validateTask(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "docs/agent/tasks/transportation-rides-csv-export.task.json"), "utf8"))).task;
const MODEL = "src/lib/transportRidesCsvModel.js", TEST = "src/lib/__tests__/transportRidesCsvModel.test.js";

// A stand-in for what the agent writes: an explicit ALLOWLIST of columns in the source (no money-field name anywhere in it) ...
const STAND_IN_MODEL = `const COLUMNS = [["Date", "ride_date"], ["Pickup time", "pickup_time"], ["Destination", "destination"], ["Driver", "driver_name"], ["Status", "status"], ["Cancelled", "cancelled"]];
export const HEADERS = COLUMNS.map(([h]) => h);
const neutralise = (v) => { const s = String(v ?? ""); return /^[=+\\-@\\t\\r]/.test(s) ? "'" + s : s; };
export function buildRideRows(rides = []) { return rides.map((r) => COLUMNS.map(([, k]) => (k === "cancelled" ? (r[k] ? "Yes" : "No") : neutralise(r[k])))); }
`;
// ... and a TEST that names the excluded fields in order to prove they are excluded.
const STAND_IN_TEST = `import { describe, it, expect } from "vitest";
import { HEADERS, buildRideRows } from "../transportRidesCsvModel.js";
const MONEY_FIELDS = ["ride_total", "payout"];
describe("transport rides csv model", () => {
  it("exports exactly the allowed columns and none of the money fields", () => {
    expect(HEADERS).toEqual(["Date", "Pickup time", "Destination", "Driver", "Status", "Cancelled"]);
    const rows = buildRideRows([{ ride_date: "2026-03-08", destination: "=HYPERLINK(1)", ride_total: 99.5, payout: 12.25, cancelled: false }]);
    for (const f of MONEY_FIELDS) expect(HEADERS.join()).not.toContain(f);
    expect(rows[0].join("|")).not.toMatch(/99\\.5|12\\.25/); expect(rows[0][2]).toBe("'=HYPERLINK(1)");
  });
});
`;
const FAILING_TEST = `import { it, expect } from "vitest";\nit("a genuinely failing application test", () => { expect(1 + 1).toBe(3); });\n`;

/** A throw-away repo: the committed tree of THIS checkout (HEAD) -- the same files a verification container would be given. */
function extractHead(dest) {
  const a = spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: REPO_ROOT, maxBuffer: 512 * 1024 * 1024 });
  if (a.status !== 0) throw new Error(`git archive failed: ${a.stderr}`);
  fs.mkdirSync(dest, { recursive: true }); const x = spawnSync("tar", ["-x", "-C", dest], { input: a.stdout }); if (x.status !== 0) throw new Error("tar -x failed");
}
const write = (root, files) => { for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), c); } };

describe("the verification tree becomes a one-commit git repository (as the unprivileged user, with the hardened git settings)", () => {
  it("a tarball-extracted tree (no .git) is turned into a repository whose HEAD contains every file, and honours .gitignore", () => {
    const d = tmp(); write(d, { "a.txt": "x\n", "src/lib/b.js": "export const b = 1;\n", ".gitignore": "node_modules\nignored.txt\n", "ignored.txt": "no\n" });
    expect(fs.existsSync(path.join(d, ".git"))).toBe(false); initSnapshotRepo({ dir: d, home: tmp() });
    const files = G(d, "ls-files").trim().split("\n").sort(); expect(files).toEqual([".gitignore", "a.txt", "src/lib/b.js"]);
    expect(G(d, "rev-list", "--count", "HEAD").trim()).toBe("1"); expect(G(d, "status", "--porcelain").trim()).toBe("");
  });
  it("a hostile global git config (init template with hooks, fsmonitor, filters) has no effect on it", () => {
    const home = tmp(), d = tmp(), tpl = path.join(home, "tpl"), mark = path.join(home, "ran"); fs.mkdirSync(path.join(tpl, "hooks"), { recursive: true });
    fs.writeFileSync(path.join(tpl, "hooks", "post-commit"), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 }); fs.writeFileSync(path.join(tpl, "hooks", "pre-commit"), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, ".gitconfig"), `[init]\n\ttemplateDir = ${tpl}\n[core]\n\tfsmonitor = ${path.join(home, "x.sh")}\n`); fs.writeFileSync(path.join(home, "x.sh"), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    write(d, { "a.txt": "x\n" }); const prev = process.env.HOME; process.env.HOME = home;
    try { initSnapshotRepo({ dir: d, home }); } finally { process.env.HOME = prev; }
    expect(fs.existsSync(mark)).toBe(false); expect(fs.existsSync(path.join(d, ".git", "hooks", "post-commit"))).toBe(false);
  });
  it("fails closed with a clear message if git cannot do it", () => {
    expect(() => initSnapshotRepo({ dir: tmp(), spawn: () => ({ status: 128, stderr: "fatal: boom" }) })).toThrow(/could not create the snapshot repository \(git init failed: exit 128; fatal: boom\)/);
    expect(() => initSnapshotRepo({ dir: tmp(), spawn: (c, a) => ({ status: a.includes("add") ? 1 : 0, stderr: "no" }) })).toThrow(/git add failed/);
  });
  it("git is told the directory with -C and is never given a cwd option (a capability-less root runner cannot chdir into the test user's private tmpfs before dropping privileges)", () => {
    const calls = []; initSnapshotRepo({ dir: tmp(), spawn: (c, a, o) => { calls.push([c, a, o]); return { status: 0 }; } });
    expect(calls).toHaveLength(3); for (const [c, a, o] of calls) { expect(c).toBe("git"); expect(a.slice(0, 1)).toEqual(["-C"]); expect(o.cwd).toBeUndefined(); }
    const priv = []; initSnapshotRepo({ dir: "/work/repo", as: { uid: 10002, gid: 10002 }, spawn: (c, a, o) => { priv.push(o); return { status: 0 }; } }); expect(priv.every((o) => o.uid === 10002 && o.gid === 10002)).toBe(true);
  });
  it("infra/agent/main.mjs stages the verification tree this way: after extraction, before node_modules is linked, and a failure stops verification", () => {
    const s = fs.readFileSync(path.join(REPO_ROOT, "infra/agent/main.mjs"), "utf8"); const f = s.slice(s.indexOf("function stageTreeAsTestUser"), s.indexOf("function installDeps"));
    expect(f).toMatch(/initSnapshotRepo\(\{ dir: WORK, as \}\)/); expect(f.indexOf("tar")).toBeLessThan(f.indexOf("initSnapshotRepo")); expect(f.indexOf("initSnapshotRepo")).toBeLessThan(f.indexOf('"ln"'));
    expect(f).toMatch(/catch \(e\) \{ die\(e\.message\); \}/);
  });
});

describe("starting verification commands as the unprivileged user (the live container could not: chdir happened before the uid drop)", () => {
  it("with an identity there is NO cwd spawn option: a trampoline cd's after the uid change, then execs the real command with its arguments intact", () => {
    const p = spawnPlan("npx", ["vitest", "run", "a b.test.js"], { cwd: "/work/repo", identity: { uid: 10002, gid: 10002 } });
    expect(p.file).toBe("/bin/sh"); expect(p.opts).toEqual({ uid: 10002, gid: 10002 }); expect(p.opts.cwd).toBeUndefined();
    expect(p.args).toEqual(["-c", 'cd -- "$1" || exit 126; shift; exec "$@"', "sh", "/work/repo", "npx", "vitest", "run", "a b.test.js"]);
    expect(spawnPlan("npx", ["x"], { cwd: "/w", identity: null })).toEqual({ file: "npx", args: ["x"], opts: { cwd: "/w" } });
  });
  it("the trampoline really runs the command in the directory (also with odd directory names, and a failing cd is a clear non-zero exit)", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "vt- odd -")); fs.writeFileSync(path.join(d, "marker.txt"), "x");
    const out = spawnSync(...(() => { const p = spawnPlan("sh", ["-c", "ls marker.txt && printf '%s' \"$PWD\""], { cwd: d, identity: { uid: process.getuid(), gid: process.getgid() } }); return [p.file, p.args, { ...p.opts, encoding: "utf8" }]; })());
    expect(out.status).toBe(0); expect(out.stdout).toContain("marker.txt"); expect(out.stdout).toContain(d);
    const gone = spawnPlan("true", [], { cwd: path.join(d, "does-not-exist"), identity: { uid: process.getuid(), gid: process.getgid() } }); expect(spawnSync(gone.file, gone.args, gone.opts).status).toBe(126);
    const r = await runCommand("npx vitest --version", { cwd: d, identity: { uid: process.getuid(), gid: process.getgid() } }); expect(r.code).not.toBe(127);   // 127 = could not even start
  });
  it("runCommand and runVitestEvidence both use it (no cwd + identity spawn is left)", () => {
    for (const f of ["infra/agent/lib/cmd.mjs", "infra/agent/lib/verifyRunner.mjs"]) { const c = fs.readFileSync(path.join(REPO_ROOT, f), "utf8"); expect(c, f).toMatch(/spawnPlan\(/); expect(c, f).not.toMatch(/spawn\([^)]*\{ cwd,[^}]*uid: identity\.uid/); }
  });
});

describe("the policy: the TEST that proves money fields are excluded may name them; the shipped source may not", () => {
  const base = { "src/components/residents/TransportationTab.jsx": "export default function T() { return null; }\n", "src/lib/reportExporters.js": "export const exportCSV = () => {};\n" };
  const judge = (files) => { const r = tempRepo(base); write(r.dir, files); G(r.dir, "add", "-A"); return judgeChange({ cwd: r.dir, base: r.sha, head: "INDEX", task: pilot }); };
  it("the stand-in implementation (allowlist source + test naming ride_total and payout) passes the policy", () => { const v = judge({ [MODEL]: STAND_IN_MODEL, [TEST]: STAND_IN_TEST }); expect(v.violations ?? []).toEqual([]); expect(v.ok).toBe(true); });
  it("a source file cannot reach the exempt test file's field names by importing it", () => {
    for (const imp of ['import { MONEY_FIELDS } from "./__tests__/transportRidesCsvModel.test.js";', 'import x from "./transportRidesCsvModel.test";', 'const m = await import("./__tests__/helper.js");', 'const m = require("./foo.spec.js");']) {
      const v = judge({ [MODEL]: STAND_IN_MODEL + imp + "\n", [TEST]: STAND_IN_TEST }); expect(v.ok, imp).toBe(false); expect(v.violations.some((x) => /may not import from a test file/.test(x.why) && x.file.includes(MODEL)), imp).toBe(true);
    }
    expect(judge({ [MODEL]: STAND_IN_MODEL, [TEST]: STAND_IN_TEST }).ok).toBe(true);   // the test importing the model is, of course, fine
  });
  it("the SAME names in the shipped source are still refused (the money-field protection is not weakened)", () => {
    for (const bad of ["// never export ride_total\\n", "const SKIP = ['payout'];\\n", "export const x = r.ride_total;\\n"]) {
      const v = judge({ [MODEL]: STAND_IN_MODEL + bad.replace(/\\n/g, "\n"), [TEST]: STAND_IN_TEST }); expect(v.ok, bad).toBe(false);
      expect(v.violations.some((x) => x.rule === "forbidden-content" && x.file.includes(MODEL) && /ride_total|payout/.test(x.why)), bad).toBe(true);
    }
  });
  it("tests are NOT exempt from the patterns that protect the data layer and the clock", () => {
    for (const bad of ["await supabase.from('ride').select();", "fetch('/api/rides');", "const d = new Date().toISOString().slice(0, 10);", "base44.entities.Ride.list();"]) {
      const v = judge({ [MODEL]: STAND_IN_MODEL, [TEST]: STAND_IN_TEST + `// ${bad}\n` }); expect(v.ok, bad).toBe(false); expect(v.violations.some((x) => x.rule === "forbidden-content" && x.file.includes(TEST)), bad).toBe(true);
    }
  });
  it("a helper that merely lives in a __tests__ folder is not a test file and gets no exemption", () => {
    const t = validateTask({ ...JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "docs/agent/tasks/transportation-rides-csv-export.task.json"), "utf8")), allowed_paths: [MODEL, TEST, "src/lib/__tests__/helper.js"], max_files: 4 }).task;
    const r = tempRepo(base); write(r.dir, { [MODEL]: STAND_IN_MODEL, [TEST]: STAND_IN_TEST, "src/lib/__tests__/helper.js": "export const f = 'payout';\n" }); G(r.dir, "add", "-A");
    expect(judgeChange({ cwd: r.dir, base: r.sha, head: "INDEX", task: t }).violations.some((x) => x.file.includes("src/lib/__tests__/helper.js") && x.rule === "forbidden-content")).toBe(true);
  });
  it("the pilot task keeps the data-layer patterns for everything and the money-field patterns for source only", () => {
    expect(pilot.forbidden_added_patterns).toEqual(expect.arrayContaining(["\\.from\\(", "\\.rpc\\(", "supabase", "\\bfetch\\(", "base44\\.entities"]));
    expect(pilot.forbidden_added_patterns_source_only).toEqual(["ride_total", "payout"]); expect(pilot.forbidden_added_patterns).not.toContain("payout");
  });
});

describe("the SAME implementation tree verifies correctly in a verification-shaped tree (extracted tarball, no .git, stand-in implementation present)", () => {
  const vitest = path.join(fs.realpathSync(path.join(REPO_ROOT, "node_modules")), "vitest", "vitest.mjs");
  const verify = (dir, files) => spawnSync(process.execPath, [vitest, "run", ...files], { cwd: dir, encoding: "utf8", timeout: 570_000, maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: tmp(), CI: "1", NO_COLOR: "1" } });
  const staged = []; afterAll(() => { for (const d of staged) fs.rmSync(d, { recursive: true, force: true }); });   // each staged tree is ~46 MB; /tmp in the sandbox is small
  const stage = (impl) => { const d = tmp(); staged.push(d); extractHead(d); write(d, impl); expect(fs.existsSync(path.join(d, ".git"))).toBe(false); initSnapshotRepo({ dir: d, home: tmp() }); fs.symlinkSync(fs.realpathSync(path.join(REPO_ROOT, "node_modules")), path.join(d, "node_modules")); return d; };

  it("the infrastructure suites that failed in the live run pass with the agent's new files tracked in the tree", () => {
    const d = stage({ [MODEL]: STAND_IN_MODEL, [TEST]: STAND_IN_TEST });
    expect(G(d, "ls-files").split("\n")).toEqual(expect.arrayContaining([MODEL, TEST]));
    const r = verify(d, ["src/lib/__tests__/agentV1/reportRepair.test.js", "src/lib/__tests__/agentV1/context.test.js", "src/lib/__tests__/agentV1/secrets.test.js", "src/lib/__tests__/agentV1/hosted.test.js", "src/lib/__tests__/agentV1/hostedHardening.test.js", TEST]);
    expect(r.stdout + r.stderr).toMatch(/Tests\s+\d+ passed/); expect(r.status).toBe(0);
  }, 600_000);

  it("a genuinely failing application test in the same tree still fails the run (so it still blocks publication)", () => {
    const d = stage({ [MODEL]: STAND_IN_MODEL, [TEST]: FAILING_TEST });
    const r = verify(d, [TEST]); expect(r.status).not.toBe(0); expect(r.stdout + r.stderr).toMatch(/1 failed/);
  }, 300_000);
});

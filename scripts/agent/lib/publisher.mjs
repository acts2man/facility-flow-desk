// Trusted publisher core. Runs on the host with the OWNER's credentials; the agent never sees them. Everything the agent produced is
// hostile input: only changes.patch is used, it is applied in a throw-away worktree and the RESULTING TREE is judged against the host's
// own copy of the task. Verification happens in fresh no-network containers, one step per container, and the only trusted result of a
// step is the container's EXIT CODE. What is published is the verified tree object itself (commit-tree), never a re-applied patch,
// and it is re-judged from git objects immediately before the push.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { git } from "../../../infra/agent/lib/changeSet.mjs";
import { judgeChange } from "../../../infra/agent/lib/judge.mjs";
import { validateTask } from "../../../infra/agent/lib/task.mjs";
import { investigationCoversTask } from "../../../infra/agent/lib/investigation.mjs";
import { buildPrBody } from "./prBody.mjs";
import { verifyArgs, selftestArgs, assertHardened, IMAGE } from "./dockerArgs.mjs";
import { containsSecretValue } from "./secretValue.mjs";
import { text, dockerEnv } from "./exec.mjs";

const fail = (stage, why, detail) => ({ ok: false, stage, why, detail });
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const MAX = { "changes.patch": 5 * 1024 * 1024, default: 1024 * 1024 };
const STAGES = new Set(["passed", "tests", "verify", "policy", "reproduce", "not-red", "not-green", "red-confirmed", "model", "timeout", "valid"]);

/** Read a host-written output file: regular file only, size capped. */
function readOut(dir, name) {
  const p = path.join(dir, name); const st = fs.lstatSync(p);
  if (!st.isFile() || st.size > (MAX[name] ?? MAX.default)) throw new Error(`${name} is not an acceptable file`);
  return fs.readFileSync(p);
}

/** Apply the patch in a throw-away worktree and judge the resulting tree. */
export function judgePatch({ repoRoot, sha, patchFile, task }) {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-publish-"));
  const cleanup = () => { try { git(["worktree", "remove", "--force", wt], { cwd: repoRoot }); } catch { /* best effort */ } fs.rmSync(wt, { recursive: true, force: true }); };
  try {
    git(["worktree", "add", "--detach", wt, sha], { cwd: repoRoot });
    try { git(["apply", "--check", "--index", "--whitespace=nowarn", patchFile], { cwd: wt }); git(["apply", "--index", "--whitespace=nowarn", patchFile], { cwd: wt }); }
    catch (e) { return { ...fail("apply", "the patch does not apply cleanly to the snapshot commit", String(e.stderr ?? e.message).slice(0, 300)), cleanup }; }
    const verdict = judgeChange({ cwd: wt, base: sha, head: "INDEX", task });
    if (!verdict.ok) return { ...fail("policy", "patch violates the policy", verdict.violations), cleanup };
    const tree = git(["write-tree"], { cwd: wt }).toString().trim();
    return { ok: true, tree, files: verdict.files, totals: verdict.totals, cleanup };
  } catch (e) { return { ...fail("worktree", "could not prepare the worktree", String(e.message).slice(0, 300)), cleanup }; }
}

/** Base tree + ONLY the given paths taken from `tree`. This is the tree the regression test must fail on. */
export function treeWithPaths({ repoRoot, base, tree, paths }) {
  const idxFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-idx-")), "index");
  const env = { ...process.env, GIT_INDEX_FILE: idxFile };
  const g = (args, input) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: repoRoot, env, input, maxBuffer: 64 * 1024 * 1024 }).toString().trim();
  try {
    g(["read-tree", base]);
    for (const p of paths) {
      const ls = g(["ls-tree", tree, "--", p]); const m = /^(\d{6}) blob ([0-9a-f]+)\t/.exec(ls);
      if (!m) throw new Error(`regression test not in the patched tree: ${p}`);
      g(["update-index", "--add", "--cacheinfo", `${m[1]},${m[2]},${p}`]);
    }
    return g(["write-tree"]);
  } finally { fs.rmSync(path.dirname(idxFile), { recursive: true, force: true }); }
}

/**
 * The archive fed to a verification container must contain EXACTLY the files of the tree: `git archive` honours export-ignore from
 * .gitattributes inside the tree, which could hide files from the check that are still published. Compare lists; refuse on any gap.
 */
export function archiveMatchesTree({ repoRoot, tree, tar }) {
  const want = git(["ls-tree", "-r", "-z", "--name-only", tree], { cwd: repoRoot }).toString("utf8").split("\0").filter(Boolean).sort();
  const r = spawnSync("tar", ["-t", "-f", "-"], { input: tar, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) return false;
  const got = r.stdout.toString("utf8").split("\n").filter((l) => l && !l.endsWith("/")).sort();
  return got.length === want.length && got.every((x, i) => x === want[i]);
}

/** Publisher/agent code must equal origin/main. Called before verification when publishing, and again inside publish(). */
export function assertToolingMatchesMain({ repoRoot, run }) {
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  must(run("git", ["fetch", "origin", "main"], { cwd: repoRoot }), "git fetch");
  if (run("git", ["diff", "--quiet", "origin/main", "--", "scripts/agent", "infra/agent"], { cwd: repoRoot }).code !== 0) throw new Error("publisher/agent code in this checkout differs from origin/main; publish only with reviewed, merged tooling");
  if (text(run("git", ["status", "--porcelain", "--", "scripts/agent", "infra/agent"], { cwd: repoRoot }).stdout).trim()) throw new Error("uncommitted changes in publisher/agent code");
}

/** One verification step in a fresh container. ok = exit code 0 and nothing else. */
export function verifyStep({ run, repoRoot, tree, taskFile, runRoot, step }) {
  const name = `agentverify-${crypto.randomBytes(5).toString("hex")}`;
  const args = verifyArgs({ name, taskFile, step }); assertHardened(args, { kind: "verify", runRoot });
  const tar = git(["archive", "--format=tar", tree], { cwd: repoRoot });
  if (!archiveMatchesTree({ repoRoot, tree, tar })) return { step, ok: false, code: -1 };   // files hidden from the check (export-ignore) -> fail
  const r = run("docker", args, { input: tar, env: dockerEnv(), timeout: 45 * 60_000 });
  try { run("docker", ["rm", "-f", name], { env: dockerEnv() }); } catch { /* already gone (--rm) */ }
  return { step, ok: r.code === 0 && !r.timedOut, code: r.code };
}

/** Everything up to (not including) pushing. */
export function prepare({ repoRoot, runDir, hostTaskFile, run, env = process.env }) {
  const meta = readJson(path.join(runDir, "meta.json"));
  const rawTask = fs.readFileSync(hostTaskFile);
  if (crypto.createHash("sha256").update(rawTask).digest("hex") !== meta.task_sha256) return fail("task", "the task file changed since the run started");
  const v = validateTask(JSON.parse(rawTask.toString("utf8")));
  if (!v.ok) return fail("task", "task invalid", v.errors);
  const task = v.task;
  if (meta.mode !== "implement") return fail("task", "this run was an investigation, not an implementation");
  if (task.require_investigation && !meta.investigation_sha256) return fail("task", "this task requires an investigation and the run did not use one");
  const outDir = path.join(runDir, "out");
  let result, patchBuf;
  try { result = JSON.parse(readOut(outDir, "result.json")); patchBuf = readOut(outDir, "changes.patch"); } catch (e) { return fail("output", `agent output unusable: ${e.message}`); }
  if (result.status !== "passed" || result.task_id !== task.id) return fail("output", `agent did not pass (status ${String(result.status).slice(0, 20)})`);
  if (env.ANTHROPIC_API_KEY && containsSecretValue(patchBuf, env.ANTHROPIC_API_KEY)) return fail("output", "the patch contains the model key");

  const runRoot = path.dirname(runDir);
  // The verification containers mount a fresh copy of the host-verified task file from inside the run directory.
  fs.mkdirSync(path.join(runDir, "verify"), { recursive: true, mode: 0o700 });
  const taskFile = path.join(runDir, "verify", "task.json"); fs.writeFileSync(taskFile, rawTask, { mode: 0o644 });
  const judged = judgePatch({ repoRoot, sha: meta.source_sha, patchFile: path.join(outDir, "changes.patch"), task });
  try {
    if (!judged.ok) return fail(judged.stage, judged.why, judged.detail);
    const steps = [];
    const offline = selftestArgs({ name: `agentoffline-${crypto.randomBytes(5).toString("hex")}`, taskFile, offline: true }); assertHardened(offline, { kind: "selftest-offline", runRoot });
    const so = run("docker", offline, { env: dockerEnv(), timeout: 120_000 });
    try { run("docker", ["rm", "-f", offline[offline.indexOf("--name") + 1]], { env: dockerEnv() }); } catch { /* --rm already removed it */ }
    steps.push({ step: "offline self-test", ok: so.code === 0, code: so.code });
    if (so.code !== 0) return fail("verify", "the offline verification sandbox failed its self-test", steps);

    let redTree = null;
    if (task.type === "bugfix") {
      redTree = treeWithPaths({ repoRoot, base: meta.source_sha, tree: judged.tree, paths: [task.regression_test] });
      steps.push(verifyStep({ run, repoRoot, tree: redTree, taskFile, runRoot, step: "verify-red" }));
      if (!steps.at(-1).ok) return fail("verify", "the regression test does not fail on the unfixed code (not a reproduction)", steps);
      steps.push(verifyStep({ run, repoRoot, tree: judged.tree, taskFile, runRoot, step: "verify-green" }));
      if (!steps.at(-1).ok) return fail("verify", "the regression test does not pass on the fixed tree", steps);
    }
    steps.push(verifyStep({ run, repoRoot, tree: judged.tree, taskFile, runRoot, step: "verify" }));
    if (!steps.at(-1).ok) return fail("verify", "tests/build did not pass in the independent sandbox", steps);

    let ledger = []; try { ledger = JSON.parse(readOut(outDir, "repair-ledger.json")); } catch { /* optional */ }
    let notes = ""; try { notes = readOut(outDir, "pr-description.md").toString("utf8"); } catch { /* optional */ }
    const agent = { attempts: Number(result.attempts) || 0, cycles: Math.min(3, Number(result.repair_cycles_used) || 0), stages: (Array.isArray(ledger) ? ledger : []).slice(0, 8).map((l) => (STAGES.has(l?.stage) ? l.stage : "other")) };
    let investigation = null; try { investigation = readJson(path.join(runDir, "investigation-used.json")); } catch { /* none */ }
    const body = buildPrBody({ task, steps, files: judged.files, totals: judged.totals, agent, agentNotes: notes, sourceSha: meta.source_sha, investigation });
    fs.writeFileSync(path.join(runDir, "pr-body.md"), body);
    return { ok: true, task, meta, body, steps, title: `[agent] ${task.title}`.slice(0, 120), branch: `agent/${task.id}`, tree: judged.tree, files: judged.files, totals: judged.totals };
  } finally { judged.cleanup?.(); }
}

/** Push agent/<id> and open a DRAFT PR with the owner's own credential. Publishes the verified TREE after re-judging it from git objects. */
export function publish({ repoRoot, prepared, run }) {
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  const { tree, meta, task } = prepared;
  try { git(["cat-file", "-e", `${tree}^{tree}`], { cwd: repoRoot }); } catch { throw new Error("the verified tree no longer exists in the repository"); }
  const again = judgeChange({ cwd: repoRoot, base: meta.source_sha, head: tree, task });
  if (!again.ok || again.files.map((f) => f.filename).sort().join("\n") !== prepared.files.map((f) => f.filename).sort().join("\n")) throw new Error("the verified tree no longer passes the policy; refusing to publish");

  assertToolingMatchesMain({ repoRoot, run });
  if (text(must(run("git", ["ls-remote", "--heads", "origin", prepared.branch], { cwd: repoRoot }), "git ls-remote").stdout).trim()) throw new Error(`branch ${prepared.branch} already exists on origin; refusing to overwrite`);

  const commit = text(must(run("git", ["-c", "user.name=care-hub-agent", "-c", "user.email=agent@users.noreply.invalid", "-c", "core.hooksPath=/dev/null", "commit-tree", tree, "-p", meta.source_sha, "-m", `${prepared.title}\n\nTask: ${task.id}\nBase: ${meta.source_sha}`], { cwd: repoRoot }), "git commit-tree").stdout).trim();
  must(run("git", ["push", "origin", `${commit}:refs/heads/${prepared.branch}`], { cwd: repoRoot }), "git push");
  const bodyFile = path.join(os.tmpdir(), `care-hub-pr-${Date.now()}.md`); fs.writeFileSync(bodyFile, prepared.body, { mode: 0o600 });
  try { return text(must(run("gh", ["pr", "create", "--draft", "--base", "main", "--head", prepared.branch, "--title", prepared.title, "--body-file", bodyFile], { cwd: repoRoot }), "gh pr create").stdout).trim(); }
  finally { fs.rmSync(bodyFile, { force: true }); }
}

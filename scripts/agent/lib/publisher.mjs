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
import { makeResources } from "./resources.mjs";
import { safeEnv } from "../../../infra/agent/lib/safeEnv.mjs";
import { gitSafeEnv } from "../../../infra/agent/lib/gitEnv.mjs";
import { gitEnv } from "./trust.mjs";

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
export function judgePatch({ repoRoot, sha, patchFile, task, resources }) {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-publish-"));
  resources?.addWorktree(repoRoot, wt);
  const cleanup = () => { try { git(["worktree", "remove", "--force", wt], { cwd: repoRoot }); } catch { /* best effort */ } fs.rmSync(wt, { recursive: true, force: true }); resources?.releasePath(wt); };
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
  const env = { ...gitSafeEnv(), GIT_INDEX_FILE: idxFile };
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
  const r = spawnSync("tar", ["-t", "-f", "-"], { input: tar, maxBuffer: 256 * 1024 * 1024, env: safeEnv() });   // no token, no TAR_OPTIONS
  if (r.status !== 0) return false;
  const got = r.stdout.toString("utf8").split("\n").filter((l) => l && !l.endsWith("/")).sort();
  return got.length === want.length && got.every((x, i) => x === want[i]);
}

/** Publisher/agent code must equal origin/main. Called before verification when publishing, and again inside publish(). */
export function assertToolingMatchesMain({ repoRoot, run }) {
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  const env = gitEnv(process.env);   // hooks/fsmonitor/external diff disabled; GitHub credentials stay available to git itself only
  must(run("git", ["fetch", "origin", "main"], { cwd: repoRoot, env }), "git fetch");
  if (run("git", ["diff", "--quiet", "origin/main", "--", "scripts/agent", "infra/agent"], { cwd: repoRoot, env }).code !== 0) throw new Error("publisher/agent code in this checkout differs from origin/main; publish only with reviewed, merged tooling");
  if (text(run("git", ["status", "--porcelain", "--", "scripts/agent", "infra/agent"], { cwd: repoRoot, env }).stdout).trim()) throw new Error("uncommitted changes in publisher/agent code");
}

const VERDICT_RE = /^VERDICT:([0-9a-f]{32}):(.*)$/;
/** The verdict line is printed by the root runner only; it counts only with THIS step's nonce. Everything else in stdout is ignored. */
export function parseVerdict(stdout, nonce) {
  const line = text(stdout).split("\n").reverse().find((l) => { const m = VERDICT_RE.exec(l.trim()); return m && m[1] === nonce; });
  if (!line) return null;
  try { return JSON.parse(Buffer.from(VERDICT_RE.exec(line.trim())[2], "base64").toString("utf8")); } catch { return null; }
}

/**
 * One verification step in a fresh container. ok requires ALL of: container exit code 0, no timeout, a verdict line carrying this step's
 * nonce, verdict.ok === true and verdict.mode === the step. A hard per-step deadline kills the container by name.
 */
export async function verifyStep({ run, repoRoot, tree, taskFile, runRoot, step, resources, timeoutMs }) {
  const nonce = crypto.randomBytes(16).toString("hex");
  const name = `agentverify-${crypto.randomBytes(5).toString("hex")}`;
  const args = verifyArgs({ name, taskFile, step, nonce }); assertHardened(args, { kind: "verify", runRoot });
  const tar = git(["archive", "--format=tar", tree], { cwd: repoRoot });
  if (!archiveMatchesTree({ repoRoot, tree, tar })) return { step, ok: false, code: -1, why: "the archive does not contain exactly the tree's files" };   // export-ignore etc.
  resources?.addContainer(name);
  try {
    const r = await run("docker", args, { input: tar, env: dockerEnv(), timeout: timeoutMs });
    if (r.timedOut) { try { await run("docker", ["rm", "-f", name], { env: dockerEnv() }); } catch { /* gone */ } return { step, ok: false, code: r.code, why: "step deadline reached; container killed" }; }
    const verdict = parseVerdict(r.stdout, nonce);
    const ok = r.code === 0 && !!verdict && verdict.ok === true && verdict.mode === step;
    return { step, ok, code: r.code, verdict: ok ? verdict : null, why: ok ? undefined : (verdict?.details?.why ?? (verdict ? "verdict says the check failed" : "no verdict carrying this step's nonce")) };
  } finally {
    try { await run("docker", ["rm", "-f", name], { env: dockerEnv() }); } catch { /* --rm already removed it */ }
    resources?.releaseContainer(name);
  }
}

/** Everything up to (not including) pushing. `run` may be sync (tests) or async (real docker runs). */
export async function prepare(opts) {
  const own = opts.resources ? null : makeResources((c, a, o) => opts.run(c, a, o));   // we clean up what we created ourselves
  try { return await prepareInner({ ...opts, resources: opts.resources ?? own }); } finally { own?.cleanup(); }
}

async function prepareInner({ repoRoot, runDir, hostTaskFile, run, env = process.env, resources, stepTimeoutMs }) {
  const res = resources;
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
  fs.mkdirSync(path.join(runDir, "verify"), { recursive: true, mode: 0o700 });
  const taskFile = path.join(runDir, "verify", "task.json"); fs.writeFileSync(taskFile, rawTask, { mode: 0o644 });
  const judged = judgePatch({ repoRoot, sha: meta.source_sha, patchFile: path.join(outDir, "changes.patch"), task, resources: res });
  const perStep = stepTimeoutMs ?? Math.min(40, task.timeout_minutes + 10) * 60_000;
  try {
    if (!judged.ok) return fail(judged.stage, judged.why, judged.detail);
    const steps = [];
    const offName = `agentoffline-${crypto.randomBytes(5).toString("hex")}`;
    const offline = selftestArgs({ name: offName, taskFile, offline: true }); assertHardened(offline, { kind: "selftest-offline", runRoot });
    res.addContainer(offName);
    let so;
    try { so = await run("docker", offline, { env: dockerEnv(), timeout: 180_000 }); } finally { try { await run("docker", ["rm", "-f", offName], { env: dockerEnv() }); } catch { /* gone */ } res.releaseContainer(offName); }
    steps.push({ step: "offline self-test", ok: so.code === 0 && !so.timedOut, code: so.code });
    if (!steps.at(-1).ok) return fail("verify", "the verification sandbox failed its self-test (runner/test-user separation not proven)", steps);

    const stepArgs = { run, repoRoot, taskFile, runRoot, resources: res, timeoutMs: perStep };
    const stop = (why) => fail("verify", why, steps.map((s) => ({ step: s.step, ok: s.ok, code: s.code, why: s.why })));
    if (task.type === "bugfix") {
      const redTree = treeWithPaths({ repoRoot, base: meta.source_sha, tree: judged.tree, paths: [task.regression_test] });
      steps.push(await verifyStep({ ...stepArgs, tree: redTree, step: "verify-red" }));
      if (!steps.at(-1).ok) return stop("the regression test did not fail on the original code for the expected defect");
      steps.push(await verifyStep({ ...stepArgs, tree: judged.tree, step: "verify-green" }));
      if (!steps.at(-1).ok) return stop("the regression test did not run and pass on the fixed tree");
      // the cases that failed on the original code must be exactly the ones that now pass
      const redNames = steps.at(-2).verdict.details.files.flatMap((f) => f.names), greenNames = new Set(steps.at(-1).verdict.details.files.flatMap((f) => f.names));
      if (!redNames.length || !redNames.every((n) => greenNames.has(n))) { steps.at(-1).ok = false; return stop("cases that failed on the original code do not pass on the fix"); }
    }
    steps.push(await verifyStep({ ...stepArgs, tree: judged.tree, step: "verify-required" }));
    if (!steps.at(-1).ok) return stop("a required new test did not run and pass");
    steps.push(await verifyStep({ ...stepArgs, tree: judged.tree, step: "verify" }));
    if (!steps.at(-1).ok) return stop("tests/build did not pass in the independent sandbox");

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
export function publish({ repoRoot, prepared, run, bin = null }) {   // bin: absolute, trust-checked paths (hosted); null in tests/local use
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  const { tree, meta, task } = prepared;
  try { git(["cat-file", "-e", `${tree}^{tree}`], { cwd: repoRoot }); } catch { throw new Error("the verified tree no longer exists in the repository"); }
  const again = judgeChange({ cwd: repoRoot, base: meta.source_sha, head: tree, task });
  if (!again.ok || again.files.map((f) => f.filename).sort().join("\n") !== prepared.files.map((f) => f.filename).sort().join("\n")) throw new Error("the verified tree no longer passes the policy; refusing to publish");

  assertToolingMatchesMain({ repoRoot, run });
  const genv = gitEnv(process.env);
  if (text(must(run("git", ["ls-remote", "--heads", "origin", prepared.branch], { cwd: repoRoot, env: genv }), "git ls-remote").stdout).trim()) throw new Error(`branch ${prepared.branch} already exists on origin; refusing to overwrite`);

  const commit = text(must(run("git", ["-c", "user.name=care-hub-agent", "-c", "user.email=agent@users.noreply.invalid", "-c", "core.hooksPath=/dev/null", "commit-tree", tree, "-p", meta.source_sha, "-m", `${prepared.title}\n\nTask: ${task.id}\nBase: ${meta.source_sha}`], { cwd: repoRoot, env: genv }), "git commit-tree").stdout).trim();
  // Hooks must never run here: this is the one call that carries the GitHub credential. core.hooksPath=/dev/null comes from the environment
  // (beats .git/config and global config) and --no-verify skips pre-push even if a hook were found.
  must(run("git", ["push", "origin", `${commit}:refs/heads/${prepared.branch}`, "--no-verify"], { cwd: repoRoot, env: genv }), "git push");
  const bodyFile = path.join(os.tmpdir(), `care-hub-pr-${Date.now()}.md`); fs.writeFileSync(bodyFile, prepared.body, { mode: 0o600 });
  const ghConfig = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-ghcfg-"));   // empty: no hosts.yml/config.yml can redirect gh (http_unix_socket, hosts, aliases)
  if (bin && !bin.gh) throw new Error("gh is not installed in a root-owned system directory, so the pull request was not opened");
  try { return text(must(run(bin?.gh ?? "gh", ["pr", "create", "--repo", "acts2man/facility-flow-desk", "--draft", "--base", "main", "--head", prepared.branch, "--title", prepared.title, "--body-file", bodyFile], { cwd: repoRoot, env: { ...genv, GH_CONFIG_DIR: ghConfig, GH_PROMPT_DISABLED: "1" } }), "gh pr create").stdout).trim(); }
  finally { fs.rmSync(bodyFile, { force: true }); fs.rmSync(ghConfig, { recursive: true, force: true }); }
}

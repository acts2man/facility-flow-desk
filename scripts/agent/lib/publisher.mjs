// Trusted publisher core. Runs on the host with the OWNER's credentials; the agent never sees them. Everything the agent
// produced is treated as hostile input: only changes.patch is applied, and only after it is judged against the host's own
// copy of the task. Verification re-runs in a fresh no-network container. Any failure stops with a reason; nothing is skipped.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { evaluatePatch } from "../../../infra/agent/lib/policy.mjs";
import { changedFiles, addedLinesByFile, git } from "../../../infra/agent/lib/changeSet.mjs";
import { validateTask } from "../../../infra/agent/lib/task.mjs";
import { checkOutDir } from "./outputCheck.mjs";
import { buildPrBody } from "./prBody.mjs";
import { verifyArgs, assertHardened } from "./dockerArgs.mjs";
import { IMAGE } from "./launcher.mjs";
import { text } from "./exec.mjs";
import crypto from "node:crypto";

const fail = (stage, why, detail) => ({ ok: false, stage, why, detail });
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

/** Judge a patch against a task in a throw-away worktree. Returns { ok, stage, ...} and, on success, the verified tree. */
export function judgePatch({ repoRoot, sha, patchFile, task }) {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-publish-"));
  const cleanup = () => { try { git(["worktree", "remove", "--force", wt], { cwd: repoRoot }); } catch { /* best effort */ } fs.rmSync(wt, { recursive: true, force: true }); };
  try {
    git(["worktree", "add", "--detach", wt, sha], { cwd: repoRoot });
    try { git(["apply", "--check", "--index", "--whitespace=nowarn", patchFile], { cwd: wt }); git(["apply", "--index", "--whitespace=nowarn", patchFile], { cwd: wt }); }
    catch (e) { return { ...fail("apply", "the patch does not apply cleanly to the snapshot commit", String(e.stderr ?? e.message).slice(0, 300)), cleanup }; }
    const files = changedFiles({ cwd: wt, base: sha, head: "INDEX" });
    const added = addedLinesByFile({ cwd: wt, base: sha, head: "INDEX", files });
    if (added === null) return { ...fail("policy", "a diff could not be read"), cleanup };
    const verdict = evaluatePatch({ files, task, added });
    if (!verdict.ok) return { ...fail("policy", "patch violates the policy", verdict.violations), cleanup };
    const tree = git(["write-tree"], { cwd: wt }).toString().trim();
    return { ok: true, wt, tree, files, totals: verdict.totals, cleanup };
  } catch (e) { return { ...fail("worktree", "could not prepare the worktree", String(e.message).slice(0, 300)), cleanup }; }
}

export function verifyInContainer({ run, repoRoot, tree, taskFile, runDir }) {
  const vout = path.join(runDir, "verify-out"); fs.mkdirSync(vout, { recursive: true, mode: 0o777 }); fs.chmodSync(vout, 0o777);
  const args = verifyArgs({ name: `agentverify-${crypto.randomBytes(4).toString("hex")}`, image: IMAGE, outDir: vout, taskFile });
  assertHardened(args, { kind: "verify" });
  const tar = git(["archive", "--format=tar", tree], { cwd: repoRoot });
  const r = run("docker", args, { input: tar, env: { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST }, timeout: 45 * 60_000 });
  let verify = null; try { verify = readJson(path.join(vout, "verify.json")); } catch { /* handled below */ }
  if (r.code !== 0 || !verify?.ok) return fail("verify", "independent verification did not pass", verify?.results?.filter((x) => x.code !== 0).map((x) => `${x.command} -> exit ${x.code}`) ?? text(r.stderr).slice(0, 300));
  return { ok: true, verify };
}

/** Everything up to (not including) pushing. */
export function prepare({ repoRoot, runDir, hostTaskFile, run }) {
  const meta = readJson(path.join(runDir, "meta.json"));
  const rawTask = fs.readFileSync(hostTaskFile);
  if (crypto.createHash("sha256").update(rawTask).digest("hex") !== meta.task_sha256) return fail("task", "the task file changed since the run started");
  const v = validateTask(JSON.parse(rawTask.toString("utf8")));
  if (!v.ok) return fail("task", "task invalid", v.errors);
  const task = v.task;
  const outDir = path.join(runDir, "out");
  const oc = checkOutDir(outDir);
  if (!oc.ok) return fail("output", "agent output rejected", oc.problems);
  let result; try { result = readJson(path.join(outDir, "result.json")); } catch { return fail("output", "result.json unreadable"); }
  if (result.status !== "passed" || result.task_id !== task.id) return fail("output", `agent did not pass (status ${result.status}: ${result.reason || "no reason"})`);
  const judged = judgePatch({ repoRoot, sha: meta.source_sha, patchFile: path.join(outDir, "changes.patch"), task });
  try {
    if (!judged.ok) return fail(judged.stage, judged.why, judged.detail);
    const ver = verifyInContainer({ run, repoRoot, tree: judged.tree, taskFile: hostTaskFile, runDir });
    if (!ver.ok) return ver;
    let ledger = []; try { ledger = readJson(path.join(outDir, "repair-ledger.json")); } catch { /* optional */ }
    let notes = ""; try { notes = fs.readFileSync(path.join(outDir, "pr-description.md"), "utf8"); } catch { /* optional */ }
    const body = buildPrBody({ task, result, verify: ver.verify, files: judged.files, totals: judged.totals, ledger, agentNotes: notes, sourceSha: meta.source_sha });
    fs.writeFileSync(path.join(runDir, "verify.json"), JSON.stringify(ver.verify, null, 2));
    fs.writeFileSync(path.join(runDir, "pr-body.md"), body);
    return { ok: true, task, meta, body, title: `[agent] ${task.title}`.slice(0, 120), branch: `agent/${task.id}`, tree: judged.tree, patchFile: path.join(outDir, "changes.patch"), files: judged.files, totals: judged.totals };
  } finally { judged.cleanup?.(); }
}

/** Push agent/<id> and open a DRAFT PR with the owner's own credential. Refuses unless every precondition holds. */
export function publish({ repoRoot, prepared, run }) {
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  must(run("git", ["fetch", "origin", "main"], { cwd: repoRoot }), "git fetch");
  const diff = run("git", ["diff", "--quiet", "origin/main", "--", "scripts/agent", "infra/agent"], { cwd: repoRoot });
  if (diff.code !== 0) throw new Error("publisher/agent code in this checkout differs from origin/main; publish only with reviewed, merged tooling");
  if (text(run("git", ["status", "--porcelain", "--", "scripts/agent", "infra/agent"], { cwd: repoRoot }).stdout).trim()) throw new Error("uncommitted changes in publisher/agent code");
  const remote = text(must(run("git", ["ls-remote", "--heads", "origin", prepared.branch], { cwd: repoRoot }), "git ls-remote").stdout).trim();
  if (remote) throw new Error(`branch ${prepared.branch} already exists on origin; refusing to overwrite`);
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-push-"));
  try {
    git(["worktree", "add", "--detach", wt, prepared.meta.source_sha], { cwd: repoRoot });
    git(["apply", "--index", "--whitespace=nowarn", prepared.patchFile], { cwd: wt });
    git(["-c", "user.name=care-hub-agent", "-c", "user.email=agent@users.noreply.invalid", "commit", "-q", "-m", `${prepared.title}\n\nTask: ${prepared.task.id}\nBase: ${prepared.meta.source_sha}`], { cwd: wt });
    must(run("git", ["push", "origin", "HEAD:refs/heads/" + prepared.branch], { cwd: wt }), "git push");
  } finally { try { git(["worktree", "remove", "--force", wt], { cwd: repoRoot }); } catch { /* best effort */ } fs.rmSync(wt, { recursive: true, force: true }); }
  const bodyFile = path.join(os.tmpdir(), `care-hub-pr-${Date.now()}.md`); fs.writeFileSync(bodyFile, prepared.body);
  try { return text(must(run("gh", ["pr", "create", "--draft", "--base", "main", "--head", prepared.branch, "--title", prepared.title, "--body-file", bodyFile], { cwd: repoRoot }), "gh pr create").stdout).trim(); }
  finally { fs.rmSync(bodyFile, { force: true }); }
}

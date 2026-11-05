// Clean source snapshot: the tracked tree of one commit, as a tar stream. No .git, no remotes, no history, no untracked or
// ignored files (so no local .env files). The tree is scanned for secrets first; any finding stops the run.
import { execFileSync } from "node:child_process";
import { scanText, isEnvFile } from "../../../infra/agent/lib/secretScan.mjs";
import { unusualPathReason } from "../../../infra/agent/lib/policy.mjs";
import { safeEnv } from "../../../infra/agent/lib/safeEnv.mjs";

const G = (args, cwd, opts = {}) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, maxBuffer: 1024 * 1024 * 1024, env: safeEnv(), ...opts });

export function resolveCommit(repoRoot, ref) {
  return G(["rev-parse", "--verify", `${ref}^{commit}`], repoRoot).toString().trim();
}

/** [{ mode, type, sha, path }] for every entry of the commit's tree (NUL-safe). */
export function listTree(repoRoot, sha) {
  const out = G(["ls-tree", "-r", "-z", "--full-tree", sha], repoRoot).toString("utf8");
  return out.split("\0").filter(Boolean).map((rec) => {
    const m = /^(\d{6}) (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(rec);
    if (!m) throw new Error("malformed ls-tree record");
    return { mode: m[1], type: m[2], sha: m[3], path: m[4] };
  });
}

/** Blob contents via one `git cat-file --batch` call. Returns Map sha -> Buffer. */
export function readBlobs(repoRoot, shas) {
  const uniq = [...new Set(shas)];
  const out = G(["cat-file", "--batch"], repoRoot, { input: uniq.join("\n") + "\n" });
  const map = new Map();
  let pos = 0;
  for (const sha of uniq) {
    const nl = out.indexOf(0x0a, pos);
    const header = out.subarray(pos, nl).toString("utf8").split(" ");
    if (header[1] !== "blob") throw new Error("unexpected object in snapshot scan");
    const size = Number(header[2]);
    map.set(sha, out.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return map;
}

/** Known fake fixtures (all-zero / all-one placeholder tokens). Path AND label scoped; extend only after looking at the file. */
export const SNAPSHOT_EXEMPT = [
  { prefix: "supabase/tests/cron_token_from_vault/", labels: ["legacy-scheduler-token", "token-literal-beside-name"] },
];
const exempt = (path, label) => SNAPSHOT_EXEMPT.some((x) => path.startsWith(x.prefix) && x.labels.includes(label));

const SKIP_CONTENT = /\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|eot|zip|gz|mp[34]|mov)$/i;

/** Findings are { path, label } only; matched text is never returned. */
export function scanSnapshot(repoRoot, sha) {
  const entries = listTree(repoRoot, sha);
  const findings = [];
  const blobs = entries.filter((e) => e.type === "blob" && e.mode !== "120000" && !SKIP_CONTENT.test(e.path));
  for (const e of entries) {
    if (e.mode === "160000") findings.push({ path: e.path, label: "submodule" });
    if (e.mode === "120000") findings.push({ path: e.path, label: "symlink" });
    if (isEnvFile(e.path) && !/\.(example|sample|template)$/.test(e.path)) findings.push({ path: e.path, label: "environment-file" });
    const odd = unusualPathReason(e.path);
    if (odd) findings.push({ path: JSON.stringify(e.path), label: odd });
  }
  const contents = readBlobs(repoRoot, blobs.map((b) => b.sha));
  for (const b of blobs) {
    const buf = contents.get(b.sha);
    if (buf.length > 5 * 1024 * 1024) continue;
    for (const label of scanText(buf.toString("utf8"), { strict: false })) if (!exempt(b.path, label)) findings.push({ path: b.path, label });
  }
  return findings;
}

/** Tar of the commit's tree, suitable for streaming to the container's stdin. */
export function archiveTar(repoRoot, sha) {
  return G(["archive", "--format=tar", sha], repoRoot);
}

/** Build the architecture index for a commit in a throw-away worktree (used by the host to re-validate investigation reports). */
export async function indexForCommit(repoRoot, sha) {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const { buildIndex } = await import("../../../infra/agent/lib/archIndex.mjs");
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-index-"));
  try { G(["worktree", "add", "--detach", wt, sha], repoRoot); return { index: buildIndex({ root: wt }), root: wt, cleanup: () => { try { G(["worktree", "remove", "--force", wt], repoRoot); } catch { /* best effort */ } fs.rmSync(wt, { recursive: true, force: true }); } }; }
  catch (e) { fs.rmSync(wt, { recursive: true, force: true }); throw e; }
}

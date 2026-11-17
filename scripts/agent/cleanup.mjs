#!/usr/bin/env node
// Recovery after a host crash, power loss or `kill -9` of a launcher/publisher (the only events that code cannot clean up after).
//   node scripts/agent/cleanup.mjs --yes [--older-than <minutes>]
// Removes every container labelled care-hub-agent=1, every agentnet-* network, and leftover temp directories and git worktrees created by
// the launcher/publisher. Without --older-than it removes ALL of them, including a run in progress in another terminal: it asks for --yes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, text, dockerEnv } from "./lib/exec.mjs";
import { gitSafeEnv } from "../../infra/agent/lib/gitEnv.mjs";

// A second Ctrl-C / closed terminal must not abort the removal of a container that holds the model key: finish, then report.
for (const sig of ["SIGINT", "SIGHUP", "SIGTERM"]) process.on(sig, () => {});
const args = process.argv.slice(2);
if (!args.includes("--yes")) { console.error("usage: cleanup.mjs --yes [--older-than <minutes>]  (removes agent containers, networks and temp dirs)"); process.exit(64); }
const olderIdx = args.indexOf("--older-than"); const olderMs = olderIdx === -1 ? 0 : Math.max(0, Number(args[olderIdx + 1]) || 0) * 60_000;
const denv = dockerEnv(); const now = Date.now(); const removed = { containers: [], networks: [], dirs: [] };
const age = (iso) => now - Date.parse(iso);

const ids = text(run("docker", ["ps", "-aq", "--filter", "label=care-hub-agent=1"], { env: denv }).stdout).split("\n").filter(Boolean);
for (const id of ids) {
  const created = text(run("docker", ["inspect", "-f", "{{.Created}}", id], { env: denv }).stdout).trim();
  if (olderMs && !(age(created) > olderMs)) continue;
  if (run("docker", ["rm", "-f", id], { env: denv }).code === 0) removed.containers.push(id.slice(0, 12));
}
for (const n of text(run("docker", ["network", "ls", "--format", "{{.Name}}", "--filter", "name=agentnet-"], { env: denv }).stdout).split("\n").filter((x) => /^agentnet-[a-z0-9-]+$/.test(x))) {
  if (run("docker", ["network", "rm", n], { env: denv }).code === 0) removed.networks.push(n);
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
for (const d of fs.readdirSync(os.tmpdir())) {
  if (!/^care-hub-(publish|idx|index|push|image|pr|dockercfg|ghcfg)-/.test(d)) continue;
  const p = path.join(os.tmpdir(), d); let st; try { st = fs.lstatSync(p); } catch { continue; }
  if (olderMs && !(now - st.mtimeMs > olderMs)) continue;
  fs.rmSync(p, { recursive: true, force: true }); removed.dirs.push(d);
}
run("git", ["worktree", "prune"], { cwd: repoRoot, env: gitSafeEnv() });
// verify: report failures instead of ignoring them
const q1 = run("docker", ["ps", "-aq", "--filter", "label=care-hub-agent=1"], { env: denv }), q2 = run("docker", ["network", "ls", "--format", "{{.Name}}", "--filter", "name=agentnet-"], { env: denv });
const still = { containers: text(q1.stdout).split("\n").filter(Boolean), networks: text(q2.stdout).split("\n").filter((x) => /^agentnet-[a-z0-9-]+$/.test(x)) };
if (q1.code !== 0 || q2.code !== 0) { console.error("CLEANUP FAILED: docker could not be queried, so nothing was verified"); process.exit(5); }   // a killed/failed check is never "nothing remains"
const youngLeft = olderMs > 0;   // with --older-than, young runs are deliberately kept
console.log(JSON.stringify({ ...removed, remaining: still }, null, 1));
if (!youngLeft && (still.containers.length || still.networks.length)) { console.error("CLEANUP FAILED: containers or networks remain (see above)"); process.exit(5); }

// Verified cleanup shared by the hosted wrappers. Every command runs in its own session (a second Ctrl-C cannot kill a `docker rm`), the
// check is repeated once after a short delay (a docker client killed mid-create can still be completed by the daemon), and "docker could
// not be asked" counts as FAILED, never as "nothing remains".
import { spawnSync } from "node:child_process";
import { detached } from "./trust.mjs";

export function verifiedCleanup({ node, docker, repoRoot, env, delayMs = 2500 }) {
  const sh = (bin, args, o = {}) => { const d = detached(bin, args); return spawnSync(d.cmd, d.args, { cwd: repoRoot, env, encoding: "utf8", timeout: 120_000, ...o }); };
  const ps = () => sh(docker, ["ps", "-aq", "--filter", "label=care-hub-agent=1"], { timeout: 30_000 });
  const net = () => sh(docker, ["network", "ls", "--format", "{{.Name}}", "--filter", "name=agentnet-"], { timeout: 30_000 });
  const clean = () => sh(node, ["scripts/agent/cleanup.mjs", "--yes"]);
  let r = clean();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
  let left = ps();
  if ((left.stdout ?? "").trim()) { r = clean(); left = ps(); }
  const nets = net();
  const remaining = `${left.stdout ?? ""}${nets.stdout ?? ""}`.trim();
  return { ok: r.status === 0 && left.status === 0 && nets.status === 0 && !remaining, remaining: remaining.replace(/\s+/g, " ").slice(0, 200) || (left.status !== 0 || nets.status !== 0 ? "docker unreachable" : "") };
}

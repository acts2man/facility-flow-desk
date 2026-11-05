#!/usr/bin/env node
// Hosted PUBLICATION, a separate step from implementation:
//   node scripts/agent/hosted-publish.mjs <run-dir> <docs/agent/tasks/x.task.json>
// Runs with NO model key. Re-verifies the patch independently (policy + no-network containers), shows what would be published, and only
// after YOU type the confirmation token does it push agent/<task-id> (one commit, the verified tree) and open a DRAFT PR using this
// Codespace's GitHub login. Nothing is merged or deployed. Needs an interactive terminal.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { run, runAsync } from "./lib/exec.mjs";
import { makeResources, installGuards } from "./lib/resources.mjs";
import { prepare, publish, assertToolingMatchesMain } from "./lib/publisher.mjs";
import { checkPublishPreconditions, confirmationToken, renderPublishSummary } from "./lib/publishGuards.mjs";
import { preflightTrust, gitEnv, trustedPath } from "./lib/trust.mjs";
import { runDirAllowed, stripTerminal } from "./lib/hostedGuards.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
delete process.env.ANTHROPIC_API_KEY;   // this step never has the model key
const [runDirArg, taskArg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const die = (m, code = 2) => { console.error(`[hosted-publish] REFUSED: ${stripTerminal(m)}`); process.exit(code); };
if (!runDirArg || !taskArg) die("usage: hosted-publish.mjs <run-dir> <docs/agent/tasks/x.task.json>", 64);
if (!/^docs\/agent\/tasks\/[a-z0-9-]+\.task\.json$/.test(taskArg)) die("the task must be a file under docs/agent/tasks/ (committed on main)");
const runDir = path.resolve(runDirArg);
if (!runDirAllowed(runDir)) die("the run directory must be inside /tmp/care-hub-agent/");
const trust = preflightTrust({ env: process.env, repoRoot, needs: ["docker", "git"], optional: ["gh"] });   // without gh the branch is still pushed and a compare URL is printed
if (!trust.ok) die(`this Codespace is not in a trusted state:\n - ${trust.problems.join("\n - ")}\n\nSee "When an existing Codespace may be reused" in docs/agent/HOSTED_PILOT.md. If in doubt, delete it and create a new one on main.`);
process.env.PATH = trustedPath();   // git, gh and docker are looked up in root-owned system directories only
const g = (a) => spawnSync(trust.bin.git, a, { cwd: repoRoot, encoding: "utf8", env: gitEnv(process.env) });   // hooks/fsmonitor disabled
const fetched = g(["fetch", "origin", "main"]);
let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(runDir, "meta.json"), "utf8")); } catch { /* checked below */ }
const pre = checkPublishPreconditions({ env: process.env, meta, isTTY: !!(process.stdin.isTTY && process.stdout.isTTY),
  git: { branch: g(["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim(), head: g(["rev-parse", "HEAD"]).stdout.trim(), originMain: g(["rev-parse", "origin/main"]).stdout.trim(), porcelain: (() => { const st = g(["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"]); return st.status === 0 ? st.stdout : "?? git status FAILED\n"; })() } });
if (!pre.ok) die(`\n - ${pre.problems.join("\n - ")}`);
if (fetched.status !== 0) die(`could not fetch origin/main (${String(fetched.stderr).trim().slice(0, 200)}); the HEAD == origin/main check would run on a stale value`);

const resources = makeResources(run);
const uninstall = installGuards(resources, { deadlineMs: 3 * 60 * 60_000, log: (m) => console.error(`publisher: ${m}; cleaning up`) });
const mixed = (cmd, a, o) => (cmd === "docker" ? runAsync(cmd, a, o) : run(cmd, a, o));
let code = 1;
try {
  assertToolingMatchesMain({ repoRoot, run });
  const p = await prepare({ repoRoot, runDir, hostTaskFile: path.join(repoRoot, taskArg), run: mixed, resources });
  if (!p.ok) { console.error(`REFUSED at ${p.stage}: ${stripTerminal(p.why)}`); if (p.detail) console.error(stripTerminal(JSON.stringify(p.detail, null, 2)).slice(0, 3000)); code = 1; }
  else {
    const ns = new Map(); const nr = g(["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", meta.source_sha, p.tree]);
    for (const line of (nr.stdout ?? "").split("\n")) { const [a, d, ...f] = line.split("\t"); if (f.length) ns.set(f.join("\t"), { added: a, deleted: d }); }
    const token = confirmationToken(p.tree);
    console.log("\n" + renderPublishSummary({ prepared: p, runDir, numstat: ns, token }));
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`\nTo publish this exact change as a draft PR, type exactly: ${token}\n(anything else cancels; nothing has been pushed yet)\n> `)).trim(); rl.close();
    if (answer !== token) { console.log("Not confirmed. Nothing was pushed."); code = 3; }
    else {
      try { console.log(stripTerminal(publish({ repoRoot, prepared: p, run, bin: trust.bin }))); code = 0; }
      catch (e) {
        console.error(`[hosted-publish] ${stripTerminal(e.message)}`);
        console.error(`If the branch ${p.branch} was pushed but the PR step failed (Codespaces tokens may not be allowed to open PRs), open it at https://github.com/acts2man/facility-flow-desk/compare/main...${p.branch}?expand=1 (use ${path.join(runDir, "pr-body.md")} as the body) and mark it a draft.`);
        code = 4;
      }
    }
  }
} catch (e) { console.error(`REFUSED: ${stripTerminal(e.message)}`); code = 2; }
finally { uninstall(); resources.cleanup(); }
process.exit(code);

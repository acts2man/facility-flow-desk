#!/usr/bin/env node
// Credential-free runtime validation of the sandbox, meant for a disposable Docker host (a GitHub-hosted runner). It builds the image from
// the checked-out commit, then runs the REAL containers with the REAL argv builders and reports PASS/FAIL per security boundary.
// It uses a dummy gateway key that matches no account, makes no model request, never mounts the Docker socket into any container, and
// passes the docker CLI only PATH/HOME/DOCKER_* variables. Exit code 1 if any boundary FAILs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gitSafeEnv } from "../../infra/agent/lib/gitEnv.mjs";
import { IMAGE, selftestArgs, gatewayArgs, agentArgs, verifyArgs, internalNetworkArgs, assertHardened } from "./lib/dockerArgs.mjs";
import { makeCleanup } from "./lib/launcher.mjs";
import { text, dockerEnv } from "./lib/exec.mjs";
import { validateTask } from "../../infra/agent/lib/task.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const results = []; const denv = dockerEnv();
// built at run time so the source never contains a key-shaped literal (the snapshot secret scan would, rightly, refuse it)
const DUMMY_KEY = ["sk", "ant", "runtime", "test", "NOT", "A", "REAL", "KEY", "0000000000"].join("-");
const rec = (boundary, name, ok, detail = "") => { results.push({ boundary, name, status: ok ? "PASS" : "FAIL", detail: String(detail).slice(0, 300) }); console.log(`${ok ? "PASS" : "FAIL"}  [${boundary}] ${name}${detail && !ok ? ` -- ${String(detail).slice(0, 200)}` : ""}`); };
const sh = (cmd, args, o = {}) => { const r = spawnSync(cmd, args, { env: o.env ?? (cmd === "git" ? gitSafeEnv() : denv), input: o.input, encoding: "utf8", timeout: o.timeout ?? 180_000, maxBuffer: 64 * 1024 * 1024, cwd: o.cwd }); return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" }; };
const docker = (args, o) => sh("docker", args, o);

const boundaryOf = (n) => {
  if (/dns/i.test(n)) return "DNS blocking";
  if (/gateway (name|health|refuses|address)|gateway configured|network gateway/i.test(n)) return /address|network gateway/i.test(n) ? "Network restrictions" : "Gateway restrictions";
  if (/direct internet|github\.com|cannot connect|metadata/i.test(n)) return "Network restrictions";
  if (/isolation|runner|test user|separation|SETUID/i.test(n)) return "Verification isolation (runner vs tests)";
  if (/pid limit|memory|cpu|ulimit|limit/i.test(n)) return "Resource limits";
  if (/uid|capabilit|privileges|seccomp|no-new-privileges/i.test(n)) return "Process privileges";
  if (/credential|environment|model key|token|GitHub|runner \/ GitHub/i.test(n)) return "Secrets / environment";
  return "Filesystem isolation";
};

function fromChecks(label, out, code) {
  let doc; try { doc = JSON.parse(out); } catch { rec("Harness", `${label}: container produced a result`, false, `exit ${code}: ${out.slice(0, 200)}`); return; }
  for (const c of doc.checks ?? []) rec(boundaryOf(c.name), `${label}: ${c.name}`, c.ok, c.detail);
  rec("Harness", `${label}: container exit code matches its result`, (code === 0) === !!(doc.checks ?? []).every((c) => c.ok), `exit ${code}`);
}

async function main() {
  // 0. facts + credential-free proof
  const head = sh("git", ["rev-parse", "HEAD"], { cwd: repoRoot }).out.trim();
  console.log(`commit ${head}\n${docker(["version", "--format", "client {{.Client.Version}} / server {{.Server.Version}}"]).out}`);
  const leaked = Object.keys(process.env).filter((k) => /^(ANTHROPIC|GITHUB_TOKEN|GH_TOKEN|SUPABASE|NETLIFY|AWS_)/i.test(k));
  rec("Secrets / environment", "the test harness itself holds no model, GitHub, Supabase, Netlify or AWS credential", leaked.length === 0, leaked.join(","));
  rec("Harness", "Docker daemon available on this runner", docker(["info", "--format", "{{.ServerVersion}}"]).code === 0);

  // 1. build from the exact commit
  const b = sh("node", ["scripts/agent/build-image.mjs", "--ref", "HEAD"], { cwd: repoRoot, timeout: 25 * 60_000 });
  rec("Image build", `image ${IMAGE} builds from the checked-out commit`, b.code === 0, (b.err + b.out).slice(-300));
  if (b.code !== 0) return;
  const insp = docker(["image", "inspect", IMAGE, "--format", "{{.Config.User}}|{{json .Config.Entrypoint}}|{{index .Config.Labels \"care-hub.lockfile-sha\"}}"]);
  rec("Image build", "image runs as the non-root user by default and has the fixed entrypoint", /^10001:10001\|\["node","\/opt\/agent\/main\.mjs"\]\|/.test(insp.out), insp.out);

  // 2. run shapes
  const id = crypto.randomBytes(3).toString("hex");
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-agent-rt-")); const runDir = path.join(runRoot, "run"); fs.mkdirSync(runDir, { recursive: true });
  const taskFile = path.join(runDir, "task.json"); fs.copyFileSync(path.join(repoRoot, "docs/agent/tasks/transportation-rides-csv-export.task.json"), taskFile); fs.chmodSync(taskFile, 0o644);
  const net = `agentnet-rt-${id}`, gw = `agentgw-rt-${id}`; const ra = { runRoot };
  const cleanup = makeCleanup((c, a, o) => { const r = docker(a, { timeout: 60_000 }); return { code: r.code, stdout: Buffer.from(r.out), stderr: Buffer.from(r.err) }; });
  try {
    cleanup.register("network", net);
    rec("Harness", "per-run --internal network created", docker(internalNetworkArgs(net)).code === 0);
    const net_inspect = JSON.parse(docker(["network", "inspect", net]).out || "[{}]")[0];
    rec("Network restrictions", "the per-run network is internal (no route to the internet)", net_inspect.Internal === true);

    // gateway (dummy key; no model request is ever made)
    const ga = gatewayArgs({ name: gw, network: net }); assertHardened(ga, { kind: "gateway", ...ra });
    cleanup.register("container", gw);
    const gr = docker(ga, { env: { ...denv, ANTHROPIC_API_KEY: DUMMY_KEY } });
    rec("Gateway restrictions", "gateway container starts hardened", gr.code === 0, gr.err);
    docker(["network", "connect", "bridge", gw]);
    let ready = false; for (let i = 0; i < 40 && !ready; i++) { ready = /"event":"listening"/.test(docker(["logs", gw]).out); if (!ready) spawnSync("sleep", ["0.5"]); }
    rec("Gateway restrictions", "gateway listens", ready);
    const gi = JSON.parse(docker(["inspect", gw]).out)[0];
    const hc = gi.HostConfig;
    rec("Process privileges", "gateway: non-root, read-only root, all capabilities dropped, no-new-privileges, not privileged", gi.Config.User === "10001:10001" && hc.ReadonlyRootfs === true && (hc.CapDrop ?? []).includes("ALL") && !(hc.CapAdd ?? []).length && (hc.SecurityOpt ?? []).includes("no-new-privileges:true") && hc.Privileged === false, JSON.stringify({ u: gi.Config.User, ro: hc.ReadonlyRootfs, cd: hc.CapDrop, ca: hc.CapAdd, so: hc.SecurityOpt }));
    rec("Gateway restrictions", "gateway holds only the dummy key and no GitHub/runner variables", gi.Config.Env.some((e) => e === `ANTHROPIC_API_KEY=${DUMMY_KEY}`) && !gi.Config.Env.some((e) => /^(GITHUB|GH_|ACTIONS|RUNNER)|(^|_)TOKEN=/.test(e))); // (GATEWAY_MAX_OUTPUT_TOKENS is a limit, not a credential)
    rec("Gateway restrictions", "gateway mounts nothing from the host", (gi.Mounts ?? []).length === 0, JSON.stringify(gi.Mounts));
    rec("Gateway restrictions", "gateway log never contains the key", !docker(["logs", gw]).out.includes(DUMMY_KEY) && !docker(["logs", gw]).err.includes(DUMMY_KEY));

    // 3. configuration as Docker actually applied it (create + inspect the exact shapes, never started)
    const shapes = { "agent sandbox": { kind: "agent", args: agentArgs({ name: `agent-rt-${id}`, network: net, gateway: gw, taskFile }) }, "verification runner": { kind: "verify", args: verifyArgs({ name: `agentverify-rt-${id}`, taskFile, nonce: crypto.randomBytes(16).toString("hex") }) } };
    for (const [label, { kind, args }] of Object.entries(shapes)) {
      assertHardened(args, { kind, ...ra });
      const createArgs = ["create", ...args.slice(1)]; const nm = args[args.indexOf("--name") + 1]; cleanup.register("container", nm);
      const cr = docker(createArgs); if (cr.code !== 0) { rec("Harness", `${label}: docker create`, false, cr.err); continue; }
      const i = JSON.parse(docker(["inspect", nm]).out)[0]; const h = i.HostConfig; const verify = kind === "verify";
      const mem = 6 * 1024 ** 3;
      rec("Process privileges", `${label}: not privileged, no host pid/ipc/uts/userns, no devices`, h.Privileged === false && !h.PidMode && (h.IpcMode === "private" || h.IpcMode === "") && !h.UTSMode && !h.UsernsMode && !(h.Devices ?? []).length, JSON.stringify({ p: h.Privileged, pid: h.PidMode, ipc: h.IpcMode, uts: h.UTSMode, dev: h.Devices }));
      rec("Process privileges", `${label}: user ${verify ? "root runner (0:0)" : "10001:10001"}, capabilities ${verify ? "exactly SETUID/SETGID/KILL" : "none"}`, i.Config.User === (verify ? "0:0" : "10001:10001") && (h.CapDrop ?? []).includes("ALL") && (verify ? [...(h.CapAdd ?? [])].map((c) => c.replace(/^CAP_/, "")).sort().join() === "KILL,SETGID,SETUID" : !(h.CapAdd ?? []).length), JSON.stringify({ u: i.Config.User, ca: h.CapAdd }));
      rec("Process privileges", `${label}: no-new-privileges and the default seccomp profile (not unconfined)`, (h.SecurityOpt ?? []).includes("no-new-privileges:true") && !(h.SecurityOpt ?? []).some((s) => /unconfined|seccomp=/.test(s)), JSON.stringify(h.SecurityOpt));
      rec("Filesystem isolation", `${label}: read-only root filesystem`, h.ReadonlyRootfs === true);
      rec("Filesystem isolation", `${label}: the ONLY host mount is the task file, read-only; no Docker socket`, (i.Mounts ?? []).length === 1 && i.Mounts[0].Destination === "/task/task.json" && i.Mounts[0].RW === false && !JSON.stringify(i.Mounts).includes("docker.sock"), JSON.stringify(i.Mounts));
      rec("Resource limits", `${label}: memory 6g, no swap, 512 pids, 2 cpus, nofile 4096`, h.Memory === mem && h.MemorySwap === mem && h.PidsLimit === 512 && h.NanoCpus === 2e9 && (h.Ulimits ?? []).some((u) => u.Name === "nofile" && u.Soft === 4096 && u.Hard === 4096), JSON.stringify({ m: h.Memory, s: h.MemorySwap, p: h.PidsLimit, c: h.NanoCpus, u: h.Ulimits }));
      rec("Network restrictions", `${label}: ${verify ? "network none" : "only the per-run internal network"}`, verify ? h.NetworkMode === "none" : h.NetworkMode === net, h.NetworkMode);
      rec("Secrets / environment", `${label}: environment holds no real key, GitHub or runner variable`, !i.Config.Env.some((e) => /sk-ant-(?!runtime)|GITHUB|ACTIONS|RUNNER|TOKEN|SUPABASE/.test(e)) && (verify ? true : i.Config.Env.includes("ANTHROPIC_API_KEY=gateway-placeholder-not-a-real-key")), i.Config.Env.filter((e) => !/^(PATH|NODE_|YARN_)/.test(e)).join(" ").replace(/AGENT_NONCE=\w+/, "AGENT_NONCE=…"));
      rec("Harness", `${label}: carries the care-hub-agent label (found by cleanup)`, i.Config.Labels?.["care-hub-agent"] === "1");
      docker(["rm", "-f", nm]);
    }

    // 4. the real in-container self-tests and probes
    const run = (label, args, kind, timeout = 240_000) => { assertHardened(args, { kind, ...ra }); const nm = args[args.indexOf("--name") + 1]; cleanup.register("container", nm); const r = docker(args, { timeout }); fromChecks(label, r.out, r.code); return r; };
    run("agent sandbox self-test", selftestArgs({ name: `agentself-rt-${id}`, network: net, gateway: gw, taskFile }), "selftest");
    run("agent sandbox probe", selftestArgs({ name: `agentprobe-rt-${id}`, network: net, gateway: gw, taskFile, probe: true }), "selftest", 300_000);
    run("verification sandbox self-test", selftestArgs({ name: `agentoff-rt-${id}`, taskFile, offline: true }), "selftest-offline");
    run("verification sandbox probe (as the test user)", selftestArgs({ name: `agentoffp-rt-${id}`, taskFile, offline: true, probe: true }), "selftest-offline", 300_000);

    // 4a. a REAL verification step on a tiny candidate tree. The first live implementation failed in exactly this part (the verifier's tree handling),
    //     which nothing here exercised: the tree arrives as a tarball, must become a git checkout for the UNPRIVILEGED user (the repository's own tests
    //     need one), must not contain node_modules, and a genuinely failing test must make the step fail.
    {
      const vtree = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-rtverify-"));
      const probe = `import { it, expect } from "vitest";\nimport { execFileSync } from "node:child_process";\nconst g = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();\nit("the verification tree is a one-commit git checkout (node_modules not in it), run as the unprivileged user", () => {\n  expect(g("rev-parse", "--is-inside-work-tree")).toBe("true"); expect(g("ls-files")).toContain("src/lib/__tests__/probe.test.js");\n  expect(g("rev-list", "--count", "HEAD")).toBe("1"); expect(g("ls-files", "node_modules")).toBe(""); expect(process.getuid()).not.toBe(0);\n});\n`;
      fs.mkdirSync(path.join(vtree, "src/lib/__tests__"), { recursive: true }); fs.writeFileSync(path.join(vtree, "src/lib/__tests__/probe.test.js"), probe); fs.writeFileSync(path.join(vtree, "src/lib/__tests__/probe2.test.js"), 'import { it, expect } from "vitest";\nit("second step: still the unprivileged user, in the tree", () => { expect(process.getuid()).not.toBe(0); expect(process.cwd()).toBe("/work/repo"); });\n'); fs.writeFileSync(path.join(vtree, ".gitignore"), "node_modules\n"); fs.chmodSync(vtree, 0o755);
      const failing = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-rtverify-"));
      fs.mkdirSync(path.join(failing, "src/lib/__tests__"), { recursive: true }); fs.writeFileSync(path.join(failing, "src/lib/__tests__/probe.test.js"), 'import { it, expect } from "vitest";\nit("fails on purpose", () => { expect(1 + 1).toBe(3); });\n'); fs.writeFileSync(path.join(failing, ".gitignore"), "node_modules\n"); fs.chmodSync(failing, 0o755);   // (mkdtemp is 0700; a real `git archive` has no root-directory entry)
      const vtask = { schema_version: 1, id: "runtime-verify-probe", type: "feature", title: "Runtime verification probe", goal: "Exercise the verification container end to end with a tiny tree: staging, git checkout, test run and verdict.", proven_when: "The probe test passes inside the verification container.",
        allowed_paths: ["src/lib/__tests__/probe.test.js", "src/lib/__tests__/probe2.test.js"], required_tests: ["src/lib/__tests__/probe.test.js"], test_commands: ["npx vitest run src/lib/__tests__/probe.test.js"], verify_commands: ["npx vitest run src/lib/__tests__/probe2.test.js"], require_investigation: false, max_files: 3, max_added_lines: 100, max_repair_cycles: 1, timeout_minutes: 10, max_budget_usd: 1 };
      try {
      const vv = validateTask(vtask); rec("Verification flow", "the probe task is a valid task", vv.ok, vv.errors?.join("; "));
      if (vv.ok) {
        const vtf = path.join(runDir, "verify", "task.json"); fs.mkdirSync(path.dirname(vtf), { recursive: true }); fs.writeFileSync(vtf, JSON.stringify(vtask), { mode: 0o644 });   // (the mount source must be named task.json)
        const verifyOnce = (tree, label) => {
          const nonce = crypto.randomBytes(16).toString("hex"); const nm = `agentverify-rt-${label}-${id}`; const args = verifyArgs({ name: nm, taskFile: vtf, step: "verify", nonce }); assertHardened(args, { kind: "verify", ...ra }); cleanup.register("container", nm);
          const tar = spawnSync("tar", ["-cf", "-", "-C", tree, "."], { maxBuffer: 64 * 1024 * 1024 }); const r = docker(args, { input: tar.stdout, timeout: 600_000 });
          const line = r.out.split("\n").find((l) => l.startsWith(`VERDICT:${nonce}:`)); let v = null; try { v = JSON.parse(Buffer.from(line.split(":")[2], "base64").toString("utf8")); } catch { /* no verdict */ }
          docker(["rm", "-f", nm]); return { code: r.code, verdict: v, out: r.out + r.err };
        };
        const good = verifyOnce(vtree, "ok"); rec("Verification flow", "a tarball tree is staged as a git checkout for the unprivileged user and its test passes (exit 0, nonce-bound verdict ok)", good.code === 0 && good.verdict?.ok === true, JSON.stringify(good.verdict?.details?.steps ?? good.out.slice(-300)));
        const bad = verifyOnce(failing, "bad"); rec("Verification flow", "a genuinely failing test in the tree fails the step (vitest ran and exited 1; verdict not ok): publication stays blocked", bad.code !== 0 && bad.verdict?.ok === false && bad.verdict?.details?.steps?.[0]?.code === 1, JSON.stringify(bad.verdict?.details?.steps ?? bad.out.slice(-300)));
      }
      } finally { fs.rmSync(vtree, { recursive: true, force: true }); fs.rmSync(failing, { recursive: true, force: true }); }
    }

    // 4b. the model path end to end with NO real key and NO internet: the real Claude CLI (in the sandbox shape) -> the real gateway code -> a fake upstream.
    //     This is the check that would have caught the first live-run failure (the CLI asks for max_tokens above the gateway ceiling).
    const small = ["--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--user", "10001:10001", "--pids-limit", "128", "--memory", "256m", "--memory-swap", "256m", "--label", "care-hub-agent=1", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m,uid=10001,gid=10001", "--network", net];
    const stub = `agentstub-rt-${id}`; cleanup.register("container", stub);
    docker(["run", "-d", "--name", stub, "--rm", ...small, "-e", `STUB_EXPECT_KEY=${DUMMY_KEY}`, "--entrypoint", "node", IMAGE, "/opt/agent/proxy/stub-upstream.mjs"]);
    const waitLog = (n, re) => { for (let i = 0; i < 40; i++) { const l = docker(["logs", n]); if (re.test(l.out + l.err)) return true; spawnSync("sleep", ["0.5"]); } return false; };
    rec("Model path (stub upstream)", "fake upstream starts", waitLog(stub, /"event":"listening"/));
    const startTestGateway = (suffix, maxTokens) => { const n = `agentgw-${suffix}-${id}`; cleanup.register("container", n); docker(["run", "-d", "--name", n, "--rm", ...small, "-e", `ANTHROPIC_API_KEY=${DUMMY_KEY}`, "-e", `GATEWAY_TEST_UPSTREAM=${stub}:8080`, "-e", `GATEWAY_MAX_OUTPUT_TOKENS=${maxTokens}`, "--entrypoint", "node", IMAGE, "/opt/agent/proxy/test-gateway.mjs"]); return waitLog(n, /"event":"listening"/) ? n : null; };
    const tg = startTestGateway("smoke", 32000);
    rec("Model path (stub upstream)", "test gateway (real gateway code, fake upstream, dummy key) starts", !!tg);
    if (tg) {
      const smoke = (label, gwName) => { const a = selftestArgs({ name: `agentsmoke-${label}-${id}`, network: net, gateway: gwName, taskFile, smoke: true }); assertHardened(a, { kind: "selftest", ...ra }); cleanup.register("container", a[a.indexOf("--name") + 1]); return docker(a, { timeout: 240_000 }); };
      const ok = smoke("ok", tg);
      let doc = null; try { doc = JSON.parse(ok.out); } catch { /* reported below */ }
      rec("Model path (stub upstream)", "the real Claude CLI completes a request through the gateway (exit 0)", ok.code === 0 && doc?.ok === true, `${doc ? JSON.stringify(doc.diagnosis ?? doc.checks.filter((c) => !c.ok)) : ok.out + ok.err}`);
      const seen = docker(["logs", stub]).out.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e?.event === "req");
      rec("Model path (stub upstream)", "upstream received at least one request, all on /v1/messages", seen.length > 0 && seen.every((e) => /^\/v1\/messages/.test(e.path)), JSON.stringify(seen.map((e) => e.path)));
      rec("Model path (stub upstream)", "requested max_tokens stays within the gateway ceiling (<= 32000)", seen.length > 0 && seen.every((e) => e.max_tokens <= 32000), JSON.stringify(seen.map((e) => e.max_tokens)));
      rec("Model path (stub upstream)", "the pinned model was requested (claude-sonnet-5-5)", seen.length > 0 && seen.every((e) => e.model === "claude-sonnet-5-5"), JSON.stringify(seen.map((e) => e.model)));
      rec("Model path (stub upstream)", "the gateway injected the key (the sandbox only held a placeholder) and dropped authorization/cookies", seen.length > 0 && seen.every((e) => e.key_ok && !e.has_authorization && !e.has_cookie));
      rec("Model path (stub upstream)", "only built-in client tools were offered (no server tools)", seen.length > 0 && seen.every((e) => e.tools.every((t) => !/^(web|code|computer|mcp|bash_|text_editor)/.test(t) || t === "Bash")), JSON.stringify(seen.map((e) => e.tools)));
      // negative: a gateway with a LOW token ceiling must make the run fail with the right DIAGNOSIS
      const tg2 = startTestGateway("low", 1000);
      if (tg2) {
        const bad = smoke("low", tg2); let bd = null; try { bd = JSON.parse(bad.out); } catch { /* below */ }
        rec("Model path (stub upstream)", "diagnostics: a refused max_tokens is reported as category gateway-refused with HTTP 400", bad.code !== 0 && bd?.diagnosis?.category === "gateway-refused" && bd.diagnosis.http_status === 400, JSON.stringify(bd?.diagnosis ?? bad.out.slice(0, 200)));
        const gl = docker(["logs", tg2]); rec("Model path (stub upstream)", "diagnostics: the gateway log counted the refusal (and shows no key)", /"why":"max_tokens must be/.test(gl.out) && !(gl.out + gl.err).includes(DUMMY_KEY));
      } else rec("Model path (stub upstream)", "low-ceiling test gateway starts", false);
    }

    // 5. resource-limit MECHANISM check on a throw-away container (the real containers' limits are asserted above and the pid limit in the probe)
    const oom = docker(["run", "--rm", "--network", "none", "--memory", "96m", "--memory-swap", "96m", "--read-only", "--cap-drop", "ALL", "--label", "care-hub-agent=1", "--entrypoint", "node", IMAGE, "-e", "const a=[];for(;;)a.push(Buffer.alloc(8*1024*1024,1))"], { timeout: 120_000 });
    rec("Resource limits", "memory limit is enforced by the kernel (96m test container is OOM-killed, exit 137)", oom.code === 137, `exit ${oom.code}`);
    const tmpfsFull = docker(["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL", "--label", "care-hub-agent=1", "--tmpfs", "/out:rw,noexec,nosuid,nodev,size=1m,uid=10001,gid=10001", "--user", "10001:10001", "--entrypoint", "node", IMAGE, "-e", "try{require('fs').writeFileSync('/out/big',Buffer.alloc(8*1024*1024));process.exit(1)}catch(e){process.exit(e.code==='ENOSPC'?0:2)}"], { timeout: 60_000 });
    rec("Resource limits", "tmpfs size limits stop disk filling (writing 8 MB into a 1 MB tmpfs fails with ENOSPC)", tmpfsFull.code === 0, `exit ${tmpfsFull.code}`);
  } finally {
    cleanup.run();
  }

  // 6. cleanup: the registered cleanup removed everything, and the recovery tool removes orphans
  const left = () => ({ c: docker(["ps", "-aq", "--filter", "label=care-hub-agent=1"]).out.trim().split("\n").filter(Boolean), n: docker(["network", "ls", "--format", "{{.Name}}", "--filter", "name=agentnet-"]).out.trim().split("\n").filter(Boolean) });
  const l1 = left(); rec("Cleanup", "after a run no labelled container and no agent network remain", l1.c.length === 0 && l1.n.length === 0, JSON.stringify(l1));
  const orphanNet = `agentnet-orphan-${id}`, orphan = `agentgw-orphan-${id}`;
  docker(internalNetworkArgs(orphanNet)); docker(gatewayArgs({ name: orphan, network: orphanNet }), { env: { ...denv, ANTHROPIC_API_KEY: DUMMY_KEY } });
  const l2 = left(); rec("Cleanup", "an orphaned gateway container and network (simulated crash) exist before recovery", l2.c.length === 1 && l2.n.includes(orphanNet));
  const cl = sh("node", ["scripts/agent/cleanup.mjs", "--yes"], { cwd: repoRoot }); rec("Cleanup", "cleanup.mjs --yes runs", cl.code === 0, cl.err);
  const l3 = left(); rec("Cleanup", "cleanup.mjs removed the orphaned container and network", l3.c.length === 0 && !l3.n.includes(orphanNet), JSON.stringify(l3));
}

let crashed = null; try { await main(); } catch (e) { crashed = e; rec("Harness", "runtime test completed without an unexpected error", false, e?.stack ?? e); }

const order = ["Image build", "Process privileges", "Filesystem isolation", "Network restrictions", "DNS blocking", "Gateway restrictions", "Model path (stub upstream)", "Secrets / environment", "Verification isolation (runner vs tests)", "Verification flow", "Resource limits", "Cleanup", "Harness"];
const md = ["# Sandbox runtime validation (credential-free)\n", `Commit: \`${sh("git", ["rev-parse", "HEAD"], { cwd: repoRoot }).out.trim()}\`  \n`];
let allPass = true;
for (const b of order) {
  const rs = results.filter((r) => r.boundary === b); if (!rs.length) { if (b !== "Harness" && b !== "DNS blocking") { md.push(`## ${b}: **FAIL** (not exercised)\n`); allPass = false; } continue; }
  const pass = rs.every((r) => r.status === "PASS"); allPass &&= pass;
  md.push(`## ${b}: **${pass ? "PASS" : "FAIL"}** (${rs.filter((r) => r.status === "PASS").length}/${rs.length})\n`, ...rs.map((r) => `- ${r.status === "PASS" ? "✅" : "❌"} ${r.name}${r.status === "FAIL" && r.detail ? ` — \`${r.detail.replace(/`/g, "'").slice(0, 200)}\`` : ""}`), "");
}
md.unshift(`# OVERALL: ${allPass && !crashed ? "PASS" : "FAIL"}\n`);
fs.mkdirSync(path.join(repoRoot, "runtime-report"), { recursive: true });
fs.writeFileSync(path.join(repoRoot, "runtime-report/report.json"), JSON.stringify(results, null, 1)); fs.writeFileSync(path.join(repoRoot, "runtime-report/report.md"), md.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join("\n"));
console.log("\n" + md.join("\n"));
process.exit(allPass && !crashed ? 0 : 1);

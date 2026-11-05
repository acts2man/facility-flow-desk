// `docker run` argv builders for the sandbox, and assertHardened(): the launcher and publisher refuse to run any argv that is not
// EXACTLY the shape the builders produce. This is an allowlist parser, not a blocklist: every flag must be known, every value must
// match a strict pattern, mounts must be the named task files under the run directory, and nothing else is accepted. Anything the
// parser does not understand is refused. There is no relaxed mode.

export const IMAGE = "care-hub-agent:v1";
export const UID = "10001:10001";
export const LIMITS = { pids: "512", memory: "6g", cpus: "2" };
export const PLACEHOLDER_KEY = "gateway-placeholder-not-a-real-key";
export const GATEWAY_PORT = 3128;
export const MODES = { selftest: ["selftest", "runtime-probe", "model-smoke"], "selftest-offline": ["selftest-offline", "runtime-probe-offline"], investigate: ["investigate"], agent: ["agent"], verify: ["verify", "verify-required", "verify-red", "verify-green"], gateway: ["/opt/agent/proxy/model-gateway.mjs"] };

export const TEST_UID = "10002";
const LABEL = ["--label", "care-hub-agent=1"];
const limits = ["--pids-limit", LIMITS.pids, "--memory", LIMITS.memory, "--memory-swap", LIMITS.memory, "--cpus", LIMITS.cpus, "--stop-timeout", "5", "--ulimit", "nofile=4096:4096"];
const tmpfsFor = (uid, tmpMode = "") => ["--tmpfs", `/work:rw,exec,nosuid,nodev,size=3g,uid=${uid},gid=${uid}`, "--tmpfs", `/home/agent:rw,exec,nosuid,nodev,size=256m,uid=${uid},gid=${uid}`,
  "--tmpfs", `/tmp:rw,exec,nosuid,nodev,size=512m,uid=${uid},gid=${uid}${tmpMode}`, "--tmpfs", `/out:rw,noexec,nosuid,nodev,size=64m,uid=${uid},gid=${uid}`];
// Sandbox for the agent: non-root, no capabilities at all.
const BASE = ["--rm", "--init", "--user", UID, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", ...limits, ...LABEL, ...tmpfsFor("10001")];
// Verification: the RUNNER is root with exactly SETUID+SETGID+KILL so that every piece of agent-authored code can be started as a
// different, unprivileged user (10002). The runner proves that separation before the first test and refuses to run otherwise.
const VERIFY_BASE = ["--rm", "--init", "--user", "0:0", "--read-only", "--cap-drop", "ALL", "--cap-add", "SETUID", "--cap-add", "SETGID", "--cap-add", "KILL", "--security-opt", "no-new-privileges:true", ...limits, ...LABEL, ...tmpfsFor(TEST_UID, ",mode=1777")];
const taskMount = (file) => ["--mount", `type=bind,src=${file},dst=/task/task.json,readonly`];
const planMount = (file) => ["--mount", `type=bind,src=${file},dst=/task/plan.md,readonly`];
const gwUrl = (gateway) => `http://${gateway}:${GATEWAY_PORT}`;
const model = (gateway) => ["-e", `ANTHROPIC_API_KEY=${PLACEHOLDER_KEY}`, "-e", `ANTHROPIC_BASE_URL=${gwUrl(gateway)}`];

// --internal removes the route out, but Docker still gives the bridge an address ON THE HOST (the .1 gateway), and host services listening
// on all interfaces (sshd, dev servers, a local database) answer on it. inhibit_ipv4 stops the host from taking an address in this network.
export const internalNetworkArgs = (name) => ["network", "create", "--internal", "--opt", "com.docker.network.bridge.inhibit_ipv4=true", name];

export function selftestArgs({ name, network, gateway, taskFile, offline = false, probe = false, smoke = false }) {
  return ["run", "--name", name, ...(offline ? VERIFY_BASE : BASE), "--network", offline ? "none" : network, ...taskMount(taskFile), ...(offline ? [] : model(gateway)), IMAGE, smoke ? "model-smoke" : probe ? (offline ? "runtime-probe-offline" : "runtime-probe") : (offline ? "selftest-offline" : "selftest")];
}
export function investigateArgs({ name, network, gateway, taskFile, sourceSha }) {
  return ["run", "-i", "--name", name, ...BASE, "--network", network, ...taskMount(taskFile), ...model(gateway), "-e", `AGENT_SOURCE_SHA=${sourceSha}`, IMAGE, "investigate"];
}
export function agentArgs({ name, network, gateway, taskFile, planFile }) {
  return ["run", "-i", "--name", name, ...BASE, "--network", network, ...taskMount(taskFile), ...(planFile ? planMount(planFile) : []), ...model(gateway), IMAGE, "agent"];
}
/** One verification step per fresh container: no network, no key, no output mount. The exit code is the only trusted result. */
export function verifyArgs({ name, taskFile, step = "verify", nonce }) {
  return ["run", "-i", "--name", name, ...VERIFY_BASE, "--network", "none", ...taskMount(taskFile), "-e", `AGENT_NONCE=${nonce}`, IMAGE, step];
}
/** The gateway holds the real key, passed by NAME so its value is never in argv. Starts on the internal network; outbound is added after. */
export function gatewayArgs({ name, network, maxRequests = 2000, maxOutputTokens = 32000, maxTotalMb = 64, lifetimeS = 1800 }) {
  return ["run", "-d", "--name", name, "--rm", "--init", "--user", UID, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
    "--pids-limit", "64", "--memory", "256m", "--memory-swap", "256m", "--cpus", "0.5", "--stop-timeout", "5", "--ulimit", "nofile=4096:4096", ...LABEL, "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m,uid=10001,gid=10001",
    "--network", network, "-e", "ANTHROPIC_API_KEY", "-e", `GATEWAY_MAX_REQUESTS=${maxRequests}`, "-e", `GATEWAY_MAX_OUTPUT_TOKENS=${maxOutputTokens}`, "-e", `GATEWAY_MAX_TOTAL_MB=${maxTotalMb}`, "-e", `GATEWAY_LIFETIME_S=${lifetimeS}`, "--entrypoint", "node", IMAGE, "/opt/agent/proxy/model-gateway.mjs"];
}

// ---- the allowlist parser ----------------------------------------------------------------------------------------------
const ARITY = { "--rm": 0, "--init": 0, "--read-only": 0, "-i": 0, "-d": 0, "--name": 1, "--user": 1, "--cap-drop": 1, "--security-opt": 1, "--pids-limit": 1, "--memory": 1, "--memory-swap": 1,
  "--cpus": 1, "--stop-timeout": 1, "--cap-add": 1, "--label": 1, "--ulimit": 1, "--tmpfs": 1, "--network": 1, "--mount": 1, "-e": 1, "--entrypoint": 1 };
const NAME_RE = /^[a-z0-9][a-z0-9-]{3,100}$/;
const TMPFS_RE = /^\/(work|home\/agent|tmp|out):rw,(exec|noexec),nosuid,nodev,size=\d{1,4}[mg](,uid=(10001|10002),gid=(10001|10002)(,mode=1777)?)?$/;
const SRC_RE = /^\/[A-Za-z0-9_.\-/]+$/;

export function assertHardened(argv, { kind, runRoot }) {
  const fail = (m) => { throw new Error(`refusing to run container (${kind}): ${m}`); };
  if (!MODES[kind]) fail("unknown container kind");
  if (!Array.isArray(argv) || argv[0] !== "run") fail("not a docker run");
  const seen = new Map(); const tmpfs = [], mounts = [], envs = [], capAdds = [], labels = []; let i = 1;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) break;
    if (!(a in ARITY)) fail(`flag not allowed: ${a}`);
    if (ARITY[a] === 0) { seen.set(a, true); continue; }
    const v = argv[++i];
    if (v === undefined || (v.startsWith("-") && a !== "-e")) fail(`${a} needs a value`);
    if (a === "--tmpfs") tmpfs.push(v); else if (a === "--mount") mounts.push(v); else if (a === "-e") envs.push(v); else if (a === "--cap-add") capAdds.push(v); else if (a === "--label") labels.push(v);
    else { if (seen.has(a)) fail(`${a} given twice`); seen.set(a, v); }
  }
  const [image, ...rest] = argv.slice(i);
  if (image !== IMAGE) fail(`image must be ${IMAGE}`);
  if (rest.length !== 1 || !MODES[kind].includes(rest[0])) fail(`mode ${JSON.stringify(rest)} not allowed`);
  const gw = kind === "gateway";

  for (const need of ["--rm", "--init", "--read-only"]) if (!seen.has(need)) fail(`missing ${need}`);
  const vr = kind === "verify" || kind === "selftest-offline";   // the privileged-runner containers
  if (seen.get("--user") !== (vr ? "0:0" : UID)) fail(vr ? "the verification runner must be root (it starts tests as another user)" : "must run as the non-root uid 10001");
  if (seen.get("--cap-drop") !== "ALL") fail("must drop all capabilities");
  if (vr) { if ([...capAdds].sort().join() !== "KILL,SETGID,SETUID") fail("verification caps must be exactly SETUID, SETGID, KILL"); } else if (capAdds.length) fail("no capabilities may be added");
  if (labels.length !== 1 || labels[0] !== "care-hub-agent=1") fail("exactly the label care-hub-agent=1 is required");
  if (seen.get("--security-opt") !== "no-new-privileges:true") fail("security option must be exactly no-new-privileges:true");
  if (!NAME_RE.test(seen.get("--name") ?? "")) fail("bad container name");
  const pids = Number(seen.get("--pids-limit")); if (!(pids >= 16 && pids <= 1024)) fail("pids limit out of range");
  const mem = /^(\d{1,4})([mg])$/.exec(seen.get("--memory") ?? ""); if (!mem || Number(mem[1]) <= 0 || Number(mem[1]) * (mem[2] === "g" ? 1024 : 1) > 8192) fail("memory limit missing or too large");
  if (seen.get("--memory-swap") !== seen.get("--memory")) fail("swap must equal memory (no swap)");
  const cpus = Number(seen.get("--cpus")); if (!(cpus > 0 && cpus <= 4)) fail("cpu limit out of range");
  const st = Number(seen.get("--stop-timeout")); if (!(st >= 1 && st <= 30)) fail("stop timeout missing");
  if (seen.get("--ulimit") !== "nofile=4096:4096") fail("ulimit must be nofile=4096:4096");

  // network
  const net = seen.get("--network");
  if (!net) fail("no explicit network");
  if (["host", "bridge", "default"].includes(net) || net.startsWith("container:")) fail(`network ${net}`);
  if (kind === "verify" || kind === "selftest-offline") { if (net !== "none") fail("this container must use --network none"); }
  else if (!/^agentnet-[a-z0-9-]+$/.test(net)) fail("must use the per-run internal network");

  // tmpfs
  for (const t of tmpfs) {
    if (!TMPFS_RE.test(t)) fail(`tmpfs not allowed: ${t}`);
    const sz = /size=(\d+)([mg])/.exec(t); if (!sz || Number(sz[1]) <= 0 || Number(sz[1]) * (sz[2] === "g" ? 1024 : 1) > 4096) fail(`tmpfs size out of range: ${t}`);
  }
  const want = vr ? "uid=10002,gid=10002" : "uid=10001,gid=10001";
  for (const t of tmpfs) if (!gw && !t.includes(want)) fail(`tmpfs owner must be ${want}: ${t}`);
  const mp = new Set(tmpfs.map((t) => t.split(":")[0]));
  if (gw) { if (!mp.has("/tmp") || mp.size !== 1) fail("gateway tmpfs must be /tmp only"); }
  else for (const need of ["/work", "/home/agent", "/tmp", "/out"]) if (!mp.has(need)) fail(`missing tmpfs ${need}`);

  // mounts: only the named task files, read-only, from under the run directory
  const wantPlan = kind === "agent";
  if (gw && mounts.length) fail("gateway takes no mounts");
  const dsts = new Set();
  for (const m of mounts) {
    const mm = /^type=bind,src=([^,]+),dst=(\/task\/(?:task\.json|plan\.md)),readonly$/.exec(m);
    if (!mm) fail(`mount not allowed: ${m}`);
    const [, src, dst] = mm;
    if (!SRC_RE.test(src) || src.split("/").includes("..") || src.includes("//")) fail(`bad mount source ${src}`);
    if (!runRoot || !src.startsWith(runRoot.replace(/\/$/, "") + "/")) fail(`mount source ${src} is outside the run directory`);
    if (!src.endsWith(dst.endsWith("task.json") ? "/task.json" : "/plan.md")) fail(`mount source does not match ${dst}`);
    if (dsts.has(dst)) fail(`duplicate mount ${dst}`); dsts.add(dst);
  }
  if (!gw && !dsts.has("/task/task.json")) fail("the task file must be mounted read-only");
  if (dsts.has("/task/plan.md") && !wantPlan) fail("plan mount only for the agent");

  // environment: exact names and value shapes per kind
  const names = new Set();
  for (const e of envs) {
    const eq = e.indexOf("="); const k = eq === -1 ? e : e.slice(0, eq); const v = eq === -1 ? undefined : e.slice(eq + 1);
    if (names.has(k)) fail(`duplicate env ${k}`); names.add(k);
    if (gw && k === "ANTHROPIC_API_KEY" && v === undefined) continue;                      // by name: value never in argv
    if (gw && k === "GATEWAY_MAX_REQUESTS" && /^\d{1,4}$/.test(v ?? "")) continue;
    if (gw && k === "GATEWAY_MAX_OUTPUT_TOKENS" && /^\d{3,6}$/.test(v ?? "") && Number(v) <= 64000) continue;
    if (gw && k === "GATEWAY_MAX_TOTAL_MB" && /^\d{1,3}$/.test(v ?? "") && Number(v) >= 1 && Number(v) <= 200) continue;
    if (gw && k === "GATEWAY_LIFETIME_S" && /^\d{2,4}$/.test(v ?? "") && Number(v) >= 60 && Number(v) <= 1800) continue;   // never longer than 30 minutes
    if (!gw && k === "ANTHROPIC_API_KEY" && v === PLACEHOLDER_KEY) continue;
    if (!gw && k === "ANTHROPIC_BASE_URL" && /^http:\/\/agentgw-[a-z0-9-]+:3128$/.test(v ?? "")) continue;
    if (kind === "verify" && k === "AGENT_NONCE" && /^[0-9a-f]{32}$/.test(v ?? "")) continue;
    if (kind === "investigate" && k === "AGENT_SOURCE_SHA" && /^[0-9a-f]{40}$/.test(v ?? "")) continue;
    fail(`environment ${k} not allowed here`);
  }
  if (kind === "selftest-offline" && envs.length) fail("this container gets no environment");
  if (kind === "verify" && !(names.size === 1 && names.has("AGENT_NONCE"))) fail("verification gets exactly the publisher nonce and nothing else");
  if (!gw && !["verify", "selftest-offline"].includes(kind) && !(names.has("ANTHROPIC_API_KEY") && names.has("ANTHROPIC_BASE_URL"))) fail("model access must go through the gateway");

  // entrypoint override: only the gateway, only node
  if (seen.has("--entrypoint") !== gw) fail("entrypoint override is for the gateway only");
  if (gw && seen.get("--entrypoint") !== "node") fail("gateway entrypoint must be node");
  if (gw && !seen.has("-d")) fail("gateway runs detached");
  if (!gw && seen.has("-d")) fail("only the gateway runs detached");
  return true;
}

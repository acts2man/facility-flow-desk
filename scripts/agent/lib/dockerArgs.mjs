// `docker run` argv builders for the sandbox, plus assertHardened(): the launcher and publisher refuse to run any argv
// that does not carry the full hardening set or that carries a forbidden flag. There is no "relaxed" mode.

export const UID = "10001:10001";
export const LIMITS = { pids: "512", memory: "4g", cpus: "2" };
const BASE = [
  "--rm", "--init", "--user", UID, "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
  "--pids-limit", LIMITS.pids, "--memory", LIMITS.memory, "--cpus", LIMITS.cpus,
  "--tmpfs", `/work:rw,exec,nosuid,nodev,size=3g,uid=10001,gid=10001`,
  "--tmpfs", `/home/agent:rw,exec,nosuid,nodev,size=512m,uid=10001,gid=10001`,
  "--tmpfs", `/tmp:rw,exec,nosuid,nodev,size=1g,uid=10001,gid=10001`,
];
const mountOut = (dir) => ["--mount", `type=bind,src=${dir},dst=/out`];
const mountTask = (file) => ["--mount", `type=bind,src=${file},dst=/task/task.json,readonly`];

/** Self-test container: internal network only. */
export function selftestArgs({ name, image, network, proxyUrl }) {
  return ["run", "--name", name, ...BASE, "--network", network, "-e", `HTTPS_PROXY=${proxyUrl}`, "-e", `HTTP_PROXY=${proxyUrl}`, image, "selftest"];
}

/** Agent container. The model key is passed by NAME (-e ANTHROPIC_API_KEY): its value never appears in argv. */
export function agentArgs({ name, image, network, proxyUrl, outDir, taskFile }) {
  return ["run", "-i", "--name", name, ...BASE, "--network", network, ...mountOut(outDir), ...mountTask(taskFile),
    "-e", "ANTHROPIC_API_KEY", "-e", `HTTPS_PROXY=${proxyUrl}`, "-e", `HTTP_PROXY=${proxyUrl}`, image, "agent"];
}

/** Verification container: NO network at all, no model key. */
export function verifyArgs({ name, image, outDir, taskFile }) {
  return ["run", "-i", "--name", name, ...BASE, "--network", "none", ...mountOut(outDir), ...mountTask(taskFile), image, "verify"];
}

/** Egress proxy container (same image, node entrypoint). Attached to the internal network at start, the outbound network is added after. */
export function proxyArgs({ name, image, network, allow = "api.anthropic.com:443" }) {
  return ["run", "-d", "--name", name, "--rm", "--init", "--user", UID, "--read-only", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges:true", "--pids-limit", "64", "--memory", "256m", "--cpus", "0.5",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=16m", "--network", network, "-e", `PROXY_ALLOW=${allow}`,
    "--entrypoint", "node", image, "/opt/agent/proxy/allowlist-proxy.mjs"];
}

export const internalNetworkArgs = (name) => ["network", "create", "--internal", name];

const FORBIDDEN_FLAGS = ["--privileged", "--pid", "--ipc", "--uts", "--userns", "--cgroupns", "--device", "--cap-add", "--env-file", "--volumes-from", "--add-host", "--dns", "--group-add", "-v", "--volume", "--publish", "-p", "-P", "--link", "--security-opt=seccomp=unconfined"];
const NO_UNCONFINED = /(unconfined|systempaths|apparmor=)/i;

/**
 * Throws unless argv (the part after `docker`) is a hardened `docker run`. Checks, in this order: required flags and
 * values present; no forbidden flag; no socket or host-path mounts other than the two allowed binds; networks sane;
 * no env value that looks like a credential.
 */
export function assertHardened(argv, { kind }) {
  const fail = (m) => { throw new Error(`refusing to run container (${kind}): ${m}`); };
  if (argv[0] !== "run") fail("not a docker run");
  const val = (flag) => { const i = argv.indexOf(flag); return i === -1 ? undefined : argv[i + 1]; };
  if (val("--user") !== UID) fail("must run as the non-root uid 10001");
  if (!argv.includes("--read-only")) fail("root filesystem must be read-only");
  if (val("--cap-drop") !== "ALL") fail("must drop all capabilities");
  if (!argv.some((a, i) => a === "--security-opt" && argv[i + 1] === "no-new-privileges:true")) fail("must set no-new-privileges");
  for (const f of ["--pids-limit", "--memory", "--cpus"]) if (!val(f)) fail(`missing ${f}`);
  for (const a of argv) {
    if (FORBIDDEN_FLAGS.includes(a) || FORBIDDEN_FLAGS.some((f) => f.startsWith("--") && a.startsWith(f + "="))) fail(`forbidden flag ${a}`);
    if (NO_UNCONFINED.test(a)) fail(`unconfined security option ${a}`);
    if (/docker\.sock|^\/var\/run|^\/run\//.test(a)) fail("docker socket or host runtime path");
  }
  const network = val("--network");
  if (!network) fail("no explicit network");
  if (network === "host" || network.startsWith("container:")) fail(`network ${network}`);
  if (kind === "verify" && network !== "none") fail("verification must use --network none");
  if ((kind === "agent" || kind === "selftest") && (network === "bridge" || network === "none")) fail("agent containers must use the per-run internal network");
  // mounts: only /out (rw bind) and /task/task.json (readonly bind)
  argv.forEach((a, i) => {
    if (a !== "--mount") return;
    const spec = argv[i + 1] ?? "";
    const dst = /(?:^|,)dst=([^,]+)/.exec(spec)?.[1];
    if (!/^type=bind,/.test(spec)) fail(`mount must be a bind: ${spec}`);
    if (dst === "/out" && !/readonly/.test(spec)) return;
    if (dst === "/task/task.json" && /,readonly$/.test(spec)) return;
    fail(`mount not allowed: ${spec}`);
  });
  argv.forEach((a, i) => {
    if (a !== "-e") return;
    const e = argv[i + 1] ?? "";
    const [k, v] = [e.split("=")[0], e.includes("=") ? e.slice(e.indexOf("=") + 1) : undefined];
    if (v === undefined) { if (k !== "ANTHROPIC_API_KEY" || kind === "verify" || kind === "selftest") fail(`environment pass-through ${k} not allowed`); return; }
    if (!/^(HTTPS?_PROXY|PROXY_ALLOW|AGENT_[A-Z_]+)$/.test(k)) fail(`environment variable ${k} not allowed`);
    if (/sk-ant|ghp_|eyJ/.test(v)) fail("credential-looking value in environment");
  });
  if (kind === "verify" && argv.includes("ANTHROPIC_API_KEY")) fail("verification gets no model key");
  return true;
}

/** Proxy container is checked separately (different entrypoint, no mounts, no key). */
export function assertProxyHardened(argv) {
  const fail = (m) => { throw new Error(`refusing to run proxy: ${m}`); };
  if (argv[0] !== "run") fail("not a docker run");
  for (const need of ["--read-only", "--init"]) if (!argv.includes(need)) fail(`missing ${need}`);
  if (argv[argv.indexOf("--cap-drop") + 1] !== "ALL") fail("must drop all capabilities");
  if (argv[argv.indexOf("--user") + 1] !== UID) fail("must be non-root");
  if (!argv.includes("no-new-privileges:true")) fail("must set no-new-privileges");
  for (const a of argv) if (FORBIDDEN_FLAGS.includes(a) || a === "--mount" || NO_UNCONFINED.test(a) || /docker\.sock/.test(a)) fail(`forbidden ${a}`);
  if (argv.includes("ANTHROPIC_API_KEY")) fail("proxy gets no model key");
  const net = argv[argv.indexOf("--network") + 1];
  if (!net || ["host", "bridge", "none"].includes(net)) fail("proxy starts on the per-run internal network");
  return true;
}

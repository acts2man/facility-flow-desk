// Executable and environment hardening for the hosted (Codespaces) scripts, which are the only code that ever sees the model key or the
// GitHub token. Goal: a modified PATH, a shim in ~/.local/bin or node_modules/.bin, a Git hook, a poisoned .git/config or an exotic
// environment variable cannot intercept either credential. What this CANNOT defend against (shell aliases/functions that run before
// node starts, a replaced node binary, anything already running as the same user) is stated in docs/agent/HOSTED_PILOT.md.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { GIT_HARDENING } from "../../../infra/agent/lib/gitEnv.mjs";

/** The only directories executables are looked up in for children. Resolved binaries must be root-owned all the way up. */
export const SYSTEM_DIRS = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];

/** PATH given to every credential-adjacent child: system directories first; the directory of the running node last (nvm installs node under the user's home). */
export function trustedPath(execPath = process.execPath) {
  const d = path.dirname(execPath);
  return [...SYSTEM_DIRS, ...(SYSTEM_DIRS.includes(d) ? [] : [d])].join(":");
}

export { GIT_HARDENING };

/** Variables that can write credentials to a file, disable TLS checks, route traffic through a proxy, or run code; never passed to git/gh/tar. */
const DROP_FROM_GIT = /^(GIT_\w+|SSLKEYLOGFILE|OPENSSL_\w+|GH_PAGER|GH_EDITOR|GH_BROWSER|EDITOR|VISUAL|BROWSER|SSL_CERT_\w+|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|(HTTPS?|ALL|NO|FTP)_PROXY|GH_CONFIG_DIR|GH_HOST|GH_ENTERPRISE_TOKEN|GH_DEBUG|GH_PATH|TAR_OPTIONS|NODE_\w+|LD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|GIT_ASKPASS|SSH_ASKPASS\w*|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_PAGER|PAGER|GIT_ALLOW_PROTOCOL|GIT_TEMPLATE_DIR|GH_REPO|VSCODE_GIT_\w+)$/i;

/**
 * @returns a copy of env for a git/gh child: dangerous variables removed; hooks/fsmonitor/external diff disabled; the USER's global git
 * config switched off (GIT_CONFIG_GLOBAL=/dev/null: it could hold credential helpers, url rewrites, proxies, sshCommand); the root-owned
 * /etc/gitconfig (Codespaces' credential helper) still applies; the repo config is checked by preflightTrust and overridden for hooks.
 */
export function gitEnv(env = process.env, { path: p = trustedPath() } = {}) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !DROP_FROM_GIT.test(k)));
  out.PATH = p; out.GIT_CONFIG_GLOBAL = "/dev/null"; out.GIT_TERMINAL_PROMPT = "0"; out.GIT_CONFIG_COUNT = String(GIT_HARDENING.length);
  GIT_HARDENING.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  return out;
}

/** Every directory from the file's real path up to / must be owned by root and not writable by group/others. */
export function chainProblems(p, { stat = fs.statSync, realpath = fs.realpathSync } = {}) {
  let real; try { real = realpath(p); } catch { return [`${p} not found`]; }
  const probs = [];
  for (let cur = real; ; cur = path.dirname(cur)) {
    let st; try { st = stat(cur); } catch { probs.push(`${cur} unreadable`); break; }
    if (st.uid !== 0) probs.push(`${cur} is not owned by root`);
    if (st.mode & 0o022) probs.push(`${cur} is writable by group or others`);
    if (cur === "/") break;
  }
  return probs;
}

/** First match in the system directories only (never PATH); it must itself be trustworthy, we do not skip to a later copy. */
export function resolveSystemBinary(name, { exists = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }, ...deps } = {}) {
  for (const d of SYSTEM_DIRS) {
    const c = `${d}/${name}`;
    if (exists(c)) { const problems = chainProblems(c, deps); return { path: c, problems }; }
  }
  return { path: null, problems: [`${name} not found in ${SYSTEM_DIRS.join(" ")}`] };
}

const FORBIDDEN_ENV = ["GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "SSLKEYLOGFILE", "OPENSSL_CONF", "OPENSSL_MODULES", "GIT_TRACE", "GIT_TRACE_CURL", "GIT_TRACE_PACKET", "GIT_TRACE_SETUP", "GIT_TRACE_REDACT", "GIT_CURL_VERBOSE", "GIT_SSL_NO_VERIFY", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "GH_CONFIG_DIR", "GH_HOST", "TAR_OPTIONS", "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "BASH_ENV", "ENV", "GIT_EXEC_PATH", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_PROXY_COMMAND", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_EXTERNAL_DIFF"];

/** Environment of the shell that starts a hosted script. (Children get an allowlist anyway; this catches a poisoned parent.) */
/** ~/.docker/config.json can switch the CLI to a remote context, add proxies (injected into containers) or load plugins. */
export function checkDockerConfig(home, { readFile = (f) => fs.readFileSync(f, "utf8") } = {}) {
  if (!home) return [];
  let raw; try { raw = readFile(path.join(home, ".docker", "config.json")); } catch { return []; }
  let c; try { c = JSON.parse(raw); } catch { return ["~/.docker/config.json is not valid JSON"]; }
  const p = [];
  if (c.currentContext && c.currentContext !== "default") p.push(`~/.docker/config.json selects the Docker context "${String(c.currentContext).slice(0, 40)}" (a remote or non-default daemon would receive the model key)`);
  for (const k of ["proxies", "cliPluginsExtraDirs", "plugins", "aliases"]) if (c[k] !== undefined && JSON.stringify(c[k]) !== "{}" && JSON.stringify(c[k]) !== "[]") p.push(`~/.docker/config.json sets ${k}`);
  return p;
}

export function checkEnvironment(env) {
  const p = [];
  for (const k of FORBIDDEN_ENV) if (env[k] !== undefined && env[k] !== "") p.push(`environment variable ${k} is set (it can run or redirect code); unset it`);
  for (const k of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_/.test(k)) p.push(`environment variable ${k} is set`);
  if (env.DOCKER_HOST && env.DOCKER_HOST !== "unix:///var/run/docker.sock") p.push("DOCKER_HOST is not the local daemon socket (unset it, or unix:///var/run/docker.sock): the gateway's `docker run` sends the model key to whatever listens there");
  if (env.DOCKER_CONTEXT && env.DOCKER_CONTEXT !== "default") p.push("DOCKER_CONTEXT is not the default context");
  if (env.DOCKER_CONFIG && env.HOME && path.resolve(env.DOCKER_CONFIG) !== path.join(env.HOME, ".docker")) p.push("DOCKER_CONFIG points away from ~/.docker");
  // PATH is deliberately NOT inspected: it is ignored. Every credential-adjacent child gets trustedPath() and absolute system binaries.
  return p;
}

const BAD_LOCAL_KEY = /^(core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy|attributesfile|worktree|alternaterefscommand|alternaterefsprefixes|excludesfile)|credential\..*|url\..*|include\..*|includeif\..*|filter\..*|alias\..*|diff\.external|diff\..*\.(command|textconv)|merge\..*\.driver|http\..*|https\..*|remote\..*\.(pushurl|proxy|receivepack|uploadpack|vcs)|gpg\..*|commit\.gpgsign|push\.gpgsign|protocol\..*|extensions\.worktreeconfig|submodule\..*\.update)$/i;
export const EXPECTED_ORIGIN = /^https:\/\/github\.com\/acts2man\/facility-flow-desk(\.git)?$/;   // https only: ssh would read ~/.ssh/config (ProxyCommand/LocalCommand)

/** @param entries array of [key, value] pairs (or "key=value" strings, split at the FIRST "=") */
export function checkLocalGitConfig(entries, { expectedOrigin = EXPECTED_ORIGIN } = {}) {
  const p = [];
  for (const e of entries.filter(Boolean)) {
    let k, v; if (Array.isArray(e)) [k, v] = e; else { const i = e.indexOf("="); k = i === -1 ? e : e.slice(0, i); v = i === -1 ? "" : e.slice(i + 1); }
    if (/^remote\.origin\.url$/i.test(k)) { if (!expectedOrigin.test(v)) p.push(`remote.origin.url is not this repository on GitHub (${String(v).slice(0, 80)})`); }
    else if (BAD_LOCAL_KEY.test(k)) p.push(`.git/config sets ${String(k).slice(0, 80)} (it can run code or redirect credentials); remove it or use a fresh codespace`);
  }
  return p;
}

/** `git config --local --list -z` output: "key\nvalue\0" records, so keys/values containing "=" are unambiguous. */
export function parseConfigZ(out) { return String(out).split("\0").filter(Boolean).map((r) => { const i = r.indexOf("\n"); return i === -1 ? [r, ""] : [r.slice(0, i), r.slice(i + 1)]; }); }

/** Hooks other than the shipped *.sample files. */
export function checkHooks(gitDir, { readdir = fs.readdirSync } = {}) {
  let names = []; try { names = readdir(path.join(gitDir, "hooks")); } catch { return []; }
  return names.filter((n) => !n.endsWith(".sample")).map((n) => `.git/hooks/${n} exists (hooks are never run by these scripts, but its presence means this codespace was modified)`);
}

/**
 * All the checks, once, before a key or a token is used. `needs` are resolved from the system directories only and must be present and
 * trustworthy; `optional` ones (gh) are checked only if present.
 * @returns {{ok:boolean, problems:string[], bin:Record<string,string>}}
 */
export function preflightTrust({ env = process.env, repoRoot, needs = ["docker", "git"], optional = [], localConfig, hooksDir, dockerHome = env.HOME, deps = {} }) {
  const problems = [...checkEnvironment(env), ...checkDockerConfig(dockerHome)]; const bin = {};
  for (const n of needs) { const r = resolveSystemBinary(n, deps); if (r.path) bin[n] = r.path; for (const x of r.problems) problems.push(`${n}: ${x}`); }
  for (const n of optional) { const r = resolveSystemBinary(n, deps); if (r.path) { bin[n] = r.path; for (const x of r.problems) problems.push(`${n}: ${x}`); } }
  if (!/^\/.+/.test(process.execPath) || (repoRoot && process.execPath.startsWith(`${repoRoot}/`)) || process.execPath.startsWith("/tmp/")) problems.push(`node itself runs from an unexpected location (${process.execPath})`);
  const cfg = localConfig ?? (bin.git ? (() => { const r = spawnSync(bin.git, ["-C", repoRoot, "config", "--local", "--list", "-z"], { encoding: "utf8", env: gitEnv(env) }); return r.status === 0 ? parseConfigZ(r.stdout) : null; })() : []);
  if (cfg === null) problems.push("could not read .git/config"); else problems.push(...checkLocalGitConfig(cfg));
  const gitDir = hooksDir ?? path.join(repoRoot, ".git");
  problems.push(...checkHooks(gitDir));
  try { if (fs.existsSync(path.join(gitDir, "modules"))) problems.push(".git/modules exists (nested repositories carry their own config, filters and hooks)"); } catch { /* unreadable: ignore */ }
  if (bin.git && !localConfig) {
    const ls = (flag) => spawnSync(bin.git, ["-C", repoRoot, "ls-files", flag, "-z"], { encoding: "utf8", env: gitEnv(env), maxBuffer: 256 * 1024 * 1024 });
    const s1 = ls("-s"), v1 = ls("-v");
    if (s1.status !== 0 || v1.status !== 0) problems.push("could not read the git index (corrupt?)");   // fail closed: an unreadable index must not look like a clean tree
    else {
      if (s1.stdout.split("\0").some((e) => e.startsWith("160000 "))) problems.push("the index contains a nested repository / submodule entry (mode 160000): its own config and filters would run during `git status`");
      const hidden = v1.stdout.split("\0").filter((e) => e && e[0] !== "H").slice(0, 5).map((e) => e.slice(2));
      if (hidden.length) problems.push(`files are hidden from git status with skip-worktree/assume-unchanged (${hidden.join(", ")}); \`git update-index --no-skip-worktree --no-assume-unchanged\` them or use a fresh codespace`);
    }
  }
  try { if (!fs.statSync(gitDir).isDirectory()) problems.push(".git is not a directory (a linked worktree or gitfile); use the normal clone"); } catch { /* checked elsewhere */ }
  try { const alt = path.join(gitDir, "objects", "info", "alternates"); if (fs.existsSync(alt) && fs.readFileSync(alt, "utf8").trim()) problems.push(".git/objects/info/alternates is not empty (an alternate object store can name a command through core.alternateRefsCommand and is outside this checkout)"); } catch { /* unreadable: ignore */ }
  try { const attr = path.join(gitDir, "info", "attributes"); if (fs.existsSync(attr) && fs.readFileSync(attr, "utf8").split("\n").some((l) => l.trim() && !l.trim().startsWith("#"))) problems.push(".git/info/attributes is not empty (attributes can select clean/smudge filters)"); } catch { /* unreadable: ignore */ }
  try { if (fs.existsSync(path.join(gitDir, "config.worktree"))) problems.push(".git/config.worktree exists (a per-worktree config is not shown by `git config --local`)"); } catch { /* unreadable: ignore */ }
  return { ok: problems.length === 0, problems, bin };
}

/** Run a command in its OWN session (setsid) so a terminal Ctrl-C / hang-up reaches neither it nor its children: used for cleanup, which must finish. */
export function detached(bin, args) {
  const r = resolveSystemBinary("setsid"); if (r.path && !r.problems.length) return { cmd: r.path, args: ["--wait", bin, ...args] };
  if (!detached.warned) { detached.warned = true; console.error("[trust] WARNING: setsid is not available from a root-owned system directory; cleanup runs in your terminal session, so a repeated Ctrl-C can interrupt it. Verify the result below."); }
  return { cmd: bin, args };
}

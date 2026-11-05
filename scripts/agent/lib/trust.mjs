// Executable and environment hardening for the hosted (Codespaces) scripts, which are the only code that ever sees the model key or the
// GitHub token. Goal: a modified PATH, a shim in ~/.local/bin or node_modules/.bin, a Git hook, a poisoned .git/config or an exotic
// environment variable cannot intercept either credential. What this CANNOT defend against (shell aliases/functions that run before
// node starts, a replaced node binary, anything already running as the same user) is stated in docs/agent/HOSTED_PILOT.md.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/** The only directories executables are looked up in for children. Resolved binaries must be root-owned all the way up. */
export const SYSTEM_DIRS = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];

/** PATH given to every credential-adjacent child: system directories first; the directory of the running node last (nvm installs node under the user's home). */
export function trustedPath(execPath = process.execPath) {
  const d = path.dirname(execPath);
  return [...SYSTEM_DIRS, ...(SYSTEM_DIRS.includes(d) ? [] : [d])].join(":");
}

/** Git configuration injected through the environment (highest precedence, beats repo/global/system config) for every git call we make. */
export const GIT_HARDENING = [["core.hooksPath", "/dev/null"], ["core.fsmonitor", "false"], ["diff.external", ""], ["core.attributesFile", "/dev/null"], ["protocol.ext.allow", "never"], ["core.pager", "cat"]];

/** @returns a copy of env for a git child: no inherited GIT_CONFIG_*, hooks/fsmonitor/external-diff disabled, trusted PATH. */
export function gitEnv(env = process.env, { path: p = trustedPath() } = {}) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_CONFIG_/.test(k)));
  out.PATH = p; out.GIT_CONFIG_COUNT = String(GIT_HARDENING.length);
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

const FORBIDDEN_ENV = ["NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "BASH_ENV", "ENV", "GIT_EXEC_PATH", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_PROXY_COMMAND", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_EXTERNAL_DIFF"];

/** Environment of the shell that starts a hosted script. (Children get an allowlist anyway; this catches a poisoned parent.) */
export function checkEnvironment(env) {
  const p = [];
  for (const k of FORBIDDEN_ENV) if (env[k] !== undefined && env[k] !== "") p.push(`environment variable ${k} is set (it can run or redirect code); unset it`);
  for (const k of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_/.test(k)) p.push(`environment variable ${k} is set`);
  if (env.DOCKER_HOST && !/^unix:\/\//.test(env.DOCKER_HOST)) p.push("DOCKER_HOST points at a non-local daemon: the sandbox and the key would run elsewhere");
  if (env.DOCKER_CONTEXT && env.DOCKER_CONTEXT !== "default") p.push("DOCKER_CONTEXT is not the default context");
  if (env.DOCKER_CONFIG && env.HOME && path.resolve(env.DOCKER_CONFIG) !== path.join(env.HOME, ".docker")) p.push("DOCKER_CONFIG points away from ~/.docker");
  // PATH is deliberately NOT inspected: it is ignored. Every credential-adjacent child gets trustedPath() and absolute system binaries.
  return p;
}

const BAD_LOCAL_KEY = /^(core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy|attributesfile)|credential\..*|url\..*|include\..*|includeif\..*|filter\..*|alias\..*|diff\..*\.(command|textconv)|merge\..*\.driver|remote\..*\.(pushurl|proxy|receivepack|uploadpack|vcs)|http\..*proxy|gpg\.program|protocol\..*)$/i;
export const EXPECTED_ORIGIN = /^(https:\/\/github\.com\/|git@github\.com:)acts2man\/facility-flow-desk(\.git)?$/;

/** @param lines output lines of `git config --local --list`  (key=value) */
export function checkLocalGitConfig(lines, { expectedOrigin = EXPECTED_ORIGIN } = {}) {
  const p = [];
  for (const line of lines.filter(Boolean)) {
    const i = line.indexOf("="); const k = i === -1 ? line : line.slice(0, i), v = i === -1 ? "" : line.slice(i + 1);
    if (/^remote\.origin\.url$/i.test(k)) { if (!expectedOrigin.test(v)) p.push(`remote.origin.url is not this repository on GitHub (${v.slice(0, 80)})`); }
    else if (BAD_LOCAL_KEY.test(k)) p.push(`.git/config sets ${k} (it can run code or redirect credentials); remove it or use a fresh codespace`);
  }
  return p;
}

/** Hooks other than the shipped *.sample files. */
export function checkHooks(gitDir, { readdir = fs.readdirSync } = {}) {
  let names = []; try { names = readdir(path.join(gitDir, "hooks")); } catch { return []; }
  return names.filter((n) => !n.endsWith(".sample")).map((n) => `.git/hooks/${n} exists (hooks are never run by these scripts, but its presence means this codespace was modified)`);
}

/**
 * All the checks, once, before a key or a token is used. `needs` are resolved from the system directories only.
 * @returns {{ok:boolean, problems:string[], bin:Record<string,string>}}
 */
export function preflightTrust({ env = process.env, repoRoot, needs = ["docker", "git"], localConfig, hooksDir, deps = {} }) {
  const problems = [...checkEnvironment(env)]; const bin = {};
  for (const n of needs) { const r = resolveSystemBinary(n, deps); if (r.path) bin[n] = r.path; for (const x of r.problems) problems.push(`${n}: ${x}`); }
  if (!/^\/.+/.test(process.execPath) || (repoRoot && process.execPath.startsWith(`${repoRoot}/`)) || process.execPath.startsWith("/tmp/")) problems.push(`node itself runs from an unexpected location (${process.execPath})`);
  const cfg = localConfig ?? (bin.git ? (() => { const r = spawnSync(bin.git, ["-C", repoRoot, "config", "--local", "--list"], { encoding: "utf8", env: gitEnv(env) }); return r.status === 0 ? r.stdout.split("\n") : null; })() : []);
  if (cfg === null) problems.push("could not read .git/config"); else problems.push(...checkLocalGitConfig(cfg));
  problems.push(...checkHooks(hooksDir ?? path.join(repoRoot, ".git")));
  return { ok: problems.length === 0, problems, bin };
}

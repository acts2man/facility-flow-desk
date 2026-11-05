import { safeEnv } from "./safeEnv.mjs";

/** Git configuration injected through the environment (highest precedence, beats repo/system config) for every git call we make. */
export const GIT_HARDENING = [["core.hooksPath", "/dev/null"], ["core.fsmonitor", "false"], ["diff.external", ""], ["core.attributesFile", "/dev/null"], ["protocol.ext.allow", "never"], ["core.pager", "cat"], ["core.alternateRefsCommand", ""], ["diff.ignoreSubmodules", "all"], ["status.submoduleSummary", "false"], ["core.alternateRefsPrefixes", ""]];

/** safeEnv() (no secrets) + hooks/fsmonitor/external-diff disabled + the user's GLOBAL git config switched off (filters, credential helpers, url rewrites, sshCommand live there). */
export function gitSafeEnv(env = process.env) {
  const out = safeEnv(env); out.GIT_CONFIG_GLOBAL = "/dev/null"; out.GIT_TERMINAL_PROMPT = "0"; out.GIT_CONFIG_COUNT = String(GIT_HARDENING.length);
  GIT_HARDENING.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  return out;
}

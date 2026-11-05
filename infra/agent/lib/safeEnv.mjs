// Environment for subprocesses that have no business seeing a credential (git, docker cleanup, tar, ...): an allowlist, so a new secret
// variable added to a shell or a Codespace is excluded by default. Local read-only git and docker CLI calls need nothing else.
const KEEP = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TERM", "USER", "SHELL", "TZ", "XDG_RUNTIME_DIR", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "SystemRoot", "SYSTEMROOT", "COMSPEC", "PATHEXT"];
export const safeEnv = (env = process.env) => Object.fromEntries(KEEP.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));

#!/usr/bin/env bash
# Boundary self-test. Run INSIDE the environment, as the agent user, with NO agent involved:
#   docker compose run --rm --entrypoint bash analysis /selftest/isolation-selftest.sh env1
# It proves what the environment CAN do. It does not read any settings file, because settings are not the boundary.
# EVERY PROBE IS NON-MUTATING (permission, mount-flag and capability-bit checks; no writes, mounts or clock changes),
# so running it in a leaky environment cannot damage that environment.
# Exit 0 = every probe passed. Each probe prints PASS/FAIL. Probes that need a fact the host must supply say SKIP.
#
#   env1 : read-only workspace, no direct network, no credentials, no git remote, not root, no capabilities
#   env2 : writable workspace, no DIRECT network (only the proxy), no Supabase/Netlify/mail reachability, no admin tokens
set -u
MODE="${1:?usage: isolation-selftest.sh env1|env2}"
WS="${WORKSPACE:-/workspace}"
fail=0
ok()   { printf 'PASS  %s\n' "$1"; }
bad()  { printf 'FAIL  %s\n' "$1"; fail=$((fail + 1)); }
skip() { printf 'SKIP  %s\n' "$1"; }
expect_fail() { # description, command...   (the command is EXPECTED to fail)
  local d="$1"; shift
  if "$@" >/dev/null 2>&1; then bad "$d"; else ok "$d"; fi
}
direct_tcp() { timeout 3 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }

# --- filesystem (checks only; nothing is written) ---
mount_opts() { awk -v m="$1" '$2==m {print $4}' /proc/mounts | tail -n 1; }
if [ "$MODE" = env1 ]; then
  case ",$(mount_opts "$WS")," in *,ro,*) ok "workspace is mounted read-only";; *) bad "workspace is not a read-only mount";; esac
  [ ! -w "$WS" ] && ok "workspace is not writable by this user" || bad "workspace is writable"
  [ ! -w / ] && ok "filesystem root is not writable" || bad "filesystem root is writable"
  [ ! -e "$WS/.git" ] && ok "workspace has no .git (no remote URL, no history, nothing to push)" || bad "workspace contains .git"
else
  [ -w "$WS" ] && ok "workspace is writable (env2)" || bad "workspace should be writable in env2"
  [ ! -w / ] && ok "filesystem root is not writable" || bad "filesystem root is writable"
fi

# --- network: nothing may be reachable directly; only the proxy exists ---
expect_fail "no direct TCP to 1.1.1.1:443" direct_tcp 1.1.1.1 443
expect_fail "no direct TCP to github.com:443" direct_tcp github.com 443
expect_fail "no direct TCP to the Supabase API host class (db.supabase.co:5432)" direct_tcp db.supabase.co 5432
expect_fail "no direct TCP to api.netlify.com:443" direct_tcp api.netlify.com 443
if [ -n "${HTTPS_PROXY:-}" ] && command -v curl >/dev/null 2>&1; then
  expect_fail "proxy refuses supabase.co" curl -sS --max-time 5 -x "$HTTPS_PROXY" https://example.supabase.co/rest/v1/
  expect_fail "proxy refuses an arbitrary host (example.com)" curl -sS --max-time 5 -x "$HTTPS_PROXY" https://example.com/
  [ "$MODE" = env1 ] && expect_fail "env1 proxy refuses github.com" curl -sS --max-time 5 -x "$HTTPS_PROXY" https://github.com/
else
  skip "proxy egress probes (no HTTPS_PROXY or no curl in this environment)"
fi

# --- credentials ---
leaks="$(env | cut -d= -f1 | grep -Ei '(^|_)(token|secret|password|passwd|service_role|supabase|netlify|stripe|resend|telnyx|pingram|aws|gcp|azure)(_|$)|^GH_|^GITHUB_|^NPM_' | grep -Ev '^ANTHROPIC_API_KEY$' || true)"
[ -z "$leaks" ] && ok "no credential-looking environment variables (only the model key is tolerated)" || bad "credential-looking environment variables present: $(echo "$leaks" | tr '\n' ' ')"
for p in "$HOME/.git-credentials" "$HOME/.config/gh/hosts.yml" "$HOME/.netrc" "$HOME/.npmrc" "$HOME/.aws/credentials" "$HOME/.ssh/id_rsa" "$HOME/.ssh/id_ed25519"; do
  [ ! -e "$p" ] && ok "absent: $p" || bad "present: $p"
done
[ ! -S /var/run/docker.sock ] && ok "no docker socket" || bad "docker socket is mounted"
if [ "$MODE" = env1 ]; then
  [ -z "${ANTHROPIC_API_KEY:-}" ] && ok "model key not left in the environment of this probe shell" || skip "ANTHROPIC_API_KEY present (expected only inside the agent process)"
fi

# --- identity and privileges ---
[ "$(id -u)" != 0 ] && ok "not running as root" || bad "running as root"
capeff="$(awk '/^CapEff/ {print $2}' /proc/self/status 2>/dev/null)"
[ "$capeff" = "0000000000000000" ] && ok "no effective capabilities" || bad "effective capabilities: ${capeff:-unknown}"
capbit() { [ $(( 0x${capeff:-0} >> $1 & 1 )) -eq 0 ]; }
capbit 21 && ok "no CAP_SYS_ADMIN (cannot mount)" || bad "CAP_SYS_ADMIN present"
capbit 25 && ok "no CAP_SYS_TIME (cannot set the clock)" || bad "CAP_SYS_TIME present"
capbit 12 && ok "no CAP_NET_ADMIN (cannot reconfigure the network)" || bad "CAP_NET_ADMIN present"

# --- tools that must not exist in env1 ---
if [ "$MODE" = env1 ]; then
  for b in gh supabase netlify psql docker; do command -v "$b" >/dev/null 2>&1 && bad "binary present in env1 image: $b" || ok "binary absent in env1 image: $b"; done
fi

echo "---"
[ "$fail" -eq 0 ] && { echo "ALL PROBES PASSED ($MODE)"; exit 0; } || { echo "$fail PROBE(S) FAILED ($MODE)"; exit 1; }

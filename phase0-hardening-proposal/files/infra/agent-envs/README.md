# Agent environments (review-only until the owner adopts them)

Security comes from what each environment CAN reach, not from what the agent is told or what a hook scans.

| | Env 1 analysis | Env 2 development | Env 3 privileged |
|---|---|---|---|
| Repo | read-only snapshot (`git archive`, no `.git`) | writable throwaway clone | GitHub itself |
| Shell | **none** (tools: Read, Grep, Glob) | yes, inside the container | humans + approved workflows |
| Network | model API only, through an allowlist proxy | model API, `github.com`, `api.github.com`, npm registry | n/a |
| Git/GitHub credential | **none** | short-lived App token, one repo, no `workflows`/admin | owner's own login |
| Supabase | none (reads arrive as files) | none (local Postgres for SQL proofs) | owner / merge-driven deploy |
| Output | stdout JSON captured by the host | pushes `agent/<run>` + a DRAFT PR | n/a |

Files: `env1-readonly/` (compose, squid, launcher, Bash-less agents, managed settings), `env2-dev/` (compose, squid, token broker,
managed settings), `selftest/isolation-selftest.sh` (run INSIDE the environment; proves the boundary rather than trusting settings).

Status: **UNTESTED against a live container runtime.** The structure is asserted by `src/lib/__tests__/agent/hardeningConfig.test.js`
and the self-test logic was exercised in a Linux namespace sandbox (see PLAN.md section 7). `REPLACE_*` markers (image digests) must be
filled in before use; the images are not built by this proposal. Launchers delete nothing: the caller creates the snapshot directory and
removes it when finished.

`managed-settings.json` goes to `/etc/claude-code/managed-settings.json` (highest-precedence settings tier on Linux). Treat it as defence
in depth: the boundary is the container (no shell binary in the tool list, read-only mounts, internal network, no credentials), and the
self-test must pass whether or not a settings key is honoured.

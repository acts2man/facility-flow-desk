# Autonomous developer V1

An AI coding agent that can investigate a task, write code, run tests, repair failures and hand back a **verified patch**. It cannot publish, merge, deploy or touch production. A human does the last step.

```
 task.json ─► launcher ─► [ sandbox container ] ─► out/changes.patch ─► publisher ─► DRAFT PR ─► you review & merge
              (host)       no credentials,           (untrusted)        (host, your     (nothing deploys
                           egress only to the        3 repair cycles     credentials,    until you merge)
                           model API                 max                 re-verifies)
```

## What each part guarantees

| Part | Guarantee | Enforced by |
|---|---|---|
| Sandbox | Non-root (uid 10001), read-only root, all capabilities dropped, no-new-privileges, pid/memory/cpu limits, no Docker socket, no host mounts except `/out` and the task file (read-only) | `scripts/agent/lib/dockerArgs.mjs` (`assertHardened` refuses any other argv) |
| Network | Agent sits on a per-run `--internal` Docker network. Its only way out is the proxy, which allows `api.anthropic.com:443` and nothing else (no GitHub, Supabase, private or metadata addresses) | `infra/agent/proxy/allowlist-proxy.mjs`; self-test proves it before every run |
| Credentials | The agent gets one spend-capped model key. No GitHub, Supabase, Netlify or cron secrets exist in the image, environment or snapshot | Snapshot secret scan, environment self-test |
| Source | Tracked files of one commit (`git archive`), re-committed as a single local commit with no remote. No `.env`, no history | `scripts/agent/lib/snapshot.mjs` |
| Scope | A patch is accepted only if every file is in the task's allow-list **and** outside the protected list (billing, payments, payroll, migrations, permissions, workflows, config, secrets, the agent's own tooling) **and** is a plain text add/modify. No deletes, symlinks, submodules, mode changes, binaries, odd names. Capped files and lines. Secrets and forbidden code in added lines are rejected | `infra/agent/lib/policy.mjs`, run in the sandbox (feedback) and again by the publisher (the verdict that counts) |
| Verification | The publisher re-runs the task's tests and the build in a fresh `--network none` container with no key | `scripts/agent/lib/publisher.mjs` |
| Approval | Publisher opens a **draft** PR only. No auto-merge, no deploy, no production DB access anywhere in the chain | By construction; you merge |

Everything fails closed: no Docker, no image, no key, failed self-test, invalid task, a secret in the snapshot, an unapplyable patch or failed re-verification all stop the run. There is no "run without the sandbox" option.

## What GitHub Free cannot do (so it is done outside GitHub)

No branch protection, rulesets or required reviews on a private personal repo. So the agent has no GitHub credential at all, and the publisher runs on **your** machine with **your** credential, pushing only `agent/<task-id>` and refusing to overwrite an existing branch. Merging stays a manual click. Optional extra brake: turn Netlify auto-publish off.

## One-time setup (the minimum)

1. Docker running on your machine, plus `git`, `node` 22 and `gh` (logged in as you).
2. A **new spend-capped** Anthropic API key made only for this agent. `export ANTHROPIC_API_KEY=...` in the shell that runs the agent. Never commit it.
3. Merge this PR (the publisher refuses to publish with tooling that differs from `origin/main`), then `git fetch origin && git checkout main && git pull`.
4. `node scripts/agent/build-image.mjs`

## Run a task

```bash
node scripts/agent/run-agent.mjs docs/agent/tasks/transportation-rides-csv-export.task.json
```

It builds the network and proxy, runs the security self-test (refuses to continue if any check fails), snapshots `origin/main`, runs the agent, and prints a run directory.

```bash
node scripts/agent/publish.mjs <run-dir> docs/agent/tasks/transportation-rides-csv-export.task.json
```

Dry run: judges the patch, verifies it in a no-network container, writes `<run-dir>/pr-body.md`. Read it, then:

```bash
node scripts/agent/publish.mjs <run-dir> docs/agent/tasks/transportation-rides-csv-export.task.json --publish
```

## Writing a task

See `infra/agent/lib/task.mjs`. A task names the goal, the proof of done, the **few files** it may change (`allowed_paths`, at least two literal directories before any `**`), extra forbidden code patterns, and the allowed commands (`npx vitest run [file]`, `npm test`, `npm run build`, `node scripts/lint-*.mjs`; no shell). Unknown keys are refused. The protected list is not overridable by a task.

## Protected paths (never changeable by the agent)

`.github/`, `.claude/`, `infra/`, `scripts/`, `docs/agent/`, `supabase/`, `db/`, `base44/`, `src/api/`, `src/integrations/`, access-control and client-config libs, payments / payout / payroll / invoice / 1099 / transport-payout code and pages, operating docs, package and lock files, build and deploy config, env files, `*.sql`, keys, `node_modules`, `dist`, and any file whose name contains billing, payment, payout, invoice, payroll, 1099, credential, secret, password, token, ledger, migration or permission. Edit `HARD_DENY_GLOBS` in `infra/agent/lib/policy.mjs` through a normal reviewed PR.

## Tests

`npx vitest run src/lib/__tests__/agentV1` covers the task format, patch policy (incl. real git repos with 3,100 files, newline names, symlinks, modes, binaries, deletes, renames), secret scan (incl. this repo's own tree), docker argv hardening (every forbidden flag is a failing mutation), the proxy, the repair loop (with a stub model), the publisher pipeline and the launcher's fail-closed behaviour.

## Not verified without a real Docker daemon

The tests prove the argv, policy, proxy logic and pipeline. They cannot prove that Docker enforces them. Run `node scripts/agent/run-agent.mjs ...` once: its built-in self-test checks capabilities, no-new-privileges, read-only root, env, absent socket/credential files, no direct internet, and proxy allow/deny **inside the real container**, and stops if any fails. Until that has passed on your machine, treat container isolation as **UNVERIFIED**.

## Known limits / follow-ups

- Base image is pinned by tag, not digest. Pin a digest after the first successful build.
- The real Claude CLI invocation (flags for CLI 2.1.318) is exercised only against a stub here; the first real run is the proof.
- Self-test reads `/proc` and probes the network from inside the agent image; it does not prove the host kernel/Docker configuration beyond that.
- The `docs/` and `README` are not required reading for the agent; it sees only the snapshot and its task.

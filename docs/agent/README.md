# Autonomous developer V1

An AI coding agent that can **investigate** a request, **implement** a feature or **fix a bug**, run tests, repair failures and hand back a **verified patch**. It cannot publish, merge, deploy or touch production. A human does the last step.

```
 task.json
   │
   ▼  1  node scripts/agent/investigate.mjs        READ-ONLY sandbox: searches the CRM (architecture index + docs), reports
   │       → investigation.md / .json              affected files, DB objects, permission gates, dependents, tests, plan
   │       (protected file needed? → STOP: elevated human review, no agent run)
   ▼  2  you read investigation.md, approve/narrow the task
   ▼  3  node scripts/agent/run-agent.mjs ... --investigation <...>/investigation.json
   │       FEATURE: implement + new tests + repair loop (≤3 cycles)
   │       BUGFIX : write failing regression test (RED) → fix → GREEN → regression checks
   ▼  4  node scripts/agent/publish.mjs <run-dir> <task.json> [--publish]     (your machine, your credentials)
           re-judges the resulting tree, re-verifies in fresh no-network containers, opens a DRAFT PR
   ▼  5  you review and merge. Nothing deploys until you do.
```

## What each part guarantees

| Part | Guarantee | Enforced by |
|---|---|---|
| Sandbox | Non-root (uid 10001), read-only root, all capabilities dropped, no-new-privileges, pid/memory/cpu limits, no swap, no Docker socket, no host mounts except the named task files (read-only). `docker run` argv is checked by an **allowlist parser**: unknown flag, mount, env or entrypoint = refused | `scripts/agent/lib/dockerArgs.mjs` |
| Network | Agent is on a per-run `--internal` Docker network. Its only peer is the **model gateway**. Self-test proves: no direct internet, public DNS names do not resolve, the network gateway / Docker host address accepts no connections | `infra/agent/selftest.mjs`, run inside the real container before every task |
| **Model key** | The real key exists **only in the gateway container**. The sandbox holds a placeholder and `ANTHROPIC_BASE_URL`. The gateway accepts only `POST /v1/messages[/count_tokens]`, drops client credentials, injects the key, caps requests. Outputs are also scanned for the key (plain, hex, base64, reversed, split) | `infra/agent/proxy/model-gateway.mjs`, `secretValue.mjs` |
| Source | Tracked files of one commit (`git archive`), re-committed as a single local commit with no remote. Secret scan first | `scripts/agent/lib/snapshot.mjs` |
| Output | No writable output mount. The container prints one framed line; the **host** decodes it, accepts only named files with size caps, and writes them itself (mode 0600, run dir 0700) | `infra/agent/lib/frame.mjs` |
| Scope | Every changed path must match the task's allow-list AND be outside the protected areas AND be a plain text add/modify. See "Protected areas". Judged from git objects, by the same code in the sandbox (feedback) and in the publisher (verdict) | `infra/agent/lib/{policy,testPolicy,judge}.mjs` |
| Tests | New tests are required. Existing tests may be edited only if the task names them in `modifiable_tests`, and only strengthened (no fewer assertions/cases, no skip/only/todo/mock added, ≤10 lines deleted). Guard tests are never touched | `infra/agent/lib/testPolicy.mjs` |
| Verification isolation | In a verification container the **runner is root with exactly SETUID+SETGID+KILL** and starts *every* piece of agent-authored code as **uid 10002**. Before the first test it checks its own privileges and runs a probe as that user: the test user must be unable to signal, read the memory/environment/descriptors of, or write to the runner, the verifier code (`/opt/agent`), the task file or the dependencies (`/opt/deps`, read-only, root-owned). The runner's stdout is unreachable to the test user. Any doubt = nothing runs | `infra/agent/lib/verifyRunner.mjs`, `isolationProbe.mjs` |
| Proof the required tests ran | A trusted vitest reporter (in the read-only image, given a nonce on fd 3 that the forked test processes do not inherit; it does sit in the vitest main process, which runs as the same user as the test processes (residual risk below)) emits per-case results. The runner judges them against what the test file *declares*: every declared case ran and **passed**, none skipped/todo/hidden by `.only`, the exact required file. Bug fixes: the regression test must **fail on the original code with an `AssertionError` whose message contains the task's `expected_failure` text** (import/type/setup errors and unrelated failures are refused), and the same cases must **pass on the fix** (cross-checked on the host between two containers). Reporter lines printed by test code, assertion counts, file existence and unrelated green suites prove nothing | `infra/agent/vitest-reporter.mjs`, `lib/evidence.mjs` |
| Verification steps | One step per **fresh** container (`--network none`, no key, no output mount): `verify-required` (or `verify-red` then `verify-green`), then `verify` (the task's commands). A step passes only with exit code 0 **and** a verdict line carrying that step's random nonce, `ok:true`, and the right mode | `scripts/agent/lib/publisher.mjs` |
| Verification tree | The extracted candidate tree is turned into a **one-commit git repository** (as the unprivileged test user, hooks/fsmonitor/global config off) before `node_modules` is linked in: the repository's own tests need a checkout, exactly as in CI and in the agent's sandbox. Infrastructure tests that need a "before the change" snapshot build their own fixture and never read the surrounding checkout, so files the task legitimately creates cannot break them. A genuinely failing application test still fails the run and blocks publication. |
| PR text | Built from host-computed facts only. Agent text is quoted in an untrusted, fenced, neutralised block | `scripts/agent/lib/prBody.mjs` |
| Publication | What is pushed is the **verified tree object** (`commit-tree`), re-judged from git objects right before the push. Branch `agent/<id>`, never overwritten, DRAFT PR | `publisher.mjs: publish()` |
| Cleanup | Launcher **and publisher** register every container, worktree and temp path **before** creating it and remove them on success, failure, per-step timeout, a hard overall deadline, SIGINT/SIGTERM/SIGHUP and uncaught errors. Docker runs are async so signals are handled while they run. Containers carry the label `care-hub-agent=1` and an in-container deadline; after a crash that code cannot survive (`kill -9`, power loss) run `node scripts/agent/cleanup.mjs --yes` | `launcher.mjs`, `resources.mjs`, `publisher.mjs`, `cleanup.mjs`, `main.mjs` |
| Approval | No auto-merge, no deploy, no production DB access anywhere in the chain | By construction; you merge |

Everything fails closed: no Docker, no image, no key, failed self-test, invalid task, a secret in the snapshot, a missing/stale/elevated investigation, an unapplyable patch, a failed re-verification: all stop the run. There is no "run without the sandbox" option.

## GitHub Free

No branch protection or required reviews on a private personal repo. So the agent has no GitHub credential at all; the publisher runs on **your** machine with **your** `git`/`gh` login, pushing only `agent/<task-id>` and opening a draft PR (if drafts are unavailable on your plan, `gh pr create --draft` fails closed). Merging stays a manual click. Optional extra brake: turn Netlify auto-publish off.

**Hosted pilot (no local Docker):** see `docs/agent/HOSTED_PILOT.md` (GitHub Codespaces: investigation, then separate hosted implementation and confirmed publication).

**From the CRM:** `docs/agent/CRM_WORKER.md`. The AI Developer page (`/ai-developer`) queues jobs; `scripts/agent/crm-worker.mjs`, started by you in a Codespace on `main`, runs this same harness on them. You approve the plan (bound to the task hash) and the verified change (bound to the git tree) in the CRM, and it opens a DRAFT PR.

## Environment and accounts needed

* A machine (Linux or macOS) with **Docker Engine/Desktop running**, a few GB of RAM free (6 GB per container) and ~10 GB disk; `git`, **Node 22**, and the **GitHub CLI `gh`** logged in as the repo owner (`gh auth status`).
* **Anthropic API account** with a **new API key dedicated to this agent and a low monthly spend limit** (console: create a workspace/key with a limit). Exported only in the shell that runs `investigate.mjs` / `run-agent.mjs`; it is handed to the gateway container only.
* Network: outbound access from that machine to `registry.npmjs.org`, `github.com` and `api.anthropic.com` (image build and publishing). The sandboxes themselves have none.
* No other account or secret. The agent and verification containers get **no** GitHub, Supabase, Netlify or cron credentials.

## One-time setup (the minimum)

1. Docker running, plus `git`, `node` 22 and `gh` (logged in as you).
2. A **new spend-capped** Anthropic API key made only for this agent: `export ANTHROPIC_API_KEY=...` in the shell that runs the scripts. It is given only to the gateway container.
3. Merge this PR (the publisher refuses to publish with tooling that differs from `origin/main`), then `git fetch origin && git checkout main && git pull`.
4. `node scripts/agent/build-image.mjs`

## Task types

* **FEATURE** (`"type": "feature"`, default): investigate → implement within `allowed_paths` → new tests → repair → verify.
* **BUGFIX** (`"type": "bugfix"`, needs `"regression_test": "<new test path>"` inside `allowed_paths`): investigate (must state a probable cause) → phase 1 the agent may only add the regression test, which must fail with a real assertion → phase 2 fix → the same test must pass → regression checks. The publisher repeats red (base + test only) and green (fixed tree) in separate containers.

```json
{ "schema_version": 1, "id": "fix-example", "type": "bugfix", "title": "...", "goal": "what is wrong, how to see it, what correct looks like", "proven_when": "...",
  "allowed_paths": ["src/lib/exampleModel.js", "src/lib/__tests__/exampleModelBug.test.js"], "regression_test": "src/lib/__tests__/exampleModelBug.test.js",
  "expected_failure": "expected 'null' to be ''",   // text the failing assertion message must contain: the defect, not just any failure
  "modifiable_tests": [], "test_commands": ["npx vitest run src/lib/__tests__/exampleModelBug.test.js"] }
```

**Forbidden content.** `forbidden_added_patterns` (regular expressions) apply to every added line of every changed file. `forbidden_added_patterns_source_only` apply to **non-test files only** (a test file is `*.test.*` / `*.spec.*`; a helper that merely sits in a `__tests__` folder gets no exemption). Use the second list for names that the shipped source must never contain but that the TEST has to be able to write in order to prove they are excluded, e.g. money fields in a data export: the source builds its columns from an explicit allowlist and never names `ride_total`, while the test names `ride_total` to assert it is absent. Patterns that protect the data layer, network and clock (`supabase`, `.from(`, `fetch(` ...) belong in the first list and are never relaxed for tests.

Every task names `required_tests` (1-3 NEW `*.test.*` files inside `allowed_paths`; a bug fix defaults to its regression test). The publisher must see each of them run and pass. `require_investigation` defaults to **true**. Implementation then needs a **fresh** (same commit), **ready** (no protected file needed) investigation of the same task and type, and the task may only **narrow** what it proposed. Wildcards in `allowed_paths` are allowed only in the file name or as a trailing `/**` under three literal directories, and never over a protected area.

## Protected areas (never changeable through this workflow)

A change is refused if the path is in the hard list (`.github`, `infra`, `scripts`, `supabase`, `src/api`, config and lock files, env files, `*.sql`/keys, operating docs...), **or** any directory segment is one of billing, finance, collections, bedlease, loans, payroll, payments, payouts, hostedpay, security, admin, adminPersonnel, lawsuits, licensing, permits, insurancecheck, accounting, vendor, qb, ivr, budget, timesheets, workforce, transactions, system, communications, auth, contexts, migrations, functions, **or** the file name contains billing, payment, payout, invoice, payroll, 1099, credential, secret, password, token, ledger, migration, permission, auth, access, guard, role, route, session, policy, supabase, stripe, cron, finance, collection, bedlease, loan, mastercare, statement..., **or** it is a guard test. Matching is case-insensitive. If an investigation finds such a file must change, the report says `needs_elevated_review` and the implementation stage refuses to run: a person decides. Edit the lists in `infra/agent/lib/policy.mjs` through a normal reviewed PR.

## Understanding the CRM: the architecture index

* **Computed, never stale for a run.** At the start of every run the sandbox builds an index of the snapshot: modules, imports and reverse imports, exports, database objects (`entity:`, `rpc:`, `table-or-bucket:`), permission gates (`can*`, `is*Access`), routes, tests that cover each module, docs and headings, protection verdict per file.
* **Curated domain map** `docs/agent/context/domains.json`: domain → path globs, description, docs, tables, protected flag.
* **Drift is detected, not hoped away.** `node scripts/agent/arch-index.mjs --check` (and a test in the suite) fails on dead globs, missing docs, or any source file that belongs to no domain, so a new area added without a domain breaks the build until someone describes it. Inside a run, `arch.mjs stale` compares the working tree to the index and `arch.mjs reindex` rebuilds it. Investigation reports record the commit and are rejected at implementation time if it differs.
* The investigator uses it through `node /opt/agent/tools/arch.mjs search|file|deps|tests|protected|stale|reindex`, plus Read/Grep. The harness recomputes facts (protection, dependents, tests) itself and never trusts the model's version. The index is a candidate finder (regex static analysis), not proof: dynamic imports and string-built table names are invisible to it.

## Run it

```bash
node scripts/agent/investigate.mjs docs/agent/tasks/transportation-rides-csv-export.task.json
```
```bash
node scripts/agent/run-agent.mjs docs/agent/tasks/transportation-rides-csv-export.task.json --investigation <run-dir>/investigation.json
```
```bash
node scripts/agent/publish.mjs <run-dir> docs/agent/tasks/transportation-rides-csv-export.task.json
```

The last command is a dry run (judge + fresh-container verification + `pr-body.md`). Add `--publish` to push `agent/<id>` and open the draft PR.

## Tests

`npx vitest run src/lib/__tests__/agentV1` (adversarial regression tests for every control above: protected paths, test weakening, forged verification, PR-body injection, cleanup and signals, docker argv mutations, gateway, key-leak variants, output frame, index staleness, investigation validation, bug-fix red/green, tamper-after-verify).

## Runtime validation (hosted, credential-free)

`.github/workflows/agent-runtime-test.yml` runs on every PR that touches the agent (and manually): a disposable GitHub-hosted Ubuntu runner builds the image from the exact PR head commit and runs the REAL containers, then reports PASS/FAIL per boundary (`scripts/agent/runtime-test.mjs`, report uploaded as an artifact and in the job summary). It has `contents: read` only, no secrets, no persisted token, never mounts the Docker socket into a test container, uses a dummy gateway key and makes no model request. First hosted run found and fixed: the per-run bridge gave the host an address (`172.18.0.1`) on which the runner's sshd answered (fixed with `inhibit_ipv4`), and Docker 28's init mount. Last result: all boundaries PASS (image build, process privileges, filesystem, network, DNS, gateway, secrets, runner/test-user separation, resource limits, cleanup).

Still not proven by it: a real model run through the gateway, the Claude CLI honouring `ANTHROPIC_BASE_URL`, a full vitest + `npm run build` inside the 6 GB sandbox, and behaviour on the owner's own Docker (Desktop/VM differences).

## NOT verified without a real Docker daemon (UNVERIFIED until run on your machine)

Unit tests prove the argv, policy, gateway logic, publisher pipeline and loop. They cannot prove Docker enforces them. The first `investigate.mjs` run performs the real in-container self-test (capabilities, seccomp, no-new-privileges, read-only root, mounts, env, no direct internet, DNS exfiltration, gateway address probe, gateway behaviour) and stops if any check fails. Also unproven until a real run: the Claude CLI honouring `ANTHROPIC_BASE_URL` with the placeholder key and not hanging on blocked endpoints; the 6 GB memory budget for a full vitest + build inside the sandbox; the Dockerfile build.

## Review findings addressed after the independent diff review

Nested `.gitattributes`/`.gitignore`/`.npmrc` denied everywhere and the verification archive must list exactly the tree's files; red/green need exit code + reporter; inspector signal disabled; the gateway parses request bodies and refuses MCP servers, server-side tools (web/code/computer), dangerous betas and non-Claude models, prefers IPv4, and exits on its own after 4 hours; more protected money/access/shell code (token-based name rules, prefix directory rules, App/Layout/nav/ViewAs/MFA/public); wildcards need three literal directory levels; an added test must contain a test case with an assertion; assertion counts ignore comments and bare `expect()`; `/sbin/docker-init` mount tolerated; cross-references neutralised; tooling-equals-main check runs before verification when publishing; launcher signal handlers install before any Docker call; default snapshot ref is fetched first.

Since then (final hardening): tests run as a separate user from the verification runner (finding 1); required tests are proven by trusted reporter evidence, with red-for-the-expected-defect and green for bug fixes (finding 2); the publisher registers and releases everything it creates, handles signals and deadlines, and ships `cleanup.mjs` (finding 3).

Still open (documented, not fixed): the image's task validator and the host's can drift (rebuild the image after merging tooling changes); the evidence reporter lives in the test user's vitest process (see residual risks); nothing here has been run inside Docker.

## Residual risks (accepted, documented)

* Agent-written test code runs inside the verification container as the same user and PID namespace as the step runner. A determined malicious test could try to interfere with that step (the independent review described signalling the runner). Mitigations: `--disable-sigusr1` for every test process, fresh container per step, red/green need BOTH the process exit code and the reporter to agree, no network/key/output mount, the archive is checked to contain exactly the tree's files, the full existing suite runs in the same step, and a human reads the diff. Running tests under a different uid from the runner is the next hardening step. It is NOT done. **Read the whole diff before running an agent PR's tests locally.**
* Kernel/Docker escape vulnerabilities are out of scope (no gVisor/microVM).
* Source and `CLAUDE.md` (including staff names) are sent to the Anthropic API during runs. Confirm that is acceptable.
* The base image is pinned by tag, not digest.

- [CLAUDE_CODE_SCHEDULED_TASK.md](CLAUDE_CODE_SCHEDULED_TASK.md) - CRM → GitHub → Claude Code cloud scheduled task workflow (setup, prompt, terms questions).
- [ANTHROPIC_API_AUDIT.md](ANTHROPIC_API_AUDIT.md) - every Anthropic API consumer and how to stop spend.

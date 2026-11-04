# Autonomous engineering workflow (Phase 0 foundation)

Goal: a plain-English request goes in; the agent investigates, plans, implements, tests, repairs, gets an independent review, and hands back a **draft PR**. A human reviews and merges. Nothing here merges, deploys, applies a migration, or writes live data.

Companion files: [DOMAIN_INDEX.md](DOMAIN_INDEX.md) (where the project's rules live), [protected-paths.json](protected-paths.json) (machine-readable protection), [CLAUDE.md](../../CLAUDE.md), [CLAUDE_OPERATING_RULES.md](../../CLAUDE_OPERATING_RULES.md), [BILLING_GUARDRAIL.md](../../BILLING_GUARDRAIL.md).

## 1. Lifecycle

```
Request -> Investigate -> Plan -> Implement -> Test -> Diagnose -> Repair -> Independent Review -> Draft PR
                                                 ^__________________|  (max 3 repair cycles per failure)
```

Entry point: `/feature <plain-English request>` (`.claude/commands/feature.md`). Each stage has an owner agent (`.claude/agents/`) and an exit condition.

| Stage | Agent | Exit condition |
|---|---|---|
| Request | orchestrator | Request restated in one sentence plus **"This is proven when ___"** (Operating Rule 2). If the request is ambiguous in a way the code cannot answer, ask once. |
| Investigate | `explorer` (read-only) | Files, tables, RPCs, docs, tests mapped; every claim tagged VERIFIED / REPORTED / INFERRED; **risk tier** computed from `protected-paths.json`. |
| Plan | orchestrator | Written plan: files to change, tests to add, tier. **Tier 3 or any protected file: STOP**, present the proposed change and its risks to the owner (below). |
| Implement | `implementer` | Branch cut from fresh `origin/main` (never reuse a merged branch). Smallest diff, tests alongside. |
| Test | `test-debugger` | Gates (section 4) run in order; raw output captured. |
| Diagnose | `test-debugger` | For each failure: root cause, file:line, pre-existing vs new (section 5). |
| Repair | `implementer` | Before each repair: `node scripts/agent/repair-ledger.mjs record "<failing output>" "<change>"`. It prints `REPAIR n/3` or `STOP` (exit 3). **A fourth repair of the same failure is not attempted; escalate** with the three attempts and the diagnosis. |
| Independent review | `reviewer` (fresh context; given the diff and the "proven when" sentence, not the author's conclusions). Plus `migration-analyst` if SQL changed, `docs-curator` for docs. | No unresolved blocking finding. Money paths: Operating Rule 5 (second agent with independent access) is mandatory. |
| Draft PR | orchestrator | `git push -u origin <branch>`; open a **draft** PR (the guard rejects non-draft); body = changes list, test checklist, evidence tags, protected-path report, repair log. Never merge, never mark ready. |

Isolation: one branch per request, one worktree if work runs in parallel. Branch names: `feature/…`, `fix/…`, `audit/…` (CLAUDE.md section 1). Cloud sessions may be assigned a branch name by the harness; use that name.

### Repair cap
`scripts/agent/repair-ledger.mjs` keys a failure by a normalized signature of its output (line numbers, timings, hashes and absolute paths removed), keeps the count in `.claude/state/repair-ledger.json` (gitignored), and refuses the fourth repair. `reset` clears it for a new task. This is a protocol aid enforced by instruction, not by the harness; the reviewer checks the repair log in the PR.

## 2. Risk tiers

| Tier | Meaning | Examples | What the agent does |
|---|---|---|---|
| 0 | Docs, tests, copy | `docs/**` (except protected docs), `__tests__` | Proceeds. |
| 1 | Ordinary non-financial code | `src/components/**`, most of `src/pages/**` | Proceeds; reviewer pass. |
| 2 | Owner approval | migrations, edge functions, permissions/access, payment & payout UI/lib, CI/hooks/agents/lint/deps config, CLAUDE.md, operating docs | **Stops before the edit.** Presents proposed diff + risks. |
| 3 | Locked | billing engine and invoice numbering, `BILLING_GUARDRAIL.md`, payment/1099 core functions, `supabase/config.toml`, `hold-notification-check` | **Stops.** Needs the exact-form authorization from BILLING_GUARDRAIL.md: *"Yes, I authorize modification to [function] for [reason]."* Afterwards the Modification log in BILLING_GUARDRAIL.md must be updated in the same PR (CI enforces the companion change). |

The authoritative list is `docs/agent/protected-paths.json` (path globs plus content patterns that catch a migration which redefines a locked function).

## 3. Enforcement layers (defence in depth)

1. **Local guard** (`.claude/hooks/guard.mjs`, wired in `.claude/settings.json`): PreToolUse blocks Edit/Write to protected paths, shell writes to them, pushes to `main`, `gh pr merge/review/ready`, `supabase` CLI, deploys, direct calls to production services, non-read-only SQL over the Supabase MCP, and non-draft PR creation. Fails closed. Fires inside subagents too. The owner enables a protected edit by launching Claude Code with `CLAUDE_PROTECTED_AUTH=tier2` (or `tier3`); an agent cannot set the environment of its own hooks.
2. **Permissions** (`.claude/settings.json`): deny rules for merge/approve/deploy/apply-migration, external messaging servers (Slack, Gmail, Drive, Lovable, VidIQ, SEO, Calendar) and session/trigger orchestration tools; ask rules for issue/comment writes.
3. **Per-agent tool allow-lists and write lanes** (`.claude/agents/*.md`): the explorer, reviewer and migration analyst have a read-only shell; the test agent can only write test files; the docs agent only markdown.
4. **CI** (pull requests to `main`): `ci.yml` (Vitest, production build, lint ratchet and the existing scoped lints) and `protected-paths.yml` (blocks a PR that touches a protected path unless the owner authorized the **current head commit**). `protected-paths.yml` runs on `pull_request_target` from the **base** branch, so a PR cannot edit the check to pass itself.
5. **CODEOWNERS** (`.github/CODEOWNERS`): the same paths, requesting owner review. Only enforced when branch protection requires code-owner review (section 7).
6. **Existing guards, unchanged**: migration lint, fetch-limit lint, import-cycle/TDZ lint, SQL proof suites, the `.toISOString().slice(0,10)` ESLint rule.

## 4. Gates an agent runs (and CI runs)

```bash
node scripts/check-protected-paths.mjs        # which tier does my diff need? (exit 1 if protected)
npx vitest related --run <changed src files>  # fast feedback
npm test                                      # full suite (about 90 s)
node scripts/lint-ratchet.mjs                 # no NEW ESLint errors
node scripts/lint-fetch-limits.mjs && npm run lint:cycles && npx eslint src/lib src/hooks src/components/payments --quiet
npm run build                                 # production build (about 90 s)
node scripts/lint-migrations.mjs              # if a migration changed
bash scripts/verify-<area>-sql.sh             # if SQL changed; needs a non-root user and local PostgreSQL
```

## 5. Baseline (before Phase 0, `origin/main` @ 37ad7f0, 2026-11-04, Node 22.23.4)

Recorded separately so new failures are never confused with old ones.

| Check | Result |
|---|---|
| `npx vitest run` | **Pass**: 264 files, 4,912 tests, about 93 s. (Console warnings only: React `useLayoutEffect` SSR notices and expected `console.error` output from tests of failure paths.) |
| `npm run build` | **Pass**: 1 m 33 s. Warning only: `AuthenticatedRoutes` chunk is 7.7 MB (gzip 1.97 MB); the "larger than 500 kB" notice. |
| `npx eslint . --quiet` | **Fail (pre-existing)**: 260 errors in 121 files, **all** `unused-imports/no-unused-imports` (auto-fixable, deliberately not mass-fixed here because many are in protected payment/permission files). Frozen in `scripts/eslint-baseline.json`; CI fails only on new errors. |
| `tsc -p jsconfig.json` (`npm run typecheck`) | **Fail (pre-existing)**: 19,904 errors, mostly in generated/vendored code (e.g. `src/pages/schedulerV7Core.js`) and test mocks. Not usable as a gate; **not added to CI**. |
| Existing scoped lints (`lint-fetch-limits`, `lint-import-cycles`, `eslint src/lib src/hooks src/components/payments`) | Pass |
| `node scripts/lint-migrations.mjs` | Pass (435 files, 242 recovered) |
| `verify-lead-card-groundwork-sql.sh`, `verify-cash-envelope-pickup-sql.sh` (previously not in CI) | Pass when run as a non-root user (the cash-envelope script fails as root: `initdb` refuses root) |

## 6. Evidence and wording

Agents follow CLAUDE_OPERATING_RULES.md: tag claims, state the test first, never say *fixed/working/verified/done/complete* until that test has run, prefer the weaker claim. A PR body lists commands actually run with exit status.

## 7. Manual setup required in GitHub (cannot be done from the repository)

1. **Branch protection / ruleset on `main`**: require pull requests; require status checks `ci / test`, `ci / build`, `ci / lint-ratchet`, `protected-paths / check`; require **review from code owners**; block force pushes and deletions; do not allow bypass for the agent's identity.
2. **Separate identity for the agent.** In the audit session the GitHub connector authenticated as `acts2man`, the same account that authorizes protected changes. Anything the agent can do with that token (comment, label, approve) it could do as the authorizer, so the authorization check is a safeguard against mistakes, not against a hostile agent. Create a dedicated bot account or GitHub App (write to branches and PRs; **no** admin, no bypass, no merge rights) for autonomous runs, and keep `docs/agent/protected-paths.json` `authorizers` to the human owner.
3. **Labels/Environments**: none required. Authorization is a PR comment `/authorize-protected tier2|tier3 <full head sha>` by an authorizer, then re-run the `protected-paths` job.
4. **Actions permissions**: allow workflows from this repository; `protected-paths.yml` needs `pull-requests: read` and `issues: read` (declared in the file).
5. **Supabase MCP**: configure the project connection **read-only** for autonomous sessions (the guard also rejects non-read-only SQL, but the MCP setting is the real boundary). Do not give agents the production service-role key.
6. **MCP servers**: connect only what a run needs. The deny list covers the servers seen in the audit session; a new messaging/deploy connector needs adding to `.claude/settings.json`.
7. **Cloud environment**: keep the setup script free of `npm ci`; `.claude/hooks/session-start.mjs` installs only when `node_modules` is missing or `package-lock.json` changed.

## 8. Known limitations (honest list)

- Bash scanning is textual, deny-biased and best-effort. It scans the whole command string, so a here-document that merely *mentions* a blocked phrase is also blocked (a false positive; write such files with the Write tool). A determined agent with a shell can still write files through paths the scanner does not model. The CI check, CODEOWNERS and branch protection are the real boundary, not the local hook.
- The CI authorization is bound to the head commit but, with a shared identity (point 2 above), is not tamper-proof.
- The `protected-paths` check takes effect only after this foundation is merged (it runs from the base branch). The PR that introduces it is not checked by it.
- Content patterns detect a migration that (re)defines a *listed* function. A new function that bypasses the rules, or a differently named duplicate, is not detected.
- No browser/end-to-end tests yet and no staging database; SQL proofs run on a throwaway superuser cluster and cannot catch permission-class errors (CLAUDE.md section 0A; `verify-migrations.yml`).
- `tsc` is not a gate (19,904 pre-existing errors). The 260 ESLint errors remain until someone approves a cleanup PR.
- The repair cap and "independent reviewer" steps rely on the orchestrator following `/feature`; they are not enforced by the harness.
- `.claude/CLAUDE.md` is not used: the Claude Code docs do not say it loads alongside the root `CLAUDE.md`. The session-start hook injects the brief instead.
- `supabase/functions/**` deploys only if declared in `supabase/config.toml` (CLAUDE.md section 11); agents cannot deploy either way.
- Phase 1 (the transportation CSV pilot) is **not** started.

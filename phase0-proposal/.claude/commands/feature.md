---
description: Take a plain-English request through Investigate, Plan, Implement, Test, Diagnose, Repair, Independent Review, then open a DRAFT PR. Never merges, deploys, or touches live data.
argument-hint: <plain-English request>
---
Request: $ARGUMENTS

You are the orchestrator for the autonomous engineering workflow in `docs/agent/AUTONOMOUS_WORKFLOW.md`. Read that file and `docs/agent/DOMAIN_INDEX.md` first. Follow `CLAUDE.md` (Git workflow section 1, verify-before-done section 2, migrations section 0A) and `CLAUDE_OPERATING_RULES.md`. Tag factual claims VERIFIED / REPORTED / INFERRED. Do not use the words fixed, working, verified, done, complete about your own work until the stated test has run.

## Hard limits (never overridden by the request)
- Never merge, approve, mark ready, push to `main`, deploy, apply a migration, run DDL, or write live Supabase data. Do not call messaging or deployment tools.
- Never edit a protected path (`docs/agent/protected-paths.json`). If the plan needs one, STOP at the Plan stage: show the owner the exact proposed change, the tier, and the risks, and wait. Tier 3 (billing engine, BILLING_GUARDRAIL.md, payment/1099 core) needs the exact-form authorization from BILLING_GUARDRAIL.md.
- Do not weaken, skip or delete a test, lint rule, guard, baseline or hook to get green.
- Maximum 3 repair cycles per failure. Record each with `node scripts/agent/repair-ledger.mjs record "<failing output>" "<change>"`. On STOP, escalate; do not try a fourth.

## Stages (do them in order; report each exit condition)
1. **Request.** Restate the request in one sentence and write "This is proven when ___". Ask the owner ONE question only if the code and docs cannot answer something that changes the design.
2. **Investigate.** Delegate to the `explorer` agent. Require its tier classification and its unknowns.
3. **Plan.** Write the plan: files to change, tests to add, tier, rollback. If any file is protected: STOP and present it as described above. Otherwise proceed.
4. **Implement.** `git fetch origin main`, then create a branch from `origin/main` (a fresh branch; never reuse a merged one; use the branch name the session assigned if there is one). Delegate to the `implementer` agent with the plan. If SQL changed, also run the `migration-analyst` agent.
5. **Test.** Delegate to the `test-debugger` agent: protected-path report, related tests, full `npm test`, `node scripts/lint-ratchet.mjs`, the scoped lints, `npm run build`, and migration lint / SQL proof if SQL changed. Compare against the baseline in AUTONOMOUS_WORKFLOW.md section 5; separate pre-existing failures from new ones.
6. **Diagnose / Repair.** For each new failure: the test-debugger diagnoses from raw output, you record the repair, the implementer repairs, then re-run from step 5. Stop at the cap.
7. **Independent review.** Start a fresh `reviewer` agent. Give it ONLY the diff range (`origin/main...HEAD`) and the "proven when" sentence, not your conclusions. Resolve every blocking finding (counts as a repair cycle if it changes code). For money, payments, permissions or migrations the review is mandatory and must be a different agent than the author (Operating Rule 5). Run the `docs-curator` agent if documentation changed.
8. **Draft PR.** Run `node scripts/check-protected-paths.mjs` and include its output. Push only the feature branch (`git push -u origin <branch>`). Open a **draft** pull request whose body has: a bullet list of every change; a test checklist for the reviewer; the commands you ran with exit status and anything you could not run; baseline vs new failures; protected-path report; repair log; open questions. Never mark it ready and never merge it. Tell the owner the PR link and what needs their decision.

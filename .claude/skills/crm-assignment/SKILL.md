---
name: crm-assignment
description: Procedure for handling one approved CRM engineering assignment from a GitHub issue created by the CRM's GitHub App - validate, accept, investigate, report findings, ask questions, propose a plan, and (only when authorized and unprotected) implement and open a draft PR. Use whenever a care-hub issue is assigned.
---

# Handling a CRM engineering assignment

The scheduled task's prompt contains the gate (is this issue really for me?) and the hard rules. This skill is the working procedure after the gate passes. The comment formats below are machine-read by the CRM: reproduce the first line exactly.

## 1. Read the assignment
Mode, protected flag and reference are in the issue's last line: `<!-- care-hub:v1 ref=UUID seq=N mode=... protected=... body_sha256=... -->`. "Starting points" in the issue are hints, not limits. A follow-up issue contains the administrator's answers and the prior issue number: read that issue's comments first.

## 2. Investigate (every mode)
1. Restate the goal in one sentence.
2. Locate the code: `node scripts/agent/arch-index.mjs --search "<terms>"`, `rg`, and the domain's docs in `docs/agent/context/domains.json`.
3. Trace the behaviour end to end; check both layouts / both roles when UI differs by role (CLAUDE.md section 2).
4. Reproduce with an existing test or a small script if you can. Run `npx vitest run <file>` for related tests.
5. Check CLAUDE.md for rules the change could violate (billing, dates in Pacific time, facility names, etc.).

## 3. Report findings
Post one comment, first line exactly `<!-- care-hub:finding v1 ref=UUID -->`, then: What I found (with `path:line`), How I verified it, What I could not verify, Confidence. Keep it under 7000 characters. Add the label `care-hub:investigating` earlier (the prompt does) and nothing else here.

## 4. Questions
If you cannot choose safely, post a comment whose first line is exactly `<!-- care-hub:question v1 ref=UUID -->` with numbered, answerable questions (screen, record type, expected behaviour). Add `care-hub:needs-info` and stop.

## 5. Plan
Post a comment whose first line is exactly `<!-- care-hub:plan v1 ref=UUID -->`: Root cause or goal; Files to change (each with why); Tests to add or change (file + what they assert); Risks; What needs a human (protected files, data changes, migrations). Plans never include a migration you run, a data change, or a protected-file edit as something you will do - list them as "needs a person". Add `care-hub:plan-proposed` and stop. The administrator approves the exact plan text in the CRM; implementation arrives as a new issue.

## 6. Implement (only `mode=implement` and `protected=0`)
1. Verify the plan: its sha256 in the heading must equal the SHA-256 of the plan text printed under it (trimmed). Mismatch: ask a question and stop.
2. `git checkout -b claude/<short-slug>`; add `care-hub:in-progress`.
3. Make exactly the planned change. Add a test that fails without the change when it is a bug fix.
4. Run: `npx vitest run <your tests>`, `npm run build`, `npx eslint <changed files>`. Do not weaken or skip any test.
5. `node scripts/agent/pr-policy-check.mjs origin/main HEAD` must report `protected-files: 0`. If not, revert those files and fall back to a plan comment.
6. Commit with a clear message; push with `git push -u origin HEAD`.
7. Open a **draft** PR into `main`; body: summary, the real test results, `care-hub-ref: UUID` on its own line, and "Requires human review before merge". Stop. The CRM shows "Draft PR ready" from GitHub's own event and shows test results from GitHub Actions - not from anything you write.

## 7. Never
Merge, mark ready, approve, deploy, run migrations, change CI or settings, create other issues, read secrets or `.env`, contact services other than GitHub, or continue after the guard hook refuses an action (report it instead).

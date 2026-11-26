# Autonomous AI Developer — reliability acceptance contract

## Goal

A non-technical administrator should not manually coordinate ticket triage, engineering prompts, test execution, draft PRs, or routine safe releases. The system should run a bounded, observable pipeline and escalate only missing business decisions, protected changes, and proven failures.

**This document is the completion contract, not a claim that the agent is already fully autonomous.**

## Authority and independent reviewers

1. **Intake:** The Support ticket is the source of requirements. redact/scan BEFORE a GitHub assignment exists; records with possible resident/financial data are held.
2. **Investigation:** Claude Code reads architecture, knowledge/evidence, affected code, tests, and database documentation (no production credentials). It produces structured intent, requirements, acceptance criteria, cross-module dependencies, protected-area classification, and cited evidence.
3. **Decision:** The CRM's SQL eligibility gate independently checks recommendation, confidence, acceptance criteria, evidence, outstanding questions, protected scope, dedupe, and per-day limits. The AI's confidence field alone never authorizes implementation.
4. **Implement/repair:** For eligible unprotected work, the *next issue* starts a Claude run that writes regression tests, demonstrates the defect, fixes it, runs Vitest, lint and build, repairs limited failures, and opens a DRAFT PR. Protected changes remain plan-only. No real resident data is ever used in tests.
5. **Independent release:** A separate workflow evaluates the exact head commit, file policy, tests, deployment signals and live health. It merges only explicitly allowlisted low-risk changes. Every other PR remains held. A merge must never be reported as verified deployment until Netlify and health evidence arrives.
6. **Supervisor:** The server checks GitHub regardless of the browser. It reconciles allowed comments/labels/PRs/checks into the existing idempotent ledger and records a per-assignment heartbeat; it does not claim Claude is still computing simply because the job is labeled investigating. It must never launch a second agent when the original run's status is uncertain.
7. **Reporting:** Every ticket shows intake, investigation, assessment, implementation, PR, tests, release/deploy verification, last agent event, last supervisor check, blocked reason, link to evidence and a follow-up. No invented percent or ETA.

## Failure matrix

| Failure | Required recovery / invariant |
| --- | --- |
| GitHub webhook lost or out of order | Server supervisor replays facts via the same checked reducer; no duplicate action |
| Duplicate comment/delivery | Dedupe by trusted GitHub ID; append-only activity event once |
| Assessment JSON beyond 9 KB or nested Markdown fence | Full bounded parse; idempotent repair; no fabricated evidence |
| Invalid assessment schema or ref mismatch | Reject, record exact validation problem; never route as eligible |
| Personal information in ticket | Fail closed before GitHub dispatch |
| Two supervisor executions overlap | Atomic single-flight lease with expiry; one claims |
| GitHub read fails | Preserve prior stage, record consecutive failures; retry next scheduled check |
| Agent silent for >20 minutes | Mark suspected stalled with last observed event; do NOT invent completion or automatically duplicate the run |
| Browser closed | Scheduled supervisor continues; dashboard is merely a viewer |
| Protected billing/payroll/resident/permissions path | Stop and retain review requirement, regardless of model recommendation |
| Test failure, wrong changed files, unverified PR head | Refuse automatic release; provide link and actionable cause |
| Partial merge or deployment failure | Keep event ledger and release gate paused; never mark done |
| Missing GitHub App, Vault token, or scheduler | Explicit degraded status; no silently successful UI |

## Stage-gate acceptance evidence

- **Gate A:** one real ticket automatically opened, redacted, picked up by Claude, assessed and stored with all acceptance criteria and evidence. Demonstrated by TKT-01061/62/64 after replay recovery.
- **Gate B:** one truly unprotected existing ticket assessed, independently marked eligible, automatically dispatched to coding, changed with a failing RED regression test, then passing GREEN, lint and build.
- **Gate C:** Claude opens a draft PR with the correct issue reference, protected-path check and required CI results; CRM reflects exact immutable SHA and tests.
- **Gate D:** one intentionally allowlisted low-risk PR passes the *independent* release gate, merges without admin click, Netlify deploy and health check both report success.
- **Gate E:** scheduler runs unattended with browser closed; dropped-webhook injection, duplicate delivery, auth rejection, GitHub outage, lease overlap, and stale-agent cases pass without false successes or duplicate PRs.

**Not production-complete** until Gates A-E pass. The first three observed help tickets are *protected* and therefore cannot satisfy Gate B or D. Never flip release authorization wholesale to force a demo.

## Current limitations

Claude Code routines are external, not process-controlled by Supabase. GitHub may show an issue that has no fresh events even if the session is running. A heartbeat proves a GitHub check, not internal model progress. Safely restarting a silent routine requires an independently verifiable completion/cancellation signal from the execution provider; until one is available, mark it as suspected stalled and keep the original job rather than launching an unsafe duplicate.

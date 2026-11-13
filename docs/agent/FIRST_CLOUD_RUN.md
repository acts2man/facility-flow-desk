# First real run in Claude Code Cloud (the proof)

**Status of the claims in this repository**

| Claim | Implemented | Verified locally (tests) | Proven in Claude Code Cloud |
|---|---|---|---|
| Direct assignments and tickets in one queue; dashboard sections | yes | yes (SQL proofs, unit tests, build) | n/a (CRM side) |
| CRM → GitHub issue (redacted, hash-bound, duplicate-safe) | yes | yes (handler tests, SQL proofs) | **not yet** (needs your GitHub App) |
| Agent definition, skill, guard hook | yes | yes (guard decisions + CLI) | **not yet**: that cloud sessions load `.claude/` and run the hook is unverified |
| Scheduled task starts from the issue and follows the prompt | yes | simulated agent only | **not yet** |
| Status/PR/tests flow back to the CRM | yes | yes (webhook handlers + SQL) | **not yet** |

This page is how you turn the last column green. Fill the "Result" column as you go; anything that does not match is a finding, not a pass.

## A. Proof: an unprotected change
1. CRM → AI Developer → **New engineering assignment**. Title: `Add a unit test for the BAA status helper`. Description: `Add a unit test file src/lib/__tests__/baaStatus.test.js for src/lib/baaStatus.js covering current, expiring soon, expired and the stored not-signed state. Do not change baaStatus.js.` → Create.
2. Open it → the GitHub handoff box → **Send to Claude Code for investigation** → read the preview (not protected, no findings) → **I reviewed this - send to GitHub**.

| # | Expected | Result |
|---|---|---|
| 1 | A GitHub issue appears, author `<app>[bot]`, label `care-hub:approved`; the queue row shows "Sent to GitHub" | |
| 2 | Within a few minutes the task run starts (claude.ai/code/routines → run history); labels `accepted` then `investigating` appear on the issue | |
| 3 | A comment starting `<!-- care-hub:finding v1 … -->` then one starting `<!-- care-hub:plan v1 … -->` (plan lists the test file only); the queue moves it to "Plans awaiting your approval"; **no branch exists yet** | |
| 4 | You read the plan in the thread and click **Approve this plan** | |
| 5 | **Send the approved plan for implementation** → preview → send → a second issue (mode implement) → a run → a `claude/…` branch, a **draft** PR whose body has `care-hub-ref:` | |
| 6 | The PR changes only `src/lib/__tests__/baaStatus.test.js` | |
| 7 | Checks on the PR: `care-hub tests…` **passes**, `care-hub protected-code review…` **passes** | |
| 8 | The CRM thread shows "Draft PR ready", "Tests passed" (from GitHub Actions) and the PR link; the queue shows it under results | |
| 9 | The run log shows no `care-hub guard:` refusal (or, if one appears, the agent reported it and continued with what is permitted) | |

You merge or close the PR yourself. Nothing merges or deploys automatically.

## B. Protected, investigation-only: TKT-01061
Create the direct assignment (or use the real ticket): `Cash Not Deposited checkbox missing in PNI payment entry` / `Only invoice payments have the Cash Not Deposited checkbox. Please add it to the PNI payment entry.` (no real data).

| # | Expected | Result |
|---|---|---|
| 1 | Preview shows **PROTECTED**, plan-only wording; "Send the approved plan for implementation" is not offered / is refused | |
| 2 | The run adds `care-hub:protected-review`, posts a finding and a plan naming the PNI payment entry dialog (not the Dashboard); **no branch, no PR** | |
| 3 | The thread shows "Requires protected-code review" | |

## If something does not match
Switch the CRM handoff off, pause the task, and send me the run log and the issue number. Typical causes: the task did not load `.claude/` (the prompt still carries every rule), the guard variable is missing, or the trigger did not fire (check the hourly event cap).

## Resuming a run whose plan did not reach the CRM (issue #1035)
The first live run posted its finding and plan comments, but the CRM never imported them: GitHub comment ids are now larger than 1e9 and the webhook reducer rejected them (answered `202 ignored`). Fixed in `fix: import finding/question/plan comments` (comment ids, "Refresh from GitHub" now replays comments, one message per GitHub comment id). To resume **without re-running the investigation**:
1. Merge the PR (it carries migration `20261113210000_ai_developer_github_comment_sync.sql`; check the ledger shows it).
2. Redeploy both functions by hand: `supabase functions deploy ai-dev-github` and `supabase functions deploy github-engineering-webhook --no-verify-jwt`.
3. CRM → AI Developer → open the thread → GitHub handoff → **Refresh from GitHub**. The finding and plan appear in the conversation, the thread shows "Plan proposed", and **Approve this plan** is offered. Nothing is sent to GitHub by refresh.
4. Read the plan, approve it, then continue as in section A step 5.
Future comments arrive through the webhook as before; the comment id makes a refresh and the webhook agree on one message.

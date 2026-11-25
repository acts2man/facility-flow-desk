# One-click help-ticket processing — AI Developer

The **Find and process help tickets** button on **System → AI Developer** calls `ai-dev-run-tickets` using the CRM administrator's normal session. No GitHub, Supabase service role, Anthropic, or cron secret is sent to the browser.

The server calls `ai_developer_github_get_config()` on that session and refuses non-administrators or an inactive GitHub handoff. It then runs the existing, independently checked pipelines:

1. `ai_dev_assess_candidates` → `handleAssess`: eligible, open, not-yet-assessed tickets, redacted and scanned before GitHub assignment.
2. `ai_dev_implement_candidates` → `handleImplementDispatch`: only previously assessed, eligible unprotected work with acceptance criteria, proof and existing SQL switch/cap checks.

Both pipelines are bounded (at most 3 assessments and 2 implementation dispatches per click, further restricted by daily caps), de-duplicate links and GitHub issues, record failures, and stop on personal/financial content. No ticket is edited, no resident data is changed, no merge or deployment takes place through this path.

**Important distinction:** the button initiates eligible stages, but a GitHub issue is only a handoff; it is not a completed fix. Claude Code cloud's issue-opened routine runs separately and creates findings, tests and draft pull requests. The page's engineering queue and activity log collect the independently verified results. The UI displays blockers and reasons rather than pretending all dispatched items were fixed.

## Manual deploy and activation prerequisites

`ai-dev-run-tickets` is a NEW Supabase Edge Function. It must be deployed from the reviewed, merged repository code with JWT verification ON and the same GitHub App environment secrets as `ai-dev-assess`. Existing `ai-dev-assess` function and its cron are unchanged.

**The current implementation gate `implement_enabled` is OFF.** Clicking the button will assess tickets but not dispatch implementations until that switch is enabled through the reviewed admin configuration. Similarly the existing `ai-dev-assess-tickets` pg_cron job remains inactive, so this change alone does not advance a completed assessment to implementation without another click. Before claiming full unattended processing, prove one ticket's cloud assessment, signed webhook return, eligible implementation dispatch, Claude test/PR return and activity-log entry; then enable the existing bounded follow-on scheduler through the standard reviewed activation steps.

The button does not broaden protected-area rules or authorization gates. If the user needs a billing/resident/permissions change, it is escalated and handled with human review.

## Review tests

- `npx vitest run src/lib/__tests__/aiDeveloperTicketBatch.test.js`
- `npm run build`
- `npx eslint src/components/support/RunEligibleTickets.jsx src/pages/AIDeveloper.jsx`
- Existing ticket-assessment handler tests and SQL migration proofs
- Run as a non-admin → 403; signed-in admin with handoff off → 409; disabled assessment/implementation switches → reason in response with no issue; active admin with an eligible redacted ticket → one labeled GitHub assessment issue, retry → no duplicate. Never run those last tests with real resident details.

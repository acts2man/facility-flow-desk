# Safe automatic release (independent merge gate)

Status: **implemented and verified locally. NOT yet proven live.** No real pull request has passed through this gate and merged. Do not treat auto-merge as complete until the controlled live test below has succeeded.

## What it does
An assignment you send with "Allow automatic release if eligible" ticked can be merged by a separate GitHub Actions workflow (`.github/workflows/care-hub-release-gate.yml`) without an Approve/Merge click, but only when every rule below holds. Everything else stays for human review.

## Trust model
- The Claude Code agent holds no merge credential. The only write credential is the gate workflow's own `GITHUB_TOKEN`, in a workflow that runs from the default branch, checks out only `scripts/agent` + `infra/agent`, and never runs pull-request code.
- The CRM database decides authorization (`ai_dev_gh_release_authorize`): the pull request must belong to a CRM assignment that is autonomous, unprotected, ticked for release (hash-bound in the issue body), with the global switch ON and not paused. The gate asks over an HMAC-signed call (`ai-dev-release`).
- Fail closed: any missing fact, unreachable CRM, pending/missing/skipped/failed check, moved branch, or unknown path means "hold". It does not depend on GitHub branch protection.
- Single flight: one release at a time. The CRM lease has **no timer**: it is released only by a recorded outcome (`blocked` before a merge, `deployed` after a verified one), converted into a pause (failed deployment/health), or cleared by an administrator's Resume. A gate that crashes, loses the CRM, or runs long after a merge therefore blocks every other release (fail closed).
- Pre-merge and post-merge errors are separate: once GitHub has merged, the gate never reports "held"; outcomes are `released`, `merged_deploy_failed`, `merged_health_failed`, `merged_report_failed` (CRM could not be told) or `merge_state_unknown`, and the run fails. The merge call pins the verified head SHA, so a branch that moves after verification is refused by GitHub.

## What is eligible (`scripts/agent/release-policy.json`, a protected path)
1. **test_only**: new or grown `src/**/__tests__/*.test.js(x)` files only (no deletes/renames, no weakening, no skips, no network/process/file/data access, no secrets, size limits).
2. **frontend_allowlist**: small edits to files matching `frontend.allowlist`. The first entries cover the follow-up section heading, transportation scheduling pill, badge, and loading skeleton. Each entry is an exact existing file. Across existing CRM pages and components, the gate also accepts small edits to literal copy and basic typography or spacing on native JSX elements when the parsed source matches in all other respects. Protected paths and sensitive system controls still require review.
Never eligible: migrations, edge functions, billing/payroll/payments, resident data, auth/permissions, secrets, CI/workflows, agent config, dependencies, deployment config, docs, and every protected path in `infra/agent/lib/policy.mjs`. A PR that edits the gate, its policy, or its workflow is itself never eligible.

## After the merge
The gate verifies the Netlify deployment (commit statuses / check runs / Deployments API) and the live site (page 200 with the app root, JS bundle, CSS). It reports each step into the existing CRM thread. A failed deployment or health check **pauses all automatic merging** until you press "Resume" in AI Developer settings. `deploy.requireSignal` is true: if no Netlify signal is found, the release is reported as unverified and pauses.

## Activation (owner steps, in order)
1. Review and merge this PR (it is never auto-merged).
2. Deploy the edge function without JWT verification (it authenticates by HMAC): `supabase functions deploy ai-dev-release --no-verify-jwt`.
3. Choose a random secret. Set it as Supabase function secret `RELEASE_GATE_SECRET` and as GitHub Actions secret `CARE_HUB_RELEASE_SECRET`. Set Actions secret `CARE_HUB_RELEASE_URL` to the function URL.
4. AI Developer settings: switch **Automatic release ON**.
5. Optional: add allow-listed frontend paths to `release-policy.json` via a normal reviewed PR.

## Controlled live test
1. Send a new small test-only assignment (for example "add a unit test for X") with **Allow automatic release** ticked.
2. Let the scheduled task open the draft PR. Do not click anything.
3. Watch the "care-hub release gate" workflow: expect merge, then deployment and health reports in the thread.
4. Success = merged with no manual approval, merge commit and deployment status reported in the CRM. Only then is auto-merge proven.
Dry run any PR without merging: `GITHUB_TOKEN=... node scripts/agent/release-gate.mjs --pr <n> --dry-run [--assume-authorized]`. Against PR #1052 this reports `would_merge` (test_only, both required checks green) with `--assume-authorized`, and `would_hold NOT_AUTHORIZED` without it.

## Known unknowns
- A crash or CRM outage after the lease but before any outcome is recorded leaves releases blocked until an administrator presses Resume (deliberate; no automatic reconcile).
- If the CRM is down after a merge, the CRM cannot be told the deployment result; the lease holds and the failed workflow run is the only signal until it is back.
- What Netlify posts on production commits has not been observed; adjust `deploy` in the policy if the signal names differ.
- GitHub Free cannot stop the agent's own identity from merging by other means; the guard hook only blocks `gh pr merge`.

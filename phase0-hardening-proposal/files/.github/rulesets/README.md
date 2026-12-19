# Rulesets as code (review-only until imported by the owner)

These JSON files are the intended GitHub rulesets. They are NOT applied by anything in the repository: a repository
file cannot change repository settings, and the agent's identity has no `administration` permission. The owner imports
them (Settings -> Rules -> Rulesets -> New ruleset -> Import a ruleset) after rehearsing on a throwaway repository.

| File | Purpose | Bypass |
|---|---|---|
| `main-protection.json` | PR only; a code owner must approve the LATEST push; stale approvals dismissed; required checks pinned to the GitHub Actions app (`integration_id` 15368) so no other app or commit status can satisfy a name; no force-push, no deletion | **none** (not even the owner; break-glass = the owner disables the ruleset in Settings, which is audit-logged) |
| `restrict-non-agent-branches.json` | Every branch EXCEPT `agent/**` can be created, updated or deleted only by repository admins. The agent App is not an admin, so it can only touch `agent/**` | repository role Admin (id 5) |
| `agent-namespace-guardrails.json` | No force-push or deletion in `agent/**` (keeps the audit trail) | none |

Verify after import with `node scripts/agent/verify-github-config.mjs <live-ruleset.json>...` (see PLAN.md section 6).
Fields marked "to verify" in PLAN.md (rule type names, `integration_id` 15368 for GitHub Actions) must be checked against the live API
on the throwaway repository before the real import.

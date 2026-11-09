# Owner checklist (do these in this order)

PR #1014 stays a **draft** and nothing here deploys itself. Each step ends with a **CHECKPOINT**; do not continue until it is true. Nothing below uses an Anthropic API key, and the Codespaces worker stays off.

## A. Before anything
1. Confirm the repository `acts2man/facility-flow-desk` is **private** (GitHub → Settings → General → bottom). **CHECKPOINT:** it says "Private". If public, stop: issues would expose assignments.
2. Send the question in [`ANTHROPIC_TERMS_QUESTION.md`](ANTHROPIC_TERMS_QUESTION.md) to Anthropic. **CHECKPOINT:** sent (answer needed before step 14, not before step 13).
3. Confirm Codespaces secrets contain no `ANTHROPIC_API_KEY` you still want billed, and no Codespace is running the worker. **CHECKPOINT:** `/ai-developer` shows no worker online.

## B. Merge (your decision, manual review as always)
4. Review the PR, mark it ready, merge it yourself. **CHECKPOINT:** `.github/workflows/care-hub-pr.yml` exists on `main`.
5. Wait for "Deploy to production". **CHECKPOINT (SQL, read-only):** `select to_regclass('public.ai_developer_github_link'), to_regclass('public.ai_developer_github_event');` returns both names, and `select enabled from ai_developer_github_config;` returns `false`. Also confirm `select version from supabase_migrations.schema_migrations order by version desc limit 3;` shows `20261109214500` with no failed deploy.

## C. GitHub App (CRM → GitHub)
6. GitHub → Settings → Developer settings → GitHub Apps → New. Permissions exactly: Issues **Read & write**, Pull requests **Read**, Checks **Read**, Metadata **Read**. Subscribe to events: Issues, Issue comment, Pull request, Check run. Webhook URL `https://<project-ref>.supabase.co/functions/v1/github-engineering-webhook`, a long random webhook secret (save it). Generate a private key. Install on **only** `acts2man/facility-flow-desk`. **CHECKPOINT:** the App's "Permissions" page lists only those four, and the installation page says "Only select repositories: facility-flow-desk".
7. Supabase → Edge Functions → Secrets: add `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`. **CHECKPOINT:** the four names are listed (values hidden); none were pasted anywhere else.
8. Deploy by hand: `supabase functions deploy ai-dev-github` and `supabase functions deploy github-engineering-webhook --no-verify-jwt`. **CHECKPOINT:** `curl -i -X POST https://<project-ref>.supabase.co/functions/v1/github-engineering-webhook -d '{}'` returns **401 bad signature** (not 404, not 200); in the GitHub App → Advanced → Recent deliveries, "Redeliver" the ping and see **200**.
9. `/ai-developer` → GitHub handoff settings: issuer login = the App's bot login (`<app-slug>[bot]`), agent login = your own GitHub login, switch **OFF** for now. **CHECKPOINT:** the card shows both logins and "off".

## D. Claude Code scheduled task (your claude.ai account)
10. Install the Claude GitHub App on the repository if asked. Create the task at https://claude.ai/code/routines: repository `acts2man/facility-flow-desk`; trigger **GitHub → Issue → opened** (that one action only); paste the prompt from [`CLAUDE_CODE_SCHEDULED_TASK.md`](CLAUDE_CODE_SCHEDULED_TASK.md) and replace `<CRM-GITHUB-APP-LOGIN>[bot]` with the App's bot login; **remove every connector**; environment network **Custom** (package managers + github.com), **no environment variables**; do **not** create an API trigger/token. **CHECKPOINT:** the task page lists no connectors, no API token, one GitHub trigger.
11. Ignore test: open a plain issue by hand titled "ignore test" (it is not from the App). **CHECKPOINT:** the task's run history shows a run that made **no comment, label or branch** (or no run), and the issue is untouched. Close the issue.
12. Branch safety: GitHub → Settings → Rules: require pull requests and block force-push/deletion on `main` where your plan allows. **CHECKPOINT:** a direct push to `main` from the CLI is refused (try on a scratch clone).

## E. Wait for Anthropic, then test
13. Protected-check dry run (no AI involved): create branch `claude/protected-check`, add a one-line change to `docs/agent/README.md`, open a **draft** PR with a body line `care-hub-ref: 00000000-0000-0000-0000-000000000000`. **CHECKPOINT:** the check "care-hub protected-code review required…" appears and **fails**; "care-hub tests…" runs and passes. Then add a harmless file under `src/components/widgets/` to a second branch/PR: the protected check **passes**. Close both PRs unmerged and delete the branches.
14. **Only after Anthropic has answered in writing and permits it**, record the answer in `ANTHROPIC_TERMS_QUESTION.md`, then switch the CRM handoff **ON**. **CHECKPOINT:** the settings card shows "on".
15. Run the synthetic test in [`SYNTHETIC_E2E_TEST.md`](SYNTHETIC_E2E_TEST.md). **CHECKPOINT:** every row of its table is as expected.

## F. Stop / roll back at any time
* Switch off in `/ai-developer` (the CRM stops sending and ignores webhooks). Pause or delete the scheduled task. Uninstall the GitHub App. None of these touches production data.

## Note on what the first CI run showed
On the PR's own branch the `care-hub tests` job ran for real (it matches `claude/` branches) and failed on one Codespaces-harness test that only passes on a checkout of `main`. The job now excludes `src/lib/__tests__/agentV1/**` (protected harness code; changing it already trips the protected-code check). The protected-code job cannot run until the workflow file is on `main` (GitHub runs `pull_request_target` workflows from the default branch); step 13 above is how you confirm it.

# Owner setup: the minimum you must do yourself, in order

## Upgrading to the autonomous cycle (once, after merging the PR that introduced it)
1. The migration `20261117180000_ai_developer_autonomous_cycle.sql` applies on merge. **CHECK:** `select pg_get_constraintdef(oid) from pg_constraint where conname = 'ai_developer_message_kind_check';` and see `'result'` in the list.
2. Redeploy both functions: `supabase functions deploy ai-dev-github` and `supabase functions deploy github-engineering-webhook --no-verify-jwt` (without it, "result" comments and the new mode are not understood).
3. claude.ai/code/routines → your task → **replace the prompt** with the block from [`CLAUDE_CODE_SCHEDULED_TASK.md`](CLAUDE_CODE_SCHEDULED_TASK.md) (the old prompt does not know `mode=autonomous`; re-insert the App's bot login). Everything else (trigger, no connectors, `CARE_HUB_AGENT=1`) stays.
4. Run section A of [`FIRST_CLOUD_RUN.md`](FIRST_CLOUD_RUN.md). That is the proof.

Everything else (the agent, its guard, the CRM queue, the GitHub bridge, the tests) is in the repository. These steps need *your* accounts. Each ends with a **CHECK**; stop and fix if it fails. Nothing here uses an Anthropic API key; the Codespaces worker stays off.

## 1. Merge PR #1014 (GitHub)
Review it, mark it ready, merge it yourself. Wait for "Deploy to production". **CHECK (Supabase SQL editor, read-only):**
```sql
select to_regclass('public.ai_developer_github_link'), exists (select 1 from pg_proc where proname = 'ai_developer_create_assignment');
```
returns a table name and `true`. Also confirm `.claude/agents/crm-engineer.md` and `.github/workflows/care-hub-pr.yml` are on `main` (the task and the protected-code check both read `main`).

## 2. Create the CRM's GitHub App (GitHub → Settings → Developer settings → GitHub Apps → New GitHub App)
* Name: anything (for example `care-hub-crm`). Homepage URL: your CRM URL.
* Webhook: **Active**; URL `https://<your-project-ref>.supabase.co/functions/v1/github-engineering-webhook`; Secret: a long random string (keep it).
* Repository permissions: **Issues: Read and write**, **Pull requests: Read-only**, **Checks: Read-only**, **Metadata: Read-only**. Nothing else.
* Subscribe to events: **Issues, Issue comment, Pull request, Check run**.
* Where can it be installed: **Only on this account**. Create it, then **Generate a private key** (a `.pem` downloads), then **Install App** → Only select repositories → `facility-flow-desk`.
* **CHECK:** the install page says "Only select repositories" and lists the permissions above and no others. Note the **App ID** (App settings page) and the **Installation ID** (the number at the end of the installation page URL).

## 3. Supabase secrets and functions
* Supabase → Edge Functions → Secrets → add `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` (paste the whole `.pem` text), `GITHUB_WEBHOOK_SECRET`.
* From a terminal in the repo: `supabase functions deploy ai-dev-github` then `supabase functions deploy github-engineering-webhook --no-verify-jwt`. (A merge does not deploy functions.)
* **CHECK:** `curl -i -X POST https://<project-ref>.supabase.co/functions/v1/github-engineering-webhook -d '{}'` answers **401**. In GitHub → your App → Advanced → Recent deliveries, redeliver the ping: **200**.

## 4. Tell the CRM who is who (CRM → AI Developer → GitHub handoff settings)
Issuer login = `<app-slug>[bot]`; agent login = **your own GitHub username** (the task acts as you); leave the switch **off**. **CHECK:** the card shows both logins.

## 5. Create the Claude Code scheduled task (claude.ai/code/routines → New)
* Repository: `acts2man/facility-flow-desk`. Install the Claude GitHub App on it if asked.
* Trigger: **GitHub event → Issue → opened** (that one only).
* Prompt: paste the block from [`CLAUDE_CODE_SCHEDULED_TASK.md`](CLAUDE_CODE_SCHEDULED_TASK.md) between the BEGIN/END markers, then replace `<CRM-GITHUB-APP-LOGIN>[bot]` with `<app-slug>[bot]`.
* **Connectors:** remove every one. **Network:** Custom → allow package managers and `github.com`, `api.github.com` only. **Environment variables:** exactly one, `CARE_HUB_AGENT` = `1` (not a secret; it switches the guard hook on). **No API trigger/token.**
* **CHECK:** the task shows one GitHub trigger, no connectors, no token, and `CARE_HUB_AGENT=1`. Open a plain issue titled "ignore test" by hand; the run (if any) makes no comment, label or branch. Close it.

## 6. Protect `main` (GitHub → Settings → Rules → Rulesets, if your plan allows)
Require a pull request; block force-push and deletion; require status checks `care-hub protected-code review required…` and `care-hub tests…`. **CHECK:** a direct push to `main` is refused.

## 7. Turn it on and run the proof
**About Anthropic's terms:** whether a bot-created issue may start a subscription task is not stated in Anthropic's documentation. The question to send is in [`ANTHROPIC_TERMS_QUESTION.md`](ANTHROPIC_TERMS_QUESTION.md); send it now. Turning the switch on is your informed decision; nothing else depends on the answer, and you can switch off at any time.
CRM → AI Developer → GitHub handoff settings → switch **on**. Then follow [`FIRST_CLOUD_RUN.md`](FIRST_CLOUD_RUN.md). **CHECK:** every row in its table is filled in.

## Stop / roll back
Switch off in the CRM (stops sending and ignores webhooks); pause or delete the scheduled task (the real stop); uninstall the GitHub App. None of these touches production data.


## Safe automatic release (added 2026-11-17)
Implemented, verified locally, NOT proven live. Activation and the controlled live test: [`AUTO_RELEASE.md`](AUTO_RELEASE.md).

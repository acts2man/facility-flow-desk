# Scheduler token: controlled rollout and rotation

Applies to PR #973. The token that was hard-coded in `issue-timesheet-links`, `send-timesheet-reminders` and
`send-period-recaps` (and in five pg_cron job commands) is **retired**. This runbook moves every caller and receiver onto
managed secrets and then replaces the value. **The retired value is never restored, never typed, never pasted into chat,
a ticket, a commit or a log.** Every recovery below is a fix-forward with a NEW value.

Project: `ntkmjjfjlipdqxkykrtw`. Owner steps are marked **[OWNER]**. SQL blocks are read-only `select`s (CLAUDE.md §0A).

## What is covered

| Receiver (all `verify_jwt` off) | Reads the token from | Caller | Handled by |
|---|---|---|---|
| `issue-timesheet-links` | literal today → `CRON_TOKEN` env | job 6 hourly; SQL fn `drain_timesheet_link_dispatch` (job 24, every 5 min, Vault) | redeploy (step 2) |
| `send-timesheet-reminders` | literal today → env | job 7 every 5 min | redeploy (step 2) |
| `send-period-recaps` | literal today → env | job 8 every 2 min (`action:drain`) | redeploy (step 2) |
| `task-reminder-sweep` | env (repo source; no commits since its deploy) | job 10 daily 15:00 UTC | rotation only |
| `send-alert-task-emails` | env | job 38 daily 15:50 UTC (Vault) | rotation only |
| `deactivate-paid-payment-links` | **no source in the repo** | job 15 every 10 min (+ service key) | **gate G1**, then rotation |
| `send-accounting-exceptions-digest` | env, falls back to `TIMESHEET_CRON_TOKEN` | job 44 (inactive) | rotation + step 6 |
| `send-payout-check-list` (not deployed) | env, falls back to `TIMESHEET_CRON_TOKEN` | job 43 (inactive) | follows env when deployed |

Not part of this incident: `send-invoices` (own secret `INVOICE_SWEEP_CRON_TOKEN`, different value). Browsers never send the
token. Only the database scheduler and signed-in users call these functions (checked in edge logs, 2026-11-04).

## 0. Preflight (read-only; repeat immediately before step 1)

```sql
select max(version) as ledger_max, max(version) < '20261104171442' as new_version_is_later from supabase_migrations.schema_migrations;
select jobid, jobname, username, active from cron.job where command ~ 'tsk_[0-9a-f]{12,}' order by jobid;   -- exactly 6,7,8,10,15, all the deploy role
select (coalesce(decrypted_secret,'') <> '') as vault_secret_present from vault.decrypted_secrets where name = 'timesheet_cron_token';
select count(*) as recaps_queued from public.timesheet_recap where status = 'queued';                        -- baseline; 0 on 2026-11-04
select count(*) filter (where ok) ok_runs, count(*) filter (where not ok) failed_runs, sum(sent) sent, sum(skipped) skipped
  from public.timesheet_link_run where started_at > now() - interval '24 hours';                             -- baseline 2026-11-04: 39 / 0 / 50 / 7
```
Also: PR head is the commit you reviewed, its GitHub checks are green, and `main` has no newer migration than the ledger max.

## 1. Merge [OWNER] and verify the migration

Merge #973. The Supabase "Deploy to production" step applies `20261104171442_cron_token_from_vault`.
```sql
select version, name, created_by from supabase_migrations.schema_migrations order by version desc limit 3;   -- new row, created_by IS NULL
select count(*) as jobs_still_with_literal from cron.job where command ~ 'tsk_[0-9a-f]{12,}';              -- 0
select jobid, jobname, active, schedule from cron.job where jobid in (6,7,8,10,15) order by jobid;          -- unchanged schedules, all active
```
Within one tick of each job (2 / 5 / 10 min), every call must still be 200 (the value did not change):
```sql
select jobid, count(*) filter (where status='succeeded') ok, count(*) filter (where status='failed') failed, max(start_time)
  from cron.job_run_details where jobid in (6,7,8,10,15,24,38) and start_time > now() - interval '15 minutes' group by jobid;
select status_code, count(*) from net._http_response where created > now() - interval '15 minutes' group by 1;   -- 200 only
```
**If the deploy goes red or a job fails:** nothing is half-applied (the migration is one transaction). Fix forward with a new
migration version; do not hand-edit `cron.job`. Merges stay blocked until it is green.

## 2. Deploy the three functions [OWNER] (from the merge commit, one at a time)

```bash
git fetch origin && git checkout <merge-commit>          # clean checkout; supabase CLI logged in
supabase functions deploy send-timesheet-reminders --project-ref ntkmjjfjlipdqxkykrtw --no-verify-jwt
```
**`--no-verify-jwt` is mandatory.** The jobs send no `Authorization` header for these functions, so a default deploy locks them out.
After EACH deploy, before the next:
1. `list_edge_functions` (or the dashboard): version increased, **`verify_jwt: false`**.
2. Wait for the next scheduled call and confirm 200s, no 500 `server_misconfigured_no_cron_token`, no 401:
```sql
select jobid, status, start_time from cron.job_run_details where jobid = <6|7|8> order by start_time desc limit 3;
select * from public.timesheet_link_run order by started_at desc limit 3;   -- ok = true; sent/skipped in line with the baseline
```
Order and the wait: `send-timesheet-reminders` (job 7, 5 min) → `send-period-recaps` (job 8, 2 min) → `issue-timesheet-links`
(job 6 hourly: after deploying, run the next 5-minute dispatch tick, job 24, and check one `timesheet_link_run` row; do not
deploy within 5 minutes of :00 or around 23:55–00:15 UTC, the evening staging run).

What the deploy also ships (merged earlier, never deployed; schema verified compatible on 2026-11-04):
- reminders: skip addresses that bounced (`email_bounced_at`; **0 staff are marked bounced today**), record `resend_email_id`, shared document-name helper.
- links: refuse a link whose identity disagrees with the shift it names (the database side, job 48, is already live).
- recaps: nothing but the token source.

**Recovery:** wrong flag → redeploy with `--no-verify-jwt`. Broken build → fix forward and redeploy a build that reads the env secret;
**never redeploy the literal build.** To stop a bad run while fixing, an owner-approved `cron.alter_job(<id>, active := false)` is safe
(all jobs catch up on the next tick). If env `CRON_TOKEN` turns out not to equal the Vault value (401s), do step 4 early instead of reading either.

## 3. Gates before rotating [OWNER]

- **G1 + G2 (one command, run BEFORE step 4 and again AFTER step 2):**
  ```bash
  bash scripts/ops/check-live-function-secrets.sh        # needs the Supabase CLI, logged in
  ```
  It downloads each deployed receiver into a temp folder and prints booleans only (never source). Required: `PASS` for all eight
  rows (`envCRON = yes`, `literal = no`, `retired = no`). Before step 2 the three functions are expected to FAIL (they still hold the
  literal); after step 2 they must PASS. `deactivate-paid-payment-links` (no source in the repo) must PASS **before** rotating: if it
  FAILs it holds a literal, so put `Deno.env.get("CRON_TOKEN")` in its source and redeploy it (keeping its current JWT setting) first,
  otherwise job 15 fails after rotation. A `long-strings` count above 0 is a hint to look for another hard-coded secret.
  If the CLI is not available: Dashboard → Edge Functions → `deactivate-paid-payment-links` → Code, and look for the env read and for any literal.
- **G2 `TIMESHEET_CRON_TOKEN`:** Dashboard → Edge Functions → Secrets (names only) tells you whether it exists; it cannot be read from the repo or from SQL.
  The repo reads it in exactly two places, both as a fallback behind `CRON_TOKEN` (`CRON_TOKEN ?? TIMESHEET_CRON_TOKEN`):
  `send-accounting-exceptions-digest` (deployed; its job 44 is inactive, no calls in the last 3 days of logs) and `send-payout-check-list`
  (not deployed; job 43 inactive). The script's `envTIMESHEET` column covers the live code, including `deactivate-paid-payment-links`.
  **It is safe to delete after rotation** when no row shows `envCRON = no` together with `envTIMESHEET = yes`: with `CRON_TOKEN` set
  (it is, and rotation re-sets it) the fallback is never consulted, and a leftover copy holding the retired value would silently
  become valid again the day someone unsets `CRON_TOKEN`. Delete it in step 6.
- **G3** All three functions deployed from the fix, `verify_jwt: false` each, and one clean cron run of each (step 2).
- **G4** `bash scripts/ops/check-retired-cron-token.sh --expect 200` → "ALL AS EXPECTED" (dry-run calls; proves the test works while the old token still does). Add `--include-drain` only if `recaps_queued = 0`.

## 4. Rotate [OWNER] (about 1 minute)

1. Generate a value offline (for example `openssl rand -hex 32`). No spaces, no `<` `>`. Keep it in the password manager only.
2. Pick a minute with no job firing: an **odd minute not ending in 5** (e.g. `hh:13`), outside 14:50–16:00 UTC. Jobs fire on even minutes, multiples of 5 and 10, and on the hour. Suggested: 19:13 UTC.
3. Within that one minute, use the dashboard (not the CLI: command lines land in shell history): set the function secret **`CRON_TOKEN`** (Edge Functions → Secrets) and edit the Vault secret **`timesheet_cron_token`** (Vault) to the SAME new value.

If the two writes straddle a tick, the cost is one missed run per job; every job is periodic and idempotent.

## 5. Verify the rotation

```sql
select jobid, count(*) filter (where status='succeeded') ok, count(*) filter (where status='failed') failed, max(start_time)
  from cron.job_run_details where jobid in (6,7,8,10,15,24,38) and start_time > now() - interval '15 minutes' group by jobid;
select status_code, count(*) from net._http_response where created > now() - interval '15 minutes' group by 1;
```
- Jobs 7, 8, 15, 24 (and 6 at the next hour) return 200 on their next tick.
- Daily jobs 10 and 38 will not tick for hours. Prove the NEW value works now with a dry run (value read from the password manager into a variable, never typed on the command line):
  ```bash
  read -rs NEW; for f in task-reminder-sweep send-alert-task-emails; do
    printf '{"cron_token":"%s","dry_run":true}' "$NEW" | curl -sS -o /dev/null -w "$f %{http_code}\n" -X POST -H 'Content-Type: application/json' --data-binary @- "https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/$f"; done; unset NEW
  ```
  Expect `200` for both.
- `bash scripts/ops/check-retired-cron-token.sh --expect 401` → "ALL AS EXPECTED" (the retired token is refused; the control proves the test is live).
- Job 15 (`deactivate-paid-payment-links`) returns 200 on its next 10-minute tick. A failure means that function still holds a literal: finish G1, fix forward.
- Signed-in "send link now" from the scheduling board still works (this path does not use the token).
- Edge logs: no 401 or 500 from these functions beyond the rotation minute.

If 401s persist more than ~10 minutes after the writes, a warm instance may still hold the old env: redeploy the affected function (fix-forward, same commit).

## 6. Clean up [OWNER]

- Delete `TIMESHEET_CRON_TOKEN` if G2 found it, then re-run `bash scripts/ops/check-live-function-secrets.sh` (all `PASS`).
- Destroy any copy of the retired value; the new value lives only in the two secrets and the password manager.
- Record the rotation date in the incident log. The retired value stays in git history; it is dead, so a history purge is cosmetic.

## Recovery table (nothing here restores the retired value)

| Situation | Effect | Fix |
|---|---|---|
| Migration refuses or the deploy goes red | nothing changed; later merges blocked | new migration version, merge |
| A function deployed with JWT verification on | that job gets 401 at the gateway | redeploy `--no-verify-jwt` |
| A function build is faulty | that job fails each tick (retries) | fix forward; optionally pause that job meanwhile |
| Only one of the two secrets written | 401 on all token calls | write the missing one with the SAME new value |
| New value mistyped or lost | 401 on all token calls | generate a second new value, write it to both |
| Warm instance keeps old env | 401 for a few minutes | wait, or redeploy that function |
| `deactivate-paid-payment-links` rejects the new value | job 15 fails | G1: put the env read in its source, redeploy |
| Anything else unexpected | — | stop; pause only the failing job; fix forward; the old value is never an option |

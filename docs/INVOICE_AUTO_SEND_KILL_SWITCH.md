# Invoice auto-send kill switch (Build 2)

Status: DRAFT. Not live until (1) the migration is merged and applied by the merge deploy, and (2) `send-invoices` and
`send-collections-reminders` are hand-deployed after Leadership says go. Neither function is declared in
`supabase/config.toml`, so a merge never deploys them.

## What it does
- `app_config.invoice_auto_send_paused` (seeded `'false'`, `on conflict do nothing`). The blanket sweep in
  `send-invoices` checks it **first** (before the sandbox skip) and `send-collections-reminders` checks it before it
  claims anything. `'true'`, a missing row, an unrecognised value or a read error all pause (fail closed).
- An automatic reminder inside `send-invoices` (`reminder:true`, caller not a signed-in person) is refused while paused.
- A person's explicit send, a person-started collections run and a dry run are never blocked.
- `invoice_delivery_log.kind` (`invoice` / `past_due` / `reminder`, nullable) is written by the new function code.
- Trigger `invoice_auto_send_watch` (AFTER INSERT on `invoice_delivery_log`): when an accepted, real, automatic
  (`sweep`, `system_cron`, `unresolved`, `none`) send for an invoice has another of the same kind in the previous 24 h,
  it sets the switch to `'true'` and raises ONE open critical billing alert (`context_key invoice_auto_send_paused`).
  It never fails the log insert (errors become a WARNING). Rows with NULL kind count as one group.
- The sweep's log label is now `caller_source = 'sweep'` instead of `'unresolved'`. The response field `actor_source` is unchanged.

## To resume after a pause
1. Check the delivery log for the invoice named in the alert.
2. Set `app_config.invoice_auto_send_paused` back to `'false'` (needs `can_write_app_config()`: an active executive_director or app_manager login; the alert goes to accounting_manager, who cannot unpause it, so accounting tells an executive), then resolve the alert.
   Note: rows already in the log inside the 24 h window will trip it again on the next duplicate, not on resume.

## Deploy order (after Leadership "go")
1. Merge; confirm the migration is in the ledger and `select value from app_config where key='invoice_auto_send_paused'` is `false`.
2. Save a rollback copy of the live `send-invoices` and `send-collections-reminders` source.
3. Deploy both by hand with JWT verification ON. If a function is deployed BEFORE the migration it logs without `kind`
   (retry) but pauses, because the switch row is missing. Cron 16 and 33 stay OFF.

## Step A (PROPOSED, not run)
With `email_sandbox = 'on'` (live is currently `'off'`; someone must turn it on first and Leadership must approve),
call `send-invoices` with `reminder:true` for 3 already-sent invoices. Record before and after: `delivery_status`,
`delivery_attempts`, `last_delivery_attempted_at`, `delivered_at`; none may be `sending`. The blanket sweep returns
`skipped` while sandbox is on, so the sweep itself cannot be tested this way; its behaviour is covered by the edge tests only.

## Tests
- Edge: `supabase/functions/send-invoices/__tests__/killSwitch.test.ts` (17), including a failed reminder (429, thrown
  network error, 200 with non-JSON) leaving the four delivery fields unchanged and never `sending`; the 10 `reminderPath` tests still pass.
- Database: `supabase/tests/invoice_auto_send_kill_switch/01_rolled_back_proof.sql` (migration text + checks, always
  ends in RAISE EXCEPTION). **Not yet run on live** (see PR).

## Rollback
`supabase/rollbacks/20261215175000_rollback_invoice_auto_send_kill_switch.sql`; redeploy the saved function copies.

## Not proven
Concurrency of two simultaneous automatic sends; behaviour of the deployed functions on live; real Resend behaviour.

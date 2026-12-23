# Invoice auto-send kill switch (Build 2)

Status: LIVE since 2026-12-15 (PR #1498). The migration was applied by the merge deploy, and `send-invoices` (v102) and
`send-collections-reminders` (v26) were deployed by the same merge: both are declared in `supabase/config.toml`, so any
merge that changes either one deploys it.

## What it does
- `app_config.invoice_auto_send_paused` (seeded `'false'`, `on conflict do nothing`). The blanket sweep in
  `send-invoices` checks it **first** (before the sandbox skip) and `send-collections-reminders` checks it before it
  claims anything. `'true'`, a missing row, an unrecognised value or a read error all pause (fail closed).
- An automatic reminder inside `send-invoices` (`reminder:true`, caller not a signed-in person) is refused while paused.
- A person's explicit send from an invoice and a dry run are never blocked.
- A REAL `send-collections-reminders` batch run is stopped while paused even when a person starts it (changed 2026-12-15,
  follow-up to #1498): that function sends through `send-invoices` with the service key, which counts as automatic, so the
  person's run could never send and only left 'claimed' rows and "outcome unknown" alerts. If the switch turns on between
  the collections check and the send, the run marks its claims `skipped_paused` (outside the one-claim-per-day index, so the
  day's reminder can still go after a resume) and raises no "outcome unknown" alert.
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

## Deploying a change
Both functions are declared in `supabase/config.toml` with `verify_jwt = true`: merging a change to either deploys it.
Cron job 16 (the invoice sweep) is ON again since migration `20261224162300` (owner decision 2026-12-22); job 33 (collections reminders) stays OFF until the owner decides otherwise.

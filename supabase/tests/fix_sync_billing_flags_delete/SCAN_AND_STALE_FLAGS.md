# Read-only findings behind this fix (2026-11-26) - nothing here changes data

## 1. Scan of every live function for a DELETE or UPDATE with no WHERE
Two passes over the bodies of all non-extension plpgsql and sql functions in the user schemas (comments removed): pass 1 flattened
parentheses, pass 2 kept them and also looked for dynamic SQL (`execute '...'`).
- **Real hit: 1.** `public.sync_resident_billing_flags(uuid)`, statement `DELETE FROM _want;` (line 6).
  Reachable through the API: yes (public, owner-rights, EXECUTE for signed-in and, until #1198, signed-out). Also reached
  indirectly by `start_income_pathway` and `complete_income_step` (they `PERFORM` it, so called through the API they would fail and
  roll back; 0 API calls to either in the last 7 days) and by trigger `trg_hold_event_sync_billing_flags` on `resident_hold_event`.
- **False alarms, read and cleared:** `notify_collections_worklist` and `pay_period_lock_sweep` (a `;` inside a text string cut the
  statement short; both statements do have a WHERE). Pass 2 flagged ~250 UPDATEs only because a quote mark in `SET status='...'`
  ended its text before the WHERE; none was bare.
- **Dynamic SQL:** 0 `execute '...delete/update...'` strings.
- Not covered: rules, policies and views (no functions); functions in schemas owned by extensions.

## 2. How the failure looked
- 3 billing-profile saves (2026-11-18 17:09 UTC, 2026-11-19 17:55 and 22:48 UTC): the API answered 400, the app showed "Billing flags not refreshed".
- 22 hold-event flag syncs (2026-11-18 to 2026-11-26) for 16 residents: the hold trigger catches the error and logs a WARNING
  (`sync_billing_flags_from_hold_event: flag sync failed for resident ...: DELETE requires a WHERE clause`), so nobody sees it.
- Worked before: 2 API calls on 2026-11-16 and 2026-11-17 returned 200. The migration that added the bare DELETE is 20261118043100.

## 3. Stale flags - what to read before deciding on a re-sync (NOT done here)
A flag is stale if an input changed after 2026-11-18 ~11:45 UTC and the sync did not run. Two groups:
- (a) residents whose hold started, changed or ended: the 16 residents in the warnings above (the log gives their ids);
- (b) residents with a billing profile saved or changed since: count with
  `select count(distinct resident_id) from billing_profile where updated_at >= '2026-11-18 11:45:00+00';`
  (the flags depend on payer_name, billing_contact_email, billing_contact_name and rate_exception, so the real number is smaller).
An exact list could be had by running the sync for all residents inside a transaction that is rolled back and comparing flags
before and after; that was NOT done because it runs the function.

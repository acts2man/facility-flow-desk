# Plaid vs. already-imported CSV rows: how duplicates will be matched

**Status: design note only. Nothing is built yet (next session).**

`bank_transaction` holds ~15,264 rows imported from CSV. They have no Plaid
transaction id (`source = 'csv'`, `plaid_transaction_id` NULL). When Plaid
starts feeding an account, the same real-world transaction can arrive that was
already imported. We must not create a second row for it.

## Plain-English rule

A Plaid transaction is treated as "already imported" when an existing **CSV**
row has the **same bank account, the same date, the same amount and the same
description**. Description is compared after trimming and lower-casing.

- Amount: Plaid sends signed numbers (positive = money out). Convert to our
  `amount >= 0` plus `direction` before comparing.
- Date: use Plaid's posted `date` (Pacific-day, not a UTC slice).
- Pending: pending Plaid rows are kept with `pending = true` and are not matched
  against CSV (CSV files only contain posted items). When one posts, Plaid gives
  a new id; the pending row is replaced by `pending_transaction_id`.

## When a match is found

Do not insert a new row. **Stamp the existing CSV row** with the Plaid id
(`plaid_transaction_id`, `source` becomes `'plaid'`), keeping its coding,
vendor, category, notes and reconciliation status untouched.

## Two traps to respect

1. **Existing identical rows are common.** On 2026-11-20, 184 groups of CSV rows
   already share account + date + amount + description (e.g. two identical
   same-day charges). Matching must be **one-to-one and count-aware**: N Plaid
   rows can claim at most N CSV rows in that group; extras are new rows.
   Never "exists, so skip".
2. **Match only unclaimed CSV rows** (`plaid_transaction_id is null`), and only
   within the date range Plaid returns, so old history is never re-touched.

The unique index on `plaid_transaction_id` makes re-running a sync safe: the
same Plaid id can never be inserted twice.

## Rollout suggestion for the next session

1. Write the matcher as a dry-run function that only REPORTS matches/new rows.
2. Review the report on Abounding Peace (LLC-0001, Wells Fargo 2233) before enabling
   writes. (An earlier version of this note said "Wells Fargo 1364"; that account is LLC-0002.)

## As built (2026-12-24, migration `20261224141700_plaid_bank_sync.sql`)

`plaid_ingest_transactions()` matches on **account + date + amount + direction**, not the description: Plaid's text
for a transaction is not the bank download file's text, so an exact-description rule would never match. It stays
count-aware and one-to-one (a manual row is claimed by at most one Plaid row, oldest `import_seq` first), and only an
unclaimed `source = 'csv'` row can be claimed. To keep the two paths from overlapping at all, each mapped account has
a start date (`plaid_item_account.sync_from`): the feed writes nothing before it, and once the login is importing a
manual import dated on or after it is refused. The claim rule is the safety net for the overlap day.

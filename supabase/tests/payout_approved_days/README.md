# payout_approved_days

Evidence for `20260907120000_payout_preview_approved_days_only.sql`.

`00_live_function.sql` is `get_period_payout_preview` exactly as
`pg_get_functiondef` returned it from production (`ntkmjjfjlipdqxkykrtw`) on
2026-09-07 — md5 `95f5041ea76ef020d7b9c961e19a3ca1`, 8362 chars — **after**
`20260905140200` patched its loan CTE.

Unlike `supabase/tests/loans/`, there is no separate fixture/behaviour pair
here: the harness is `src/lib/__tests__/payoutApprovedDaysOnly.test.js`, which
runs in CI on every commit. It parses the eight needles out of the migration's
own `VALUES` block, decodes the Postgres string literals, and **applies them to
this file** — asserting each matches exactly once, that the length moves by
exactly the substitution arithmetic, that the nine removed lines are the nine
the migration means to remove, and that the loan CTE and the supplemental CTE
come out byte-identical.

A one-character drift in any needle fails four of those tests. That is the
point: this migration changes the function's return type, so it cannot use
`CREATE OR REPLACE` and must DROP — and the only thing making that safe is that
the text it creates is the live function's own definition with asserted
substitutions applied, never a copy typed from somewhere else.

⚠️ **Do not "tidy" `00_live_function.sql`.** It is evidence, not source. When
production moves again, re-capture it and let the tests tell you which needles
no longer apply.

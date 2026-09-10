# payout_approved_days

Evidence for `20260907130000_payout_preview_approved_days_only.sql`.

Both files are exactly what `pg_get_functiondef` returned from production
(`ntkmjjfjlipdqxkykrtw`) on 2026-09-10:

| file | function | md5 | chars |
|---|---|---|---|
| `00_live_function.sql` | `get_period_payout_preview` | `274d425c13ee375548fac4377c10131b` | 8230 |
| `01_live_get_payout_runs.sql` | `get_payout_runs` | `1a0a6ef58e6a29862bf566df1791b80a` | 2891 |

The first is captured **after** `20260905140200` patched its loan CTE **and
after** `20260910130000` moved `open_src` onto the shared
`public.payout_unsettled_days` — that second move is the only difference from
the 2026-09-07 capture (`95f5041e…`, 8362 chars), 132 bytes, and no needle
touches it. The second file still carries the `day_source`-based unconfirmed
sum this migration fixes — it reads 56 unconfirmed days for
2026-08-22–2026-09-04 where the truth is 12 — and is byte-for-byte what it was
on 2026-09-07.

⚠️ **These go stale silently.** When production moves again, re-capture and let
the tests tell you which needles no longer apply. That is what happened on
2026-09-10 and it is the intended workflow, not a failure.

Unlike `supabase/tests/loans/`, there is no separate fixture/behaviour pair
here: the harness is `src/lib/__tests__/payoutApprovedDaysOnly.test.js`, which
runs in CI on every commit. It parses the needles out of **both** of the
migration's `DO` blocks — eight for the preview, three for `get_payout_runs` —
decodes the Postgres string literals, and **applies them to these files**:
asserting each matches exactly once, that the length moves by exactly the
substitution arithmetic, that the nine removed lines are the nine the migration
means to remove, and that the loan CTE and the supplemental CTE come out
byte-identical.

A one-character drift in any needle fails four of those tests. That is the
point: this migration changes the function's return type, so it cannot use
`CREATE OR REPLACE` and must DROP — and the only thing making that safe is that
the text it creates is the live function's own definition with asserted
substitutions applied, never a copy typed from somewhere else.

⚠️ **Do not "tidy" `00_live_function.sql`.** It is evidence, not source. When
production moves again, re-capture it and let the tests tell you which needles
no longer apply.

# payout_approved_days

Evidence for `20260910221710_payout_preview_approved_days_only.sql`.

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

---

## The 2026-09-11 03:30 UTC deploy failure, and the proof that replaced it

The migration merged (#753) and the production deploy **rolled back on the
migration's own guard**:

```
ERROR: the day_source-based unconfirmed sum is still there (SQLSTATE P0001)
```

**The patch had not failed.** All three `get_payout_runs` needles applied and
the function came out at exactly the 3,557 characters this suite derives
offline. What the guard matched was its own explanation — the replacement
deliberately quotes the old expression in a comment so a reader knows what was
wrong with it:

```
  --     sum(case when pv.day_source='timecard' then 0 else coalesce(pv.days,0) end)
```

and `$runs_verify$`'s `d LIKE '%pending_tc%'` would have matched the next one:

```
  -- (pending_tc and this join are gone: the unapproved count is pv_agg's now.
```

Both now read the definition with **comment lines stripped**. The rule, stated
in the migration itself: a must-be-ABSENT assertion reads the code; a
must-be-PRESENT assertion may read either, because a comment cannot make one of
those pass when the code is gone — only the reverse. There are exactly two
must-be-ABSENT assertions in the file and the suite asserts that count.

### Re-proved 2026-09-11, against the committed bytes

The whole file was embedded in one transaction as a dollar-quoted literal,
its md5 checked against the committed file **before** it was executed, and the
transaction rolled back:

| | |
|---|---|
| embedded source | `125bb17ffbf881299d6d0e1dc7651e97`, 44,082 chars / 44,854 bytes — identical to the committed file |
| `get_period_payout_preview` after | `7568bbd936f24cf2a2de0d6ab687cfc8`, 14,047 chars |
| `get_payout_runs` after | `6ff7dd4e924cf67bc3a101444c624a3f`, 3,557 chars |
| ACL replayed | `anon, authenticated, postgres, service_role, PUBLIC` |
| flag seeded | `payout_require_approved_timecard = off` |

Flag-OFF parity, md5 over all twenty pre-existing columns of every row:

| period | rows | md5 before | md5 after | money |
|---|---|---|---|---|
| 2026-08-22 – 2026-09-04 | 6 → 6 | `734ead302c7cd386447ce4d1d06080e3` | `734ead302c7cd386447ce4d1d06080e3` | 54 days, gross $8,640.00, net $8,640.00 |
| 2026-09-05 – 2026-09-18 | 52 → 52 | `a2edc60f6b95cb00b393acfa1eda1bf2` | `a2edc60f6b95cb00b393acfa1eda1bf2` | 270 days, gross $46,970.00, loans $700.00, adj −$20.91, net $46,249.09 |

Live md5s after the rollback: `274d425c…` / 8230 and `1a0a6ef5…` / 2891 —
unchanged, and no `payout_require_approved_timecard` row exists.

### Why period A is smaller than the header of the migration says

The migration's header records 30 rows and 241 days for 2026-08-22–2026-09-04,
measured 2026-09-10. On 2026-09-11 the same window returns 6 rows and 54 days.
Nothing about the function changed: **the 9/11 payout closed and moved 476 of
that period's 530 timecards from `approved` to `paid`**, and `tc` selects
`status = 'approved'`. Those days are correctly in none of the three counts —
a paid timecard exists, so it is not an unconfirmed scheduled day, and it is
neither `pending` nor `rejected`, so it is not an unapproved report. A closed
period therefore reads clean rather than raising a false block.

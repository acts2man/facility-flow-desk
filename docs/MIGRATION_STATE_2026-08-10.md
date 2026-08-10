# Migration state audit — 2026-08-10

Recorded while investigating the MC Long-Term unbilled gap. Read this before
running `supabase db push` against the live project (`ntkmjjfjlipdqxkykrtw`).

## The hazard

**The live migration table is not a faithful record of what is deployed.**

Latest row in the live migration history: `20260807150542`
(`accounting_payment_transaction_id_unique`). Two repo files sit after it, and
they are in *opposite* states:

| Repo file | Migration row? | Objects live? | Reality |
|---|---|---|---|
| `20260731120000_atomic_discharge_resident.sql` | no | **no** | Never applied |
| `20260808120000_billing_date_reconcile_sweep.sql` | no | **yes** | Applied out-of-band |

Evidence gathered on 2026-08-10:

- `discharge_resident` on live still has the **old 5-arg** signature
  `(p_resident_id, p_discharge_date, p_discharge_type, p_bill_through, p_reason)`.
  The atomic migration drops that overload and replaces it with a 3-arg version.
- `generate_discharge_final_invoices` (plural — created by that migration) does
  **not exist** on live. `generate_discharge_final_invoice` (singular, the
  protected billing primitive) does, and is untouched by it.
- `reconcile_billing_dates(date, text)` **does** exist on live, and cron job 17
  `billing-date-reconcile` is scheduled `30 11 * * *` and active — even though
  that migration has no row in the migration table.

Note also that many earlier repo files were applied under *different* version
timestamps than their filenames (e.g. repo `20260724000000_task_module_v1.sql`
landed as live version `20260723171555`). Filename-to-live-version matching is
unreliable across this repo; verify by inspecting the objects themselves.

## Why it matters

`supabase db push` compares the migration table, not the schema. Because
`20260731120000_atomic_discharge_resident.sql` has no row, a push would
**replay it**, which would:

1. `DROP` the live 5-arg `discharge_resident` (the migration does this
   deliberately — PostgREST cannot resolve two same-named overloads).
2. Install a 3-arg replacement with different semantics: billing is removed
   from discharge entirely and moved into a separate
   `generate_discharge_final_invoices()` sweep.
3. Require `NOTIFY pgrst, 'reload schema';` before discharge works again.

Any caller still passing `p_bill_through` / `p_reason` would start failing. That
is a real behavior change to a live operation that nobody has signed off on, and
it would ride along silently with an unrelated push.

## What to do

- **Do not `supabase db push`** until this is resolved.
- Apply new migrations **individually and directly** (MCP `apply_migration` or
  the Supabase dashboard), which is how the reconcile sweep was applied. This is
  the path `20260810120000_unbilled_since_start_sweep.sql` expects.
- Resolve the atomic discharge file deliberately, as its own reviewed change —
  either apply it on purpose (with the PostgREST reload and a check of every
  `discharge_resident` call site), or record a migration row for it if the
  decision is that it should never ship. That call belongs to Troy, not to a
  drive-by push.

## Unrelated data-hygiene finding

Six `accounting_invoice` rows have `period_start > period_end` from year typos
in legacy imports, and will raise `range lower bound must be less than or equal
to range upper bound` in any range-based query over invoice periods:

| Number | period_start | period_end |
|---|---|---|
| `197` | 2028-02-01 | 2026-02-28 |
| `11200602` | 2026-06-01 | 2025-06-30 |
| `191-CD` | 2026-02-01 | 0226-02-28 |
| `220808153` | 2028-02-01 | 2026-02-28 |
| `1000330-SC` | 2026-05-01 | 0026-05-31 |
| `253` | 2026-03-16 | 2026-03-03 |

`detect_unbilled_since_start` excludes inverted rows defensively rather than
failing on them, but the underlying rows should still be corrected.

# Proof: a stalled run restarts itself

Run `01_rollback_test.sql` **in one batch, after the text of
`supabase/migrations/20261202080000_recover_stalled_runs.sql`**, on live. The
batch always ends in `RAISE EXCEPTION`, so everything — all three
`create or replace function` statements included — rolls back.

Measured on live 2026-12-02 against the four really stalled implementations
(TKT-01027, TKT-01039, TKT-01056, TKT-01060): **7 passed, 0 failed**, and
afterwards `ai_dev_link_is_released` / `ai_dev_recover_stalled_runs` did not
exist on live and no link carried the recovery marker.

| # | Check |
|---|---|
| 1 | **before** recovery the dispatcher sees **0** candidates — this is the stall |
| 2 | the dry run finds all four |
| 3 | the dry run changes nothing |
| 4 | **after** recovery the dispatcher sees **4** candidates, by ticket number |
| 5 | all four threads are returned to `engineering_status = 'assessed'` |
| 6 | the release predicate honours the old reason and the new one, and nothing else |
| 7 | an immediate second sweep recovers nothing (`last_event_at` was just bumped) |

## Two things the proof caught, both of which would have made this useless

**Superseding the link is not enough.** `ai_dev_implement_candidates` only
considers a thread whose `engineering_status` is `'assessed'`, and a stopped
implementation leaves it on `'in_progress'`. The first run of this proof
superseded all four links and the candidate list **stayed empty**. The sweep now
resets the status too.

**The old exemption was a literal string comparison.** A superseded
implementation only stopped blocking its thread when its `failure` was exactly
`'Report path review cleared this stopped implementation under the automatic
billing policy.'` — the sentence migration `20261130162657` happened to use. Any
other release reason blocked forever, so the only way to be re-dispatched was to
copy that sentence and state the wrong reason. It is now one shared predicate,
`public.ai_dev_link_is_released`.

## Earlier run, worth keeping

An earlier pass of this proof reported `FAIL dry run found nothing` with a
30-minute idle window. That was correct behaviour, not a bug: `clear_stale_protection`
had set `last_event_at = now()` on those links about ten minutes earlier, so the
sweep rightly refused to race what looked like a fresh run. The committed proof
uses the 5-minute minimum, which matches the real idleness.

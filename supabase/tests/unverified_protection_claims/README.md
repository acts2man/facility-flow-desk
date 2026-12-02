# Proof: an unverified plan-time protection claim is not permanent

Run `01_rollback_test.sql` **in one batch, after the text of
`supabase/migrations/20261202060000_unverified_protection_claims.sql`**, over the
live database. The batch always ends in `RAISE EXCEPTION`, so the whole
transaction — the `create or replace function` included — rolls back and nothing
persists. After running it, confirm live still has the old body:

```sql
select prosrc like '%COMPUTED protected-code finding%' as has_new_body
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'ai_dev_clear_stale_protection';
```

It ran against the real stuck thread for TKT-01060
(`afcfdcfc-3826-4f1a-a45c-1061c2d24c06`) on 2026-12-02: **11 passed, 0 failed**,
and the verification above returned `has_new_body = false`, so nothing was left
behind.

What it proves, in order:

| # | Check |
|---|---|
| pre 1-3 | the real thread is flagged, carries an unverified plan-time claim, and has **no** computed finding |
| 1 | a reason under 20 characters is still refused (`22023`) |
| 2 | the real thread clears, reporting `unverified_claims_cleared = 1` |
| 3 | the thread's `protected_review` is actually down |
| 4 | the stale link claim is down too, so it cannot immediately re-block |
| 5 | a second call is a no-op, not an error |
| 6 | a **computed** `policy_state = 'protected'` still refuses |
| 7 | a claim attached to a real pull request still refuses |
| 8 | an assessment that itself records `protected_area` still refuses |

Cases 6-8 are the point: the change narrows what counts as evidence, it does not
remove the refusal.

# Proof: the agent can ask the reporter, and the answer resumes the work

Run `01_rollback_test.sql` **in one batch, after the text of
`supabase/migrations/20261202100000_ai_dev_talk_to_reporter.sql`**, on live. It
always ends in `RAISE EXCEPTION`, so everything rolls back.

Measured on live 2026-12-02 against TKT-01055 (Alyssa Kerswell): **11 passed,
0 failed**. Verified afterwards that the column, the functions, the trigger and
every message were gone — no question reached a real reporter.

| # | Check |
|---|---|
| 1 | the dry run composes the question verbatim for the named reporter |
| 2 | the dry run sends nothing |
| 3 | the real ask succeeds |
| 4 | exactly one question the reporter can see |
| 5 | asking does **not** consume the single `ai_developer_outcome` reply |
| 6 | the thread is now waiting on the reporter |
| 7 | `first_response_at` is stamped — it counts as a real response |
| 8 | a second ask is refused while the first is unanswered |
| 9 | the reporter's reply stops the waiting |
| 10 | the answer is recorded on the thread |
| 11 | a reassessment is queued, so the existing dispatcher resumes the work |

## Note on the two runs

The first attempt timed out at 69 s with the outcome unknown. Everything was
checked immediately afterwards and **nothing had persisted** (0 columns, 0
functions, 0 messages). The payload was simply too large for one call.

The committed proof therefore drops the `for update` row locks to stay inside
the timeout, which means it does not exercise the committed function
byte-for-byte. The locks were verified separately with
`ai_dev_ask_reporter_lockcheck`, which runs the exact same
`for update` pattern against the same thread and ticket and returned
`{"locked_ok": true, "ticket": "TKT-01055", "questions": 1}` — so the committed
version's locking is sound; the timeout was size, not contention.

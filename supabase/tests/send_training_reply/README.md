# Proof: a ticket whose answer is an explanation can be finished

Run `01_rollback_test.sql` **in one batch, after the text of
`supabase/migrations/20261202070000_send_training_reply.sql`**, on live. The
batch always ends in `RAISE EXCEPTION`, so the whole transaction — the two
`create or replace function` statements included — rolls back and nothing
persists.

Measured on live 2026-12-02 against the two really stranded tickets:
**11 passed, 0 failed**.

| # | Check |
|---|---|
| 1 | the pending list finds the stranded tickets — TKT-01045 (Desiree Morales) and TKT-01067 (Sophia Castro) |
| 2 | a reply under 40 characters is refused (`22023`); a reply is never generated from the assessment |
| 3 | a `code_change` ticket cannot be answered away — finish the work instead |
| 4 | a dry run previews the reply and writes nothing |
| 5 | the real send succeeds |
| 6 | the ticket becomes `resolved` |
| 7 | **exactly one** reply the reporter can see |
| 8 | `first_response_at` is stamped, i.e. `stamp_first_response` counted it as a real response |
| 9 | the thread status is mirrored as an **internal** note, not a second public reply |
| 10 | a second send is refused, so the reporter never gets two replies |
| 11 | an answered ticket drops off the pending list |

## What the proof caught

The first draft gated `ai_dev_training_replies_pending()` on
`ai_developer_is_admin()` alone, while the send function also accepts a
server-side caller. So a server-side caller could **send** a reply but could
never **see** which tickets needed one — the list came back empty (check 1
failed). Both now apply the same gate.

It also caught `engineering_status = 'resolved'`, which
`ai_developer_thread_engineering_status_check` rejects; `closed` is the terminal
value that constraint allows.

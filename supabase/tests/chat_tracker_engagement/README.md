# Proof: the AI developer works the Chat Tracker, and you can take a chat back

Run on live, after the migration's text, in a transaction that always ends in
`RAISE EXCEPTION`. Run in two parts to stay inside the MCP call timeout.

**Part 1 — import** (`01_import_rollback_test.sql`): 8 checks, measured
2026-12-02, **7 passed / 1 failed**, and the failure was real — see below.

**Part 2 — engagement** (`02_engagement_rollback_test.sql`): 12 checks,
**12 passed / 0 failed**:

| # | Check |
|---|---|
| 1 | insert/update counted correctly on an empty table |
| 2 | a second import counts 2 updates, 0 inserts |
| 3 | a chat marked `done` is not picked up |
| 4 | the brief carries the chat as **context, explicitly not as approval** |
| 5 | engage creates the thread |
| 6 | the thread is its own kind (`source = 'chat_tracker'`) |
| 7 | while engaged, the agent is not blocked |
| 8 | a second engage does not create a second thread |
| 9 | disengage succeeds |
| 10 | **the gate closes immediately on disengage** |
| 11 | the thread records that a person took it back |
| 12 | the agent **cannot re-take** a chat a person paused |

## What the proof caught

**The import counter lied.** The first run reported `inserted: 0, updated: 3`
on an **empty table**. The rows landed correctly, but `FOUND` is true after
`INSERT ... ON CONFLICT` whether it inserted or updated, so every import read as
an update. Fixed with `returning (xmax = 0)`, which is true only for a fresh
insert.

**`imported_by` is NOT NULL** and a server-side caller has no `auth.uid()`, so a
sync run failed on its first row. It now falls back to `ai_dev_assess_owner()`,
the system actor the rest of the pipeline already uses.

**One real chat breaks the URL CHECK.** `c_e64f0f8f` ("Check vendor visibility
issue") carries `url: ""`, and an empty string is not NULL, so it fails
`source_url ~ '^https://claude[.]ai/...'`. The importer converts blank to NULL
instead of refusing the record.

# send-collections-reminders — rollback copy of LIVE v25

Verbatim download of the live function from Supabase project `ntkmjjfjlipdqxkykrtw`, taken 2026-11-30 with
`get_edge_function` (slug `send-collections-reminders`, **version 25**, `verify_jwt: true`, platform bundle digest
`ezbr_sha256 = cfdb1af4aac9513e7712645f312e12f44ca35997e5814dbabd866ff80cfbedad`; a bundle digest, not a file hash).

The `.txt` suffix keeps it out of the lint, type-check and test globs. To restore, copy it back to
`supabase/functions/send-collections-reminders/index.ts` and deploy with JWT verification ON.

| file in this folder | path in the function bundle | sha256 |
|---|---|---|
| `send-collections-reminders__index.ts.txt` | `send-collections-reminders/index.ts` | `2e88908ebaeb105da6eea4a80ebcbbc1892c11c9570b94f25f33f8c6a6009b0d` |

The three shared files in the live bundle (`_shared/collectionsReminderGuards.ts`, `_shared/billingAlerts.ts`,
`_shared/resendOutcome.ts`) are not changed by the fix and are byte-identical to the copies in
`../send-invoices-v100-live/`. The fix only ADDS `_shared/collectionsReminderAuth.ts`; rolling back means deploying the
old `index.ts` (it does not import the new file), so the new file can stay in the bundle or be dropped.

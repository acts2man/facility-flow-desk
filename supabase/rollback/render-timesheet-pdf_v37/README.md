# render-timesheet-pdf v37 (rollback copy)

The exact source of `render-timesheet-pdf` **version 37** as deployed on
project `ntkmjjfjlipdqxkykrtw`, read with the Supabase MCP `get_edge_function`
on 2026-10-17, before the auth lock-down. Deployed with `verify_jwt = false`,
entrypoint `index.ts`.

| file | sha256 (matches the deployed bytes) |
|---|---|
| `index.ts` | `3200b867c4b63e5441e2104f96d3a29f1cfd93eb29a588fa264ff7cf8a61f03d` |
| `_shared/caregiverEmails.ts` | `a35f265fde43428eb97116d2baa427fa780e5e2e65fddfc226e51af094c9db0f` |

`index.ts` imports `./_shared/caregiverEmails.ts` (the flat layout the MCP
deploy used), so this folder deploys as is. Nothing reads these files; they
exist only to redeploy v37 if the lock-down has to be undone.

**This version has no caller check:** anyone holding the public anon key gets
any caregiver's pay-period PDF, rates included. Roll back only to restore
service while a fix is prepared.

Rollback (Supabase MCP): `deploy_edge_function` with
`project_id = ntkmjjfjlipdqxkykrtw`, `name = render-timesheet-pdf`,
`entrypoint_path = index.ts`, `verify_jwt = false`, and the two files above
(`index.ts`, `_shared/caregiverEmails.ts`) with their contents unchanged.

# render-payment-receipt: rollback copy of the live function (v66)

Edge functions in this repo are **deployed by hand**. This function is not declared in `supabase/config.toml`, so a merge
never deploys it. This folder keeps the body that is live **today**, so a hand-deploy of the gated version can be undone.

## What was live when this was saved (read with the Supabase tool, 2026-11-29)

| Fact | Value |
|---|---|
| Project | `ntkmjjfjlipdqxkykrtw` |
| Function / version | `render-payment-receipt`, version **66**, `verify_jwt = true` |
| `updated_at` | 1783027696288 ms (2026-07-02 21:28:16 UTC), unchanged by the version bump from 65 |
| Platform `ezbr_sha256` | `b637790ac67ffb8480c85156a8b74ef64386b025b01851059ef84abec2235a64` |
| Files in the deployed bundle | one: `index.ts` (no `_shared` imports) |
| SHA-256 of the saved body (`render-payment-receipt.v66.live.ts.txt`) | `dce7ed3352685916db221265c43af8d555a0d6a0b29a4657778a1b0a2dcbc22c` |

The saved body is, byte for byte, `supabase/functions/render-payment-receipt/index.ts` as committed in `9a89143b`
(2026-07-02), **except** that the Supabase tool returns the body without the final newline and the saved copy keeps it
that way. To re-check:

```bash
git show 9a89143b:supabase/functions/render-payment-receipt/index.ts | head -c -1 | sha256sum   # expect dce7ed33...cc22c
sha256sum supabase/rollbacks/render-payment-receipt.v66.live.ts.txt                              # expect dce7ed33...cc22c
```

The platform `ezbr_sha256` is a hash of Supabase's compiled bundle, not of the source, so it cannot be recomputed from
this file; it is recorded only so you can tell, from `list_edge_functions`, whether the live function is still this one.

## What the live v66 does (and why the gated version replaces it)

No caller check beyond the gateway's `verify_jwt`, which accepts any valid project JWT, the public anon key included. It
reads `accounting_payment`, `accounting_invoice`, `resident`, `facility` and `payer_alias` on the service-role key and
returns the receipt for any payment id it is given.

## Hand-deploy the gated version (only after the owner says go)

1. Merge this PR. (Merging deploys nothing.)
2. From a checkout at the merge commit, with the Supabase CLI logged in to the project:
   `supabase functions deploy render-payment-receipt --project-ref ntkmjjfjlipdqxkykrtw`
   Do **not** pass `--no-verify-jwt`; keep the gateway check on. The bundle pulls in `_shared/receiptAccess.ts`,
   `_shared/triageAccess.ts` and `_shared/paymentKind.ts`.
3. Confirm with `list_edge_functions`: version 67 or higher, `verify_jwt: true`.
4. Do not add a `[functions.render-payment-receipt]` block to `config.toml`: that would make every merge redeploy it.

## Roll back to v66

Use the saved copy as a single-file function. From a scratch directory:

```bash
mkdir -p /tmp/rollback/supabase/functions/render-payment-receipt && cd /tmp/rollback
cp <repo>/supabase/rollbacks/render-payment-receipt.v66.live.ts.txt supabase/functions/render-payment-receipt/index.ts
supabase functions deploy render-payment-receipt --project-ref ntkmjjfjlipdqxkykrtw      # verify_jwt stays on
```

(or the Supabase MCP `deploy_edge_function` with that one file as `index.ts` and `verify_jwt: true`). It has no `_shared`
imports, so nothing else is needed.

**A rollback re-opens the hole**: every signed-in login, and anyone holding the public anon key, can again fetch any
payment's receipt. It also puts back the older receipt content (no fee-row exclusion on split checks, "Received From"
shows the payer label rather than the resident for private-pay payments) and removes the email path, so the Email
Receipt button reports a failure again, as it does on live today. The client hides the Receipt control from non-finance
seats either way.

After a rollback: `list_edge_functions` should show a higher version number and `verify_jwt: true`; the platform
`ezbr_sha256` will differ from the table above because a redeploy rebuilds the bundle.

# send-invoices — rollback copy of LIVE v100

Verbatim download of the live function from Supabase project `ntkmjjfjlipdqxkykrtw`, taken 2026-11-29 with
`get_edge_function` (slug `send-invoices`, **version 100**, `verify_jwt: true`, platform bundle digest
`ezbr_sha256 = ee33ec7306ba0490468af5a0e793501b2b47b008924c2f319d7f68899cdf5b29`; that is a bundle digest, not a file hash).

The `.txt` suffix keeps these out of the lint, type-check and test globs (same convention as
`docs/archive/hold-notification-check.v65.ts.txt`). To restore, copy each file back to the path in its name
(`send-invoices__index.ts.txt` -> `send-invoices/index.ts`, `_shared__X.ts.txt` -> `_shared/X.ts`) and deploy with JWT
verification ON. Full steps: the PR description ("Hand-deploy plan" and "Rollback").

| file in this folder | path in the function bundle | sha256 |
|---|---|---|
| `send-invoices__index.ts.txt` | `send-invoices/index.ts` | `e817f45f4ed17bc8a5504a157ac4f1ec51ab2a1dd9710f0c9d44f5a66dc6d1c4` |
| `_shared__resolveStripeKey.ts.txt` | `_shared/resolveStripeKey.ts` | `4a11ea065ab20ef3c98403884c01bed471bbe7a159b936f2bff7e6723b1b6eee` |
| `_shared__invoiceArrears.ts.txt` | `_shared/invoiceArrears.ts` | `e3a37ab4fcbc3e3ecb4029d2752db4d0590bb9cb73840725468ff9d3a2d36924` |
| `_shared__collectionsReminderGuards.ts.txt` | `_shared/collectionsReminderGuards.ts` | `dee2df5c61e55b5e4610d588eb61c690fd7d45448deca28834e9f9a799f8282f` |
| `_shared__resendOutcome.ts.txt` | `_shared/resendOutcome.ts` | `5cfa9c14b888cd1d31e32cf2ba369b0d81242ab339c0e0c030adf9830d035ddf` |
| `_shared__billingAlerts.ts.txt` | `_shared/billingAlerts.ts` | `c6d3c993ff90334d0932fbbbdea114ae4aceb7a50bb81207c04180760368d5db` |

## Re-verified 2026-11-30

Live `send-invoices` was downloaded again on 2026-11-30 (`get_edge_function`): still **version 100**, `verify_jwt: true`,
bundle digest `ezbr_sha256 = ee33ec7306ba0490468af5a0e793501b2b47b008924c2f319d7f68899cdf5b29` (unchanged). All six files
above are **byte-identical** to this folder (sha256 compared file by file), so this copy is still the correct rollback.
Re-do this comparison before any deploy; if live has moved, stop and refresh this folder first.

## What the gated bundle adds, and what a rollback undoes

The gated version (PR #1253) deploys these six files plus two NEW ones: `_shared/invoiceSendAuth.ts` and
`_shared/crmSendAuth.ts` (imported, never edited). `collectionsReminderGuards.ts` is already in the live bundle.
Rolling back to the files here removes the caller gate: the function goes back to accepting any caller that holds a valid
project JWT, the anon key included. Do it only if the gated version is blocking a legitimate caller, and say so in the PR.
After ANY deploy of this function, `list_edge_functions` must show `verify_jwt: true`.

`send-invoices/index.ts` is byte-identical to `supabase/functions/send-invoices/index.ts` on `main` before this change
(checked with `diff`). `resolveStripeKey.ts` and `invoiceArrears.ts` differ from `main` in comments, whitespace and braces
only: both compile (esbuild parse + minify) to identical output. The other three `_shared` files are byte-identical.

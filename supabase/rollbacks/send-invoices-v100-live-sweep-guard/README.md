# Rollback copy: live `send-invoices` v100 (before the sweep guard)

Verbatim copy of the live function as read on 2026-11-29 with the Supabase `get_edge_function` tool (read-only):
version **100**, `verify_jwt: true`. Each file is stored as `.txt` so nothing here is deployable by accident.
The file name encodes the path: `a__b.ts.txt` is `a/b.ts`.

| File (path in the bundle) | sha256 of the live content |
|---|---|
| `_shared__billingAlerts.ts` | `c6d3c993ff90334d0932fbbbdea114ae4aceb7a50bb81207c04180760368d5db` |
| `_shared__collectionsReminderGuards.ts` | `dee2df5c61e55b5e4610d588eb61c690fd7d45448deca28834e9f9a799f8282f` |
| `_shared__invoiceArrears.ts` | `e3a37ab4fcbc3e3ecb4029d2752db4d0590bb9cb73840725468ff9d3a2d36924` |
| `_shared__resendOutcome.ts` | `5cfa9c14b888cd1d31e32cf2ba369b0d81242ab339c0e0c030adf9830d035ddf` |
| `_shared__resolveStripeKey.ts` | `4a11ea065ab20ef3c98403884c01bed471bbe7a159b936f2bff7e6723b1b6eee` |
| `send-invoices__index.ts` | `e817f45f4ed17bc8a5504a157ac4f1ec51ab2a1dd9710f0c9d44f5a66dc6d1c4` |

## Restore (about 2 minutes)
1. Confirm what is live: `list_edge_functions` shows `send-invoices` and its version.
2. Copy each `a__b.ts.txt` to `a/b.ts` in a scratch folder (`send-invoices/index.ts`, `_shared/*.ts`), check each against the sha256 above, and deploy that bundle **with JWT verification on** (never `--no-verify-jwt`).
3. That reproduces v100's code as a new version number. Confirm with `list_edge_functions`.

Draft PR #1253 carries its own copy of the same v100 files in `supabase/rollbacks/send-invoices-v100-live/`. This directory is separate on purpose so the two PRs cannot conflict.

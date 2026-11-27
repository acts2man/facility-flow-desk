# Retire the `stripe-ping` edge function

**Status:** proposed. Nothing in this PR changes the live project. Deleting the function is a manual step for the owner.

## What it is
`stripe-ping` is a live-only edge function (version 71 when read on 2026-11-26). It is not in `supabase/functions/`, not in `supabase/config.toml`, and not in any migration, doc or test in this repository. It runs with `verify_jwt = false` and has **no check inside**: any caller on the internet can make it call Stripe `GET /v1/balance` with the global `STRIPE_SECRET_KEY` and learn whether that key is live or test.

## Who calls it (checked 2026-11-26)
- Repository: no reference anywhere (grep of `src/`, `supabase/`, `scripts/`, `.github/`, `docs/`).
- Database: none of the 45 `cron.job` commands and no `pg_proc` body mentions it.
- Not checked: Stripe dashboard webhooks, an external uptime monitor, or a person using it by hand. Check those before deleting.

## Why remove rather than add a login
It answers one yes/no question for a key that the per-LLC model no longer uses (each LLC has its own `STRIPE_SECRET_KEY_<LLC code>`; see `_shared/resolveStripeKey.ts`). It is a leftover from the first Stripe test. Adding a login would keep dead code that holds a live key path.

## Steps (owner)
1. Confirm nobody uses it (see "Not checked" above).
2. Delete the live function:
   ```bash
   supabase functions delete stripe-ping --project-ref ntkmjjfjlipdqxkykrtw
   ```
3. If the global `STRIPE_SECRET_KEY` secret is used by nothing else, remove it too. Check first: `stripe-pi-diagnostic` and `stripe-radar-diagnostic` use their own gate and may read it.
4. Verify: `list_edge_functions` no longer shows `stripe-ping`.

## If someone still needs it
Do not redeploy the old file. Add it under `supabase/functions/`, declare it in `supabase/config.toml` with `verify_jwt = true`, and gate it like `stripe-pi-diagnostic` (`_shared/diagToken.ts`). Then delete `src/lib/__tests__/stripePingRetired.test.js`.

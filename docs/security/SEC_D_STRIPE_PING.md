# stripe-ping: unauthenticated, no source in the repo. Recommendation: DELETE it.

Draft, pending owner approval. **This PR changes no code and deploys nothing.** Deleting a live function is a hand action the owner
takes (below); this PR records the evidence, archives the live source for rollback, and pins "nothing in the repo calls it".

## What it is (live v72, `verify_jwt` OFF, created 2026-06-26; verbatim copy of the live source (read via the Supabase MCP, 2026-12-12) in `supabase/rollbacks/edge-functions/stripe-ping.live-v72.index.ts.txt`)

A 25-line diagnostic: reads the global `STRIPE_SECRET_KEY` secret, calls `GET https://api.stripe.com/v1/balance`, and returns whether the
key authenticates and whether it is a LIVE or TEST key. It has no source in this repo, no auth check, no caller check and no CORS
handling. Anyone on the internet who knows the project URL can call it.

What a stranger learns / can do: whether a global Stripe key is configured, whether it is valid, whether it is LIVE or TEST, and Stripe's
own error text on failure (`d?.error?.message || d`: when Stripe's reply has no `error.message` the WHOLE reply body is returned).
Stripe's "invalid API key" message normally quotes only a redacted key fragment, but that was not verified here, and the fall-through
returns whatever Stripe sends. It cannot move money (balance read only) and returns no balance figures. It is still an unauthenticated
probe of a payment credential, each call spends a Stripe API request, and it does not catch a failed `fetch` or a non-JSON reply (it
throws, so a caller sees a platform error page).

## Is anything calling it? (checked 2026-12-12, all read-only)

| Check | Result |
|---|---|
| repo: `rg stripe-ping` over `src/`, `supabase/`, `scripts/`, `docs/`, `.github/` (all file types) | 0 hits outside this PR (the pinning test searches `src`, `supabase`, `scripts`, `.github` and `docs`) |
| pg_cron: any `cron.job.command` containing `stripe-ping` | 0 of all jobs |
| database functions: any `public` function body containing `stripe-ping` | 0 |
| triggers: any trigger definition containing `stripe-ping` | 0 |
| edge function logs, last 24 h (the log tool's window), requests to `stripe-ping` | 0 |
| other edge functions' live source | not read (only the repo copies were searched) |

Not checked: calls older than 24 h (the log tool's window), third-party callers (Stripe dashboard, uptime monitors, bookmarks, a
person's `curl`), and the other hand-deployed functions whose live source is not in the repo. The repo's Stripe code resolves a PER-LLC key
(`STRIPE_SECRET_KEY_<LLC code>`, `supabase/functions/_shared/resolveStripeKey.ts`), not the global `STRIPE_SECRET_KEY` this function
reads, so the global secret may not be set at all (secrets cannot be listed from here; not verified). If it is unset, the function
only answers "STRIPE_SECRET_KEY not found".

## Recommendation

**Delete the function.** It has no caller, no source of truth and no owner, and the per-LLC model has no use for a global-key probe.
`stripe-key-audit`, `stripe-pi-diagnostic` and `stripe-radar-diagnostic` are live with `verify_jwt` ON (read from the function list 2026-12-12); their source was not reviewed for this PR.

### How (owner, by hand; not done here)
1. Re-check the last days' logs for `stripe-ping` in the Supabase dashboard (the window here was 24 h).
2. `supabase functions delete stripe-ping --project-ref <ref>` or Dashboard -> Edge Functions -> stripe-ping -> Delete.
3. Verify `list_edge_functions` no longer shows it.
4. If a global `STRIPE_SECRET_KEY` secret exists and nothing else reads it (the per-LLC code does not), consider removing it too, so a
   forgotten copy of this probe cannot use it. Secrets cannot be listed from here; check in the dashboard. Do not remove it before
   confirming no live function (hand-deployed ones included) reads `STRIPE_SECRET_KEY`.

### Rollback
Redeploy the archived source with `verify_jwt` as it was (OFF): copy `stripe-ping.live-v72.index.ts.txt` to
`supabase/functions/stripe-ping/index.ts` and `supabase functions deploy stripe-ping --no-verify-jwt`. (Better: redeploy it with
`verify_jwt` ON.)

### If the owner would rather KEEP it, lock it
**`verify_jwt` ON alone does NOT lock it.** The public anon key is a valid JWT, and anyone can read it from the website's bundle, so
the platform check passes for the whole internet. The lock has to be inside the function: require a signed-in, active administrator
(`Authorization` is a user session token, not the anon key, and `user_profile.role = 'admin'` or primary functional role
`app_manager`) before reading the secret, using the same `looksLikeUserSessionJwt` + `auth.getUser` + profile pattern as
`_shared/receiptAccess.ts`; wrap the Stripe call so a failure returns a fixed message, never Stripe's body. Both the code and the
deploy are hand actions, so neither is done in this PR.

## Found while checking: `stripe-key-audit` has the same weakness, and reports more (NOT changed here; owner decision)

Read from the live source (v20, `verify_jwt` ON, no source in this repo) on 2026-12-12: `stripe-key-audit` has **no check of who
is calling inside the function**. `verify_jwt` ON only requires a valid JWT, and the public anon key is one. So anyone holding the
anon key (it ships in the site's JavaScript) can call it and receive, for every LLC, the LLC name, the Stripe account id (`acct_...`),
the key type and whether each secret key is accepted and LIVE or TEST. It moves no money and returns no key, but it is a roster of
the organisation's Stripe accounts. It needs the same decision as `stripe-ping`: delete it if unused, or add an in-function
administrator check. `stripe-pi-diagnostic` and `stripe-radar-diagnostic` (also `verify_jwt` ON, no source in the repo) were not read
and should be checked for the same pattern. Their live source has to be read before anything is claimed about them.

## Not tested / limits

Nothing was executed against Stripe or the live function (calling it would itself probe the key). The proof here is the search
evidence above, pinned by `src/lib/__tests__/stripePingNoCaller.test.js` (fails if a caller appears in the repo or in `docs/`, or if a source
file named `stripe-ping` is added without this decision being revisited).

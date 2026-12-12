# resend-inbound: constant-time signature, timestamp tolerance, replay ledger, no filter injection

Draft, pending owner approval. `resend-inbound` is **not** in `supabase/config.toml`: deploy BY HAND after the migration is applied.
`verify_jwt` stays OFF (Resend/Svix cannot send a JWT; the Svix signature is the gate). This PR does not change it.

## Findings (read from the source before changing anything)

1. `verifySvix` compared signatures with `===` inside `.some()` (not constant time) and checked **no timestamp**, so a captured
   signed request stayed valid forever.
2. No `svix-id` replay protection for `email.received` (a replay stored the email twice). Outbound delivery events were already
   idempotent in `record_email_delivery_event` by svix id.
3. `communication_thread ... .or(`contact_email.ilike.${fromEmail},from_email.ilike.${fromEmail}`)`: `fromEmail` is parsed from the
   inbound email's From header, i.e. **attacker-controlled**. Commas and parentheses add PostgREST filter terms, and `%` / `_` are
   ILIKE wildcards, so a crafted From could attach the attacker's email to another caregiver's workforce thread. The `llc_sender` and
   `user_profile.inbox_email` lookups took the To address as an unescaped ILIKE pattern.

## Changes

- `_shared/resendWebhook.ts`: `verifySvixSignature` (HMAC-SHA256 as before; only `v1,` entries; every entry compared with a
  constant-time byte compare; timestamp must be whole seconds within 5 minutes either way), `escapeLike`, `isPlainEmail`
  (which also rejects `*`: PostgREST treats `*` in like/ilike values as `%` and it cannot be escaped, so `*@gmail.com` would otherwise
  match other people's addresses), `isStaleUnfinishedClaim`.
- Replay ledger `public.resend_webhook_seen` (migration `20261212191200`): the function claims each svix-id before processing
  (`insert`; unique violation = replay, answered 200 `duplicate`, not processed). A failed attempt (outbound RPC error) deletes its
  claim so Svix's retry of the same id is processed. Ledger unavailable = 503 and nothing is processed (Svix retries). Rows older
  than 48 h are pruned by the function (5% of calls); anything older than the tolerance is already refused by the timestamp check.
  A finished run stamps `completed_at`. **A run that died** (timeout, kill) leaves an unfinished claim; after 3 minutes
  (`STALE_CLAIM_SECONDS`) a later delivery of the same id (Svix retries with a fresh timestamp) takes it over with one conditional
  UPDATE (only one racer wins) instead of being dropped as a replay. Without this the replay guard made `email.received` at-most-once
  and a crashed run silently lost the email (found by independent review). A claim younger than 3 minutes is still treated as
  possibly running, so a quick retry cannot double-process. A COMPLETED claim is never retaken.
- The workforce thread lookup is two queries with an escaped literal pattern and the newest wins; no `.or()`. An address that is not
  a plain single address searches nothing (a new thread is opened, as for any unknown sender). To-address lookups escape too.

## Who can read / write the new table, and how it was tested

Read and write: **only `service_role`** (the function's key), with exactly select / insert / update / delete. RLS is on with no policy; `anon`,
`authenticated` and PUBLIC hold no privilege, and `service_role` no truncate/references/trigger. Proven with real roles on a throwaway
cluster: `runuser -u postgres -- bash scripts/verify-resend-webhook-replay-sql.sh` (16 PASS: grants, RLS, denied select/insert/delete/
truncate per role, duplicate claim = 23505, release, prune, idempotent apply, rollback). `lint-secure-by-default`, `lint-definer-grants`
and `lint-migrations` pass.

## Callers inventory

Only Resend (Svix) calls this endpoint (webhook configured in the Resend dashboard; CLAUDE.md names it as the inbound endpoint). No
repo code, cron job or database function calls it. `record_email_delivery_event`'s only caller is this function.

## Deploy order (hand deploy)

1. Merge (the migration applies on merge). Verify: `select to_regclass('public.resend_webhook_seen');` is not null.
2. Diff live `resend-inbound` (v81 on 2026-12-12) against `supabase/rollbacks/edge-functions/resend-inbound.before-hardening.index.ts.txt` (a copy of `main`'s previous file, NOT byte-checked against live; the reviewer found the structure the same) and re-base if live moved; deploy the new file with `verify_jwt` OFF.
3. Check the function logs for 401s from Resend (would mean clock skew > 5 min or a signature problem) and 503 `replay_ledger_unavailable`.

## Rollback

Redeploy `supabase/rollbacks/edge-functions/resend-inbound.before-hardening.index.ts.txt` FIRST, then run
`supabase/rollbacks/20261212191200_rollback_resend_webhook_replay_ledger.sql`.

## Not tested / limits

- No Deno runtime or live Resend here: the handler runs under vitest with a fake supabase-js. Signature vectors are generated with
  node's HMAC, not captured from Resend; Svix's documented format (`v1,<base64>`, 5 minute tolerance) is assumed to match.
- Concurrency: two simultaneous deliveries of one id rely on the unique index (proved in SQL), not on a race test in the function.
- If the release after a failed attempt itself fails, the claim stays unfinished and is retaken after 3 minutes (see above) rather than lost.
- Not run: the takeover against a real Svix retry schedule (assumes retries re-sign with a fresh timestamp and arrive after the first run ended or died).
- A malformed `RESEND_WEBHOOK_SECRET` now answers 401 `bad_secret` rather than 503/500 (still fails closed).
- Ledger ordering: stamped `20261212191200` (live max read `20261212191000` on 2026-12-12; earlier stamps `...180100`, `...191000` fell behind). It follows area G (`...191100`) and precedes area C (`...191300`), all below the bucket stack (`...194700`). Re-check the ledger right before merging and re-stamp if it moved (section 0A rule 3).
- Inbound attachment downloads and the rest of the inbound routing are unchanged and out of scope.

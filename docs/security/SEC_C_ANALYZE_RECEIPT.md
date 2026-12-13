# analyze-receipt: bind the file to the receipt request and the caller; cap the paid model calls

Draft, pending owner approval. `analyze-receipt` is **not** in `supabase/config.toml`: deploy BY HAND, after the migration is applied.
`verify_jwt` stays OFF (unchanged; this PR does not touch it). The function now checks the caller's session token itself.

## Findings (read from the source)

1. `receipt_path` was any object in the private `billing-documents` bucket. The function downloaded it with the service key and
   returned what Claude read from it (merchant, total, a one-line summary). A holder of ANY open receipt token could read any
   billing document in the bucket (invoices, statements) one summary at a time.
2. Nothing identified the caller beyond the submission token, and nothing limited how many paid Anthropic calls a login or a token
   could make.

## Base of this change: the LIVE function, not `main`'s copy

An independent review found `main`'s `analyze-receipt/index.ts` is OLDER than what is live (v67: its prompt folds tax / CRV into
the product category, never suppresses coding on a mismatch, says suggested lines must sum to the RECEIPT total, `max_tokens` 2000;
`main` says "CHARGE amount" and 1500). Deploying a file built on `main` would have silently reverted live behaviour. So
`supabase/functions/analyze-receipt/index.ts` is now the live v67 source (read 2026-12-12) plus exactly three marked additions
(`// sec-C 1`, `2`, `3`), and the rollback file is the unmodified live v67. `analyzeReceiptLiveParity.test.ts` fails if a live line
disappears or if the file grows anything else. **Still diff against live right before deploying** (this was read once, by MCP).

## Changes

- Caller (checked first, before the body is read): must present a signed-in, **active** CRM login's session token (`authorizeAnalysisCaller`). The page already needs one:
  `/submit-receipt` is inside the signed-in app and `receipt_submission_get` raises "sign in required" for anyone else. Refusals use
  the existing `invalid_token` 401 answer.
- `receipt_path` must be exactly `receipts/<receipt_pending.id>/<one file>` (`boundReceiptPath`), the path `ReceiptSubmission.jsx`
  uploads to; a full public URL of that file still works. Traversal, encoded traversal, double slashes, backslashes, control
  characters, nesting, another request's folder and any other folder are refused before a download. The path is decoded ONCE; anything
  still holding `%` (double encoding such as `%252e%252e`), `?` or `#` after that is refused, not decoded again.
- Cost limit: `public.receipt_analysis_claim(...)` is called BEFORE each model call: 30 per login per hour, 10 per receipt request
  per day, 300 per day overall (constants in `_shared/receiptAnalysisAccess.ts`). Over the limit: 429 and no model call. Claim
  function missing or erroring: 503 and no model call (fails closed). The page treats any non-ok answer as "code it manually".
- "Caller" means any active CRM login holding the receipt's submission token. The token is the permission to analyse that request;
  the function does not check that the caller is the person the pending row was issued to.
- The page sends `receipt_base64` (the bytes in memory), never `receipt_path`, so the real screen only needs the caller check
  and the claim. Verified in `src/pages/ReceiptSubmission.jsx` (`runAnalysis`).

## Who can read / write the new objects, and how it was tested

`receipt_analysis_log`: only `service_role` (select, insert, delete); RLS on, no policy, no privilege for anon / authenticated / PUBLIC.
`receipt_analysis_claim`: SECURITY DEFINER, executable by `service_role` only (PUBLIC, anon, authenticated revoked), serialised with an
advisory lock. Proven with real roles on a throwaway cluster: `runuser -u postgres -- bash scripts/verify-receipt-analysis-limit-sql.sh`
(21 PASS: grants, denied access per role, each limit, refused claims write nothing, bad arguments, windows, pruning, idempotent apply,
rollback). The three migration lints pass.

## Callers inventory

| Caller | Sends | After |
|---|---|---|
| `src/pages/ReceiptSubmission.jsx` `runAnalysis` (`supabase.functions.invoke("analyze-receipt")`) | user session token, `submission_token`, `receipt_base64`, `media_type` | works; one claim per analysis |
| anything else (repo search: `rg analyze-receipt`) | none found in `src`, `supabase`, `scripts`; `docs/agent/ANTHROPIC_API_AUDIT.md` mentions it | n/a |
| a caller with the anon key / no session / inactive login | n/a | 401 `invalid_token` |

## Deploy order and rollback

1. Merge (migration applies on merge); verify `select to_regprocedure('public.receipt_analysis_claim(uuid,uuid,integer,integer,integer)')` is not null.
2. Diff live `analyze-receipt` against `supabase/rollbacks/edge-functions/analyze-receipt.live-v67.index.ts.txt` (it should be identical);
   if live has moved on, re-base the three guards on the new live source first. Deploy with `verify_jwt` unchanged (OFF).
3. Rollback: redeploy `supabase/rollbacks/edge-functions/analyze-receipt.live-v67.index.ts.txt` first, then run
   `supabase/rollbacks/20261212191300_rollback_receipt_analysis_cost_limit.sql`.

## Ledger ordering
Migration stamp `20261212191300` (live max read `20261212191000` on 2026-12-12; earlier stamps `...180200`, `...191100` fell behind). Order of the
re-stamped PRs: area G `...191100`, area B `...191200`, this one, all below the bucket stack (`...194700`). Re-check the live ledger right
before merging and re-stamp if it moved (section 0A rule 3).

## Not tested / limits

- No Deno runtime and no Anthropic call here: the handler runs under vitest with a fake supabase-js and a stub fetch.
- That the page's `invoke` really carries the user's access token (supabase-js does this when a session exists) was read, not run.
- The per-login limit keys on the login, not on an IP; a shared login is one budget. The three limits are judgement calls, easy to change.
- The submission token itself is unchanged (a random UUID; whoever holds the link and a CRM login can analyse).

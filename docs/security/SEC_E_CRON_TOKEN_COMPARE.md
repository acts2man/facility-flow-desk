# Area E: constant-time cron-token compare (5 functions)

Draft, pending owner approval and an independent review. **A merge deploys none of these** (none is in `config.toml`): each is a
hand deploy, so nothing changes in production until someone deploys it. `verify_jwt` is NOT changed on any of them (all stay OFF,
as live has them: the pg_cron jobs send no login).

## The change
`opts?.cron_token !== CRON_TOKEN` (or `body?.cron_token === CRON_TOKEN`) is a plain string compare that stops at the first
different character. Replaced by `cronTokenMatches(presented, secret)` (`supabase/functions/_shared/cronToken.ts`):

- an unset or empty secret authorises nothing (the existing 500 `server_misconfigured_no_cron_token` still comes first where it did);
- the presented value must be a non-empty string (a number, array, object, `null` never matches);
- it looks at every position of the longer string and folds the length difference into the result: no early exit, no separate
  wrong-length return. It never logs either value, and no secret is read, written or rotated here.

| Function | Gate before | Gate after | Repo source |
|---|---|---|---|
| `send-alert-task-emails` | `opts?.cron_token !== CRON_TOKEN` | `!cronTokenMatches(opts?.cron_token, CRON_TOKEN)` | yes |
| `send-timesheet-reminders` | same | same | yes |
| `send-period-recaps` | `CRON_TOKEN !== "" && body?.cron_token === CRON_TOKEN` | `cronTokenMatches(body?.cron_token, CRON_TOKEN)` | yes |
| `task-reminder-sweep` | `opts?.cron_token !== CRON_TOKEN` | same call; the function is **inlined** in the file | yes (v55 copy; **live is v56**) |
| `deactivate-paid-payment-links` | `opts?.cron_token !== CRON_TOKEN` | same call as the first row | **no: vendored here from live v45** |

Behaviour that does not change: responses (401 `unauthorized`, 500 `server_misconfigured_no_cron_token`), the order of checks, the
dry-run paths, the signed-in-user paths of `send-period-recaps` (`preview` / `queue`) and everything after the gate.

## Callers inventory (live `cron.job`, read 2026-12-12, names and schedules only)
| Function | Caller | Schedule | Active |
|---|---|---|---|
| `send-timesheet-reminders` | job 7 `send-timesheet-reminders-5min` | every 5 min | yes |
| `send-period-recaps` | job 8 `drain-period-recaps` (`action: drain`) | every 2 min | yes |
| `task-reminder-sweep` | job 10 `task-reminder-sweep-daily` | 15:00 UTC | yes |
| `deactivate-paid-payment-links` | job 15 `deactivate-paid-payment-links-10min` | every 10 min | yes |
| `send-alert-task-emails` | job 38 `send-alert-task-emails` | 15:50 UTC | yes |

Every job sends `cron_token` (read from Vault by the job) in a JSON body, so a string token keeps working. Not checked: callers other
than cron (a person's `curl`, a dashboard "invoke"); they send the same body shape or are refused as before. The repo has no browser
caller of any of the five (`src/` search).

## Why `task-reminder-sweep` inlines it
It is hand-deployed as ONE file (live has only `index.ts`), and `src/lib/__tests__/taskSweepSendFailure.test.js` loads it from a temp
folder, where a relative `../_shared` import cannot resolve (it failed 15 tests when first imported). `cronToken.test.ts` compares
the inline body with the shared one character for character, so the two cannot drift.

## HAND-DEPLOY NOTES (read before deploying anything)
1. **`task-reminder-sweep`: do NOT deploy the repo file over live.** Live is v56 (updated 2026-12-12); the repo copy's header still
   says "v55 not deployed". I read live v56 and its features match the repo copy (failed-send log, appointment-type skip, walkthrough
   summary, email cap), **but I did not diff them byte for byte** (the tool returns the text to me, not to a file). Before
   deploying: download live, diff against the repo file, and if they differ apply ONLY these two edits to live: add the inline
   `cronTokenMatches` function above `const cors`, and change the one line `if (opts?.cron_token !== CRON_TOKEN)` to
   `if (!cronTokenMatches(opts?.cron_token, CRON_TOKEN))`.
2. **`deactivate-paid-payment-links`**: the file in this PR is the live v45 source **transcribed by me** from the MCP read, with only
   the compare changed and a SOURCE NOTE added to the header comment. Diff it against live before deploying (ignore the header note
   and the new import). Its other import, `../_shared/resolveStripeKey.ts`, is byte-identical to the repo's copy of that file
   (checked). It talks to Stripe with per-LLC secrets; this PR does not touch them.
3. **Diff all five against live before deploying, not just the two above.** `send-alert-task-emails` (live v20), `send-timesheet-reminders`
   (live v58) and `send-period-recaps` (live v55) are hand-deployed too, and live and `main` drift (CLAUDE.md section 11). I did not
   compare their live source with the repo copies (independent review confirmed the gap). Download each live source first and diff it
   against the repo file; if they differ, re-apply only the compare change to live's text.
   The other three import `../_shared/cronToken.ts`, so the deploy must bundle `_shared/` (the deploys that already import
   `../_shared/caregiverEmails.ts` do). Deploy with JWT verification **OFF** (`--no-verify-jwt`), as live has them; a default deploy
   would lock the cron jobs out. Verify with `list_edge_functions` that `verify_jwt` is still false.
4. After each deploy, confirm the next scheduled run returned 200 (not 401) in the function logs. Each job retries on its next tick;
   none is one-shot.
5. **Roll back** by redeploying the previous live source (download it before deploying). The change is a compare only; no data, table
   or secret depends on it.

## What this does NOT fix (reported, not changed)
- The token is still one shared secret across several functions and is sent in a request body; rotating it is a separate runbook
  (`docs/runbooks/cron-token-rollout.md`) and was not touched.
- `send-accounting-exceptions-digest` has the same plain compare and is handled in its own PR (area F), which also changes that
  function's behaviour.
- A JavaScript loop is constant-time in intent, not a proven guarantee (the engine may optimise it); the point is to remove the
  obvious early exit. Network jitter makes remote timing attacks on a long random token impractical either way.

## Tests / what could not be tested
- `_shared/__tests__/cronToken.test.ts`: helper rules, no plain compare left in any of the five, inline copy equals shared.
- `_shared/__tests__/cronTokenGates.handler.test.ts`: the real `index.ts` of all five against a fake Supabase. Right token passes;
  wrong / short / long / empty / missing / non-string tokens are 401 with zero reads; unset and empty secrets never authorise.
- Existing suites that read these files still pass (15 files, 472 tests). Mutation check: restoring a plain compare in one function
  and removing the empty-secret guard in the helper each fail the new tests.
- Not tested: the deployed functions, the real pg_cron calls, Stripe, and actual timing (no timing measurement was attempted).

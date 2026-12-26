# Area F: `send-accounting-exceptions-digest` (caller-controlled `force_real`, addresses in source)

Draft, pending owner approval and an independent review. **A merge deploys nothing** (the function is not in `config.toml`): this is a
hand deploy, and **the secrets below must be set BEFORE the deploy**. `verify_jwt` is NOT changed (stays OFF, as live has it).
`app_config.email_sandbox`, the cron job and every secret value are untouched by this PR.

## What was wrong (live v20 matched the repo apart from comments)
1. `force_real: true` in the request body switched the sandbox off for that call. Anyone able to call the function (a leadership
   login, or anyone holding the scheduler token) could send a REAL email to the production recipient while the sandbox was armed.
2. The production recipient and BOTH sandbox inboxes were personal addresses written into the source (so also into git history and
   into every sandbox email's footer).
3. The scheduler token was compared with `===` (area E).

## What it does now
- Routing is decided by `_shared/digestRouting.ts` from `app_config.email_sandbox` (READ only) and two function secrets:
  - sandbox armed (anything but `off`; a missing row counts as armed) -> ONLY `SANDBOX_REDIRECT_EMAIL`, subject tagged `[SANDBOX]`
    (the same secret `crm-send-messages` and `send-mastercare-report` already use);
  - sandbox `off` -> ONLY `ACCOUNTING_EXCEPTIONS_DIGEST_TO`.
  Each is one address or a comma-separated list of up to 5; anything malformed (header injection, `;`, angle brackets, a 6th
  address, blank) counts as unset.
- **Fail closed:** if the address for the current mode is missing or invalid, a real run answers 503 (`sandbox_redirect_not_configured`
  / `recipient_not_configured`) **before** it scans, so it persists nothing and sends nothing. It never falls back to the other
  address. A dry run reports the routing problem and continues (it only calls the read-only `accounting_exceptions_scan`).
- `force_real` is gone. If a caller still sends it, it is ignored and the response says `force_real_ignored: true`.
- Responses and logs show masked addresses (`a***@example.com`), and the sandbox footer no longer names the production recipient.
- The scheduler token uses `cronTokenMatches` (same file as area E, byte-identical so the two PRs merge cleanly); the
  `CRON_TOKEN ?? TIMESHEET_CRON_TOKEN` fallback is kept as it was (removing it is a rotation-runbook decision, not made here).

## Callers inventory
| Caller | Where | Effect of this change |
|---|---|---|
| pg_cron job 44 `accounting-exceptions-digest-daily`, 15:00 UTC | live `cron.job` (read 2026-12-12) | **inactive** today; when turned on it sends `{mode:'scheduled', cron_token}` and gets the routing above |
| a leadership login posting `{mode:'manual', dry_run?}` | no screen calls it (`src/` search: none) | same routing; cannot force a real send |
| `src/lib/payoutCheckList.js` uses its own `force_real` | a DIFFERENT function (`send-payout-check-list`) | **not changed here**, see "Not fixed" |

## Owner steps (in this order)
1. Set function secrets `ACCOUNTING_EXCEPTIONS_DIGEST_TO` and `SANDBOX_REDIRECT_EMAIL` (names only here; this PR never reads or prints a
   value). `SANDBOX_REDIRECT_EMAIL` may already be set because `crm-send-messages` uses it: check, and make sure it is the inbox you
   want this digest to land in while the sandbox is armed.
2. Diff live against the repo file, then deploy with `--no-verify-jwt` (the cron job sends no login).
3. Before enabling job 44, run a manual `dry_run` as a leadership user and read `routing`.
4. **Behaviour change to know about:** until step 1 is done the function refuses real runs (503). That is intentional; it is inactive
   today, so nothing is lost by the gap.

## Rollback
Redeploy the previous live source (download it first). Nothing else depends on this change.

## Read this before setting the secrets: the sandbox switch is OFF on live
`app_config.email_sandbox` read `'off'` on 2026-12-12 (an independent review read it; this PR never writes it). `force_real` only
mattered while the sandbox was ARMED. With the switch off, every real run already goes to the production recipient, so after
deploying and setting `ACCOUNTING_EXCEPTIONS_DIGEST_TO` **a manual non-dry-run by any leadership login (`executive_director`,
`app_manager`, `it_department`, `compliance_manager`) emails the real recipient and persists scan rows**, with no throttle or
confirmation. That is unchanged behaviour, not a regression, but this PR does not make it safer. Deciding whether manual real sends
should be restricted (for example to the cron token) is an owner decision. Cron job 44 stays inactive.

## Not fixed here (reported)
- This function's sandbox is `app_config.email_sandbox` only. `send-mastercare-report` and `crm-send-messages` also honour the
  `SANDBOX_MODE` / `SANDBOX_REDIRECT_EMAIL` env vars; this one ignores `SANDBOX_MODE` (as before). `SANDBOX_REDIRECT_EMAIL` is
  shared with `crm-send-messages`, which uses the raw string: if it holds a display-name form (`Name <a@b>`) or `;`,
  `parseAddressList` returns null and the digest answers 503 (fails closed) until it is a plain address list.
- `send_failed: ${String(e)}` returns Resend's error text to the caller; not verified that it never echoes an address.
- The dry run still calls `accounting_exceptions_scan` even when the routing is invalid; whether that RPC is read-only was not verified.
- `send-payout-check-list` has the same shape (`SANDBOX_INBOX` of personal addresses in source, a `force_real` honoured from the
  request, called from `src/lib/payoutCheckList.js`). It was not in the task list and a browser screen depends on it, so it is a
  separate decision.
- The leadership check reads `functional_assignment` by email with `ilike`, as before. An email containing `%` or `_` is not escaped
  there (the JWT's email is Supabase-verified, so the risk is a login named with those characters matching another user's row).
  Not changed: out of scope for F.
- The old addresses remain in git history and in the current live function until it is redeployed.

## Tests / what could not be tested
- `_shared/__tests__/digestRouting.test.ts` (routing rules, address parsing, no address literals left in the source).
- `_shared/__tests__/accountingDigest.handler.test.ts` (the real `index.ts` against a fake Supabase and fake Resend: sandbox armed ->
  sandbox only, `force_real` of several shapes ignored, sandbox off -> production only, each missing/invalid address -> 503 with no
  scan and no send and no fall-back, dry run, no `app_config` write, token and leadership auth).
- Mutation checks: adding a fall-back to the production address, and letting `force_real` disarm the sandbox, each fail the tests.
- Not tested: the deployed function, real Resend delivery, real secrets, the RPCs `accounting_exceptions_scan*` (faked).

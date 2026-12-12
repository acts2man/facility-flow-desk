# crm-send-messages: enforce by default, server-side sandbox bypass

Draft, pending owner approval. **Merging deploys nothing**: `crm-send-messages` is not declared in `supabase/config.toml`
(deploy BY HAND, `verify_jwt` stays OFF, see below). Frontend changes go live on merge.

## What changed

1. **Caller check defaults to ENFORCE** (`_shared/crmSendMode.ts`). Before: `(CRM_SEND_AUTH_MODE ?? "log") === "enforce"`, so an
   unset or misspelled secret meant "record what would be refused and send anyway". Now only the exact word `log` turns the
   check off; unset, empty, `enforce`, `off`, `0`, a typo all enforce. A missing secret can never open the function. `log` is
   kept only as an operator break-glass and logs `CRM_SEND_AUTH_LOG_ONLY` on every call.
2. **The sandbox bypass is decided by the server** (`_shared/crmSendBypass.ts`). `bypass_sandbox: true` in the request used to
   skip `SANDBOX_MODE` / `SANDBOX_REDIRECT_EMAIL` for any caller. Now a send skips the sandbox only when ALL hold: the caller
   was accepted; it names a `purpose` in the server's table that is allowed for how it authenticated; From is that purpose's
   one server-known sender; no cc/bcc; at most the purpose's recipient cap; and every recipient is an active
   `user_profile.email`. Otherwise the mail is sandboxed (redirected), never sent to the real address, and the response says
   why (`bypass_denied`). SMS never bypasses.
3. The legacy flag is honoured ONLY for the service key / scheduler token, as purpose `task_reminder` (the hand-deployed
   `task-reminder-sweep` still sends it), and is still subject to the sender, no-cc and active-login checks.
4. Recipient validation reads active profiles and compares in code; no caller-supplied address is put in a PostgREST filter.

## Callers inventory (every path that reaches the function)

| Caller | Credential | Purpose / flag | Result after this change |
|---|---|---|---|
| `src/lib/taskAlertEmails.js` (task alert mail) | signed-in user | `purpose: "task_alert"` (+ legacy flag) | delivered for real: sender `support@`, 1 active login |
| `src/lib/attendanceAlertEmails.js` (Team Leads) | signed-in user | `purpose: "attendance_alert"` (+ legacy flag) | delivered for real: sender `support@`, 2 active logins in one message (both are active `user_profile` rows, read 2026-12-12) |
| `supabase/functions/task-reminder-sweep` (2 call sites) | service key | legacy `bypass_sandbox: true` | still delivered for real via `task_reminder` |
| `supabase/functions/send-alert-task-emails` | service key | none (never bypassed) | unchanged: sandboxed |
| 3 time-off DB functions (`20261126043716`) | scheduler token in body | none | unchanged |
| `ComposeEmailModal`, `ThreadComposer`, `ThreadView`, `CRMInbox`, `InternalComposeModal` | signed-in user | none | unchanged |
| `timesheetLinkResend`, `timecardReject`, `unavailabilityNotify`, `cardReceiptMatch`, `schedulerV7Data`, `invoiceSmsApi` | signed-in user | none | unchanged (sandbox applies, as before) |
| `BackfillCardReceiptsButton` (via `cardReceiptMatch`) | signed-in user | none | unchanged |
| anon key / no credential | none | any | **401 now** (was: sent, logged only) |

Everything in the table that sends from a browser carries a user session, so enforcing does not remove any screen. The
only thing that stops working is a call with no valid credential.

## Rollout order (hand deploy)

1. Diff live (`crm-send-messages` v86 on 2026-12-12) against `main`'s previous file; they are expected to match.
2. Deploy the new `crm-send-messages` with the **same `verify_jwt` (OFF)** (it must stay off: three database functions call it
   with no login). Do not change it.
3. Check logs for `CRM_SEND_AUTH` lines with `ok:false` and a caller you expect; there should be none from a screen.
4. Optionally set the secret `CRM_SEND_AUTH_MODE` to `enforce` (now redundant) or delete it. Never leave it at `log`.
5. After step 2, a follow-up may remove `bypass_sandbox: true` from the two browser callers. It is kept here only so an older
   function (the order of "frontend live on merge, function by hand" can be either) keeps working.

If the frontend merges first: the old function still reads `bypass_sandbox`, so nothing changes. If the function deploys
first: browser callers send `purpose`, so nothing changes.

## Rollback

Redeploy the previous source, kept byte for byte at `supabase/rollbacks/edge-functions/crm-send-messages.before-enforce.index.ts.txt`
(copy it to `supabase/functions/crm-send-messages/index.ts`, with the previous `_shared` files from `git show origin/main~:...`).
Setting `CRM_SEND_AUTH_MODE=log` re-opens the caller check without a deploy but does NOT bring back the client bypass flag.

## Not tested / limits

- No Deno runtime here: the handler is driven under vitest with a fake supabase-js and a stubbed Resend, not on Deno.
- Not run against live. Live `SANDBOX_MODE` / `SANDBOX_REDIRECT_EMAIL` values were not read (secrets).
- Whether `task-reminder-sweep` live (v56) still sends the flag was not diffed; if it was changed to send nothing, its task mail
  is sandboxed after deploy.
- `user_profile` is read through the service key with `limit(1000)`; fine for 17 active logins, would need paging beyond 1000.

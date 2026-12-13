# crm-send-messages: email attachments are files, checked and signed on the server

Draft, pending owner approval. **Merging deploys nothing for the function**: `crm-send-messages` is not in `supabase/config.toml`
(deploy BY HAND, `verify_jwt` stays exactly as it is today, OFF: three database functions call it with no login). The three
composer changes go live on merge. No migration.

## One function, not two
#1476 (draft, "Sec A") also edits `crm-send-messages/index.ts`. This change is **stacked on #1476's branch**
(`claude/sec-a-crm-send-enforce`), so the file in this PR is #1476's plus the attachment change. There is ONE final version of the
function; deploy it once, after both PRs are merged. #1476's tests, caller table and rollback notes are untouched.

## What changed
1. **The composers send files, not links.** `ComposeEmailModal`, `ThreadView` and `ThreadComposer` send
   `attachments: [{ bucket, path, name }]` (helper `src/lib/crmAttachmentRefs.js`). They no longer sign anything for the email.
   A finished attachment that is not one of our own `communication-attachments` files stops the send in the browser with a sentence.
2. **The function decides** (`supabase/functions/_shared/crmSendAttachments.ts`), for every file, in this order:
   own bucket on an allow-list (`communication-attachments` only) and a safe path, else refused;
   the SENDER may read it (Storage is asked with the sender's own token, so the storage read rule is the gate, whatever that rule
   is when this deploys); the service role signs it for **600 seconds**; only that link goes to Resend.
3. **All or nothing, before Resend.** Any file that is refused, not readable by the sender, missing or unsignable fails the whole
   request with `{ error, message, files }` (HTTP 200 like every error of this function; the composers already throw on `{ error }`).
   The message names files by display name only and says "Nothing was emailed." No raw-link fallback exists in the code.
4. **Only a signed-in person may attach files.** A service key or the scheduler token has no sender to check, so it is refused
   (`attachment_not_allowed`). Nothing that calls the function that way attaches storage files today (read from code).
5. **Legacy `attachment_urls` still accepted, never forwarded.** A string in it is parsed; it counts only if it is an `https` Storage
   URL on THIS project in the allowed bucket (any other host/project/bucket is `attachment_invalid`); it is then re-checked and
   re-signed exactly like a ref and the caller's link (and token) is discarded. This is what keeps an old browser tab working
   after the function is deployed.
6. **Logs.** The `COMPOSE payload` log line used to print `attachment_urls` (signed links carry a token). It now prints a count only.
   #1476's note that `attachment_urls` was "not validated" is closed by this change.
7. Up to 20 attachments per email.

## Deploy order (this matters)
- **Function first, then merge this PR, then B2 (#1481).** A NEW frontend sending `attachments` to the OLD function would send the
  email with NO attachment and no error (the old function ignores the field). The new function accepts both shapes, so deploying
  it first is safe with the old frontend.
- Before deploying, download live (v86 at last review) and keep it: that is the true rollback (see #1476's doc).
- Rollback: redeploy the saved live source. With the old function, also revert the composers (or the attachment is dropped silently).

## Test plan
Automated (mocks, no network, no real address, no secret): `crmSendAttachments.test.ts` (pure rules, 14 cases),
`crmSendAttachments.handler.test.ts` (the real handler: Resend is never called on any refusal; the server-signed 600 s link is the
only one forwarded; the check runs with the sender's token; logs carry no link), `crmAttachmentRefs.test.js`. Removing the early
return makes 5 handler tests fail (checked).
After the owner approves the deploy: ONE real email, from the CRM to the owner's own address, with one attachment (no payer
address, no `force_real`), then check that the file opens and that `communication_message.attachment_count` is 1.

## Not tested / limits (read before approving)
- That Storage applies the read rule to `createSignedUrl` for the sender's token (inferred from how Storage works and from the
  earlier policy probes that exercised SELECT; not run through a real JWT here). The one real email covers the allowed case; a
  second test as a seat that should be refused (a caregiver, once bucket rules change) covers the other.
- Resend fetching the 10-minute link in practice (first real send).
- A sender who may read the file but not the bucket's list/other objects is not an issue: only that object is signed.
- A file uploaded by the sender and not yet readable by them (policy gap) fails the send; that is the intended answer.

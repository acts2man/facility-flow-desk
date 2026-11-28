# The safe MasterCare test (required before the discharge-paperwork PR is marked ready)

**Why a test is needed.** The activation wizard sends the discharge paperwork to MasterCare through the `send-mc-notification` edge
function, which downloads the attachment link ITSELF, with no login. Once `discharge-paperwork` is private it needs a signed link;
this PR makes the wizard pass one.

**Why it cannot be rehearsed from the wizard.** Live `app_config.email_sandbox` is `off` (VERIFIED 2026-11-28), so a send from the
wizard, even from a deploy preview (INFERRED: it uses the live database), goes to the REAL MasterCare notification address and
stamps the resident (`discharge_paperwork_sent_at`).

**What can be done safely.** Call the edge function DIRECTLY with YOUR OWN email address as the only recipient and the canary file's
signed link as the attachment. VERIFIED by reading the deployed source (v73): the function reads `to` from the request, writes nothing
to the database (it only reads `app_config`), sends to nobody but `to` (no `bcc` is passed), and answers
`attachment download failed` WITHOUT sending when it cannot fetch the link. The resident stamp is written by the wizard, not by the function.
That proves the one thing the migration depends on: the function can download a signed link and attach the file.
It does NOT prove the wizard's own button (that wiring has a source-level test only).

## Steps (Troy, about 5 minutes)
1. Upload the canary to `discharge-paperwork/_canary/` (see README: dashboard, or `scripts/storage-canary.sh put discharge-paperwork`).
2. Sign in on the site. In the browser developer tools open Application (or Storage) > Local Storage and find the key beginning
   `sb-ntkmjjfjlipdqxkykrtw-auth-token`; copy the `access_token` value. (It lasts about an hour. Never paste it into chat or a file.)
3. In a terminal in the repository:

       SUPABASE_ACCESS_TOKEN=<that token> TEST_TO_EMAIL=<your own email address> bash scripts/check-mc-attachment-signed.sh

   The script refuses to run without `TEST_TO_EMAIL`, or if it contains `mastercare`. It creates ONE signed link for the canary and
   sends ONE email, to you only.
4. **PASS:** the script prints `success: true`, the recipient list shows only your address, and the email arrives in YOUR inbox with
   `storage-lockdown-canary.txt` attached (one harmless line of text).
   **FAIL:** `attachment download failed` (nothing was sent), no attachment, or any recipient other than yours (stop and tell me).
5. Delete the canary afterwards (`scripts/storage-canary.sh delete discharge-paperwork`).

Send back: PASS or FAIL and the script's last two lines.

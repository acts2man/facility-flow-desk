#!/usr/bin/env bash
# SAFE test of the MasterCare move-in email's attachment path. See supabase/tests/storage_stage3_batch4/SAFE-MASTERCARE-TEST.md.
# Creates ONE signed link for the canary file in discharge-paperwork and calls the send-mc-notification edge function with YOUR OWN
# address as the only recipient. Writes nothing to the database. Never run it with a real MasterCare address.
#   SUPABASE_ACCESS_TOKEN=<your signed-in access token> TEST_TO_EMAIL=<your own email> bash scripts/check-mc-attachment-signed.sh
# The token is read from your shell and sent only to this project's own API; it is never printed or stored.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
BASE="${SUPABASE_URL:-https://ntkmjjfjlipdqxkykrtw.supabase.co}"
KEY="${SUPABASE_ANON_KEY:-$(grep -o 'eyJ[A-Za-z0-9._-]*' "$HERE/src/lib/supabaseConfig.js" 2>/dev/null | head -1)}"
[ -n "${SUPABASE_ACCESS_TOKEN:-}" ] || { echo "SUPABASE_ACCESS_TOKEN is not set (see the test's steps)"; exit 2; }
[ -n "${TEST_TO_EMAIL:-}" ] || { echo "TEST_TO_EMAIL is not set: it must be YOUR OWN address"; exit 2; }
case "$(printf '%s' "$TEST_TO_EMAIL" | tr 'A-Z' 'a-z')" in
  *mastercare*|*,*|*\;*|*" "*) echo "REFUSED: TEST_TO_EMAIL must be one plain address of yours, not a MasterCare address or a list"; exit 2;;
  *@*.*) ;;
  *) echo "REFUSED: TEST_TO_EMAIL does not look like an email address"; exit 2;;
esac
[ -n "$KEY" ] || { echo "no anon key found (set SUPABASE_ANON_KEY)"; exit 2; }
OBJ="_canary/storage-lockdown-canary.txt"
tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT
code="$(curl -s -m 30 -o "$tmp" -w '%{http_code}' -X POST "$BASE/storage/v1/object/sign/discharge-paperwork/$OBJ" -H "apikey: $KEY" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H 'Content-Type: application/json' -d '{"expiresIn":600}' || true)"
rel="$(grep -o '"signedURL"[[:space:]]*:[[:space:]]*"[^"]*"' "$tmp" | head -1 | sed 's/^[^:]*:[[:space:]]*"//; s/"$//')"
if [ "${code:-000}" != 200 ] || [ -z "$rel" ]; then echo "FAIL  could not sign the canary (answer ${code:-000}; is it uploaded to discharge-paperwork/_canary/ and is the token fresh?)"; exit 1; fi
case "$rel" in http*) URL="$rel";; /storage/*) URL="$BASE$rel";; *) URL="$BASE/storage/v1$rel";; esac
body="$(printf '{"to":"%s","subject":"[TEST] storage lockdown attachment check","text":"Safe test of the MasterCare attachment path. The attached file is a one-line harmless canary. Nothing else was sent to anyone.","attachment_url":"%s","attachment_filename":"storage-lockdown-canary.txt"}' "$TEST_TO_EMAIL" "$URL")"
code="$(curl -s -m 60 -o "$tmp" -w '%{http_code}' -X POST "$BASE/functions/v1/send-mc-notification" -H "apikey: $KEY" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H 'Content-Type: application/json' -d "$body" || true)"
ans="$(cat "$tmp")"
echo "function answered HTTP ${code:-000}: $ans"
if printf '%s' "$ans" | grep -Eq '"success"[[:space:]]*:[[:space:]]*true'; then
  if printf '%s' "$ans" | grep -qi 'mastercare'; then echo "STOP  the recipient list mentions MasterCare. Tell Claude."; exit 1; fi
  echo "success: true. Now check YOUR inbox for storage-lockdown-canary.txt attached (one harmless line)."; exit 0
fi
echo "FAIL  the function did not send. (\"attachment download failed\" means the signed link could not be downloaded.)"; exit 1

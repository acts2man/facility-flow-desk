#!/usr/bin/env bash
# Put or delete the harmless CANARY file in storage buckets, for the signed-out checks of the storage stage 3 batches.
#   SUPABASE_SERVICE_ROLE_KEY=... bash scripts/storage-canary.sh put    <bucket>...
#   SUPABASE_SERVICE_ROLE_KEY=... bash scripts/storage-canary.sh delete <bucket>...
# The key is read from the environment, sent only to the project's storage API, and never printed or written anywhere. You can do
# the same by hand in the dashboard (Storage > bucket > folder _canary > upload / delete). Touches ONLY _canary/storage-lockdown-canary.txt.
set -uo pipefail
ACTION="${1:-}"; shift || true
{ [ "$ACTION" = put ] || [ "$ACTION" = delete ]; } && [ "$#" -ge 1 ] || { echo "usage: $0 put|delete <bucket> [<bucket>...]"; exit 2; }
[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ] || { echo "SUPABASE_SERVICE_ROLE_KEY is not set"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
BASE="${SUPABASE_URL:-https://ntkmjjfjlipdqxkykrtw.supabase.co}"
FILE="$(ls "$HERE"/supabase/tests/storage_stage3_batch*/canary/storage-lockdown-canary.txt 2>/dev/null | head -1)"
[ -n "$FILE" ] || { echo "canary file not found under supabase/tests/storage_stage3_batch*/canary/"; exit 2; }
OBJ="_canary/storage-lockdown-canary.txt"
fail=0
for b in "$@"; do
  if [ "$ACTION" = put ]; then
    code="$(curl -s -m 60 -o /dev/null -w '%{http_code}' -X POST "$BASE/storage/v1/object/$b/$OBJ" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -H 'Content-Type: text/plain' -H 'x-upsert: true' --data-binary "@$FILE" || true)"
  else
    code="$(curl -s -m 60 -o /dev/null -w '%{http_code}' -X DELETE "$BASE/storage/v1/object/$b/$OBJ" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" || true)"
  fi
  code="${code:-000}"
  if [ "$code" = 200 ]; then echo "OK    $ACTION $b/$OBJ"; else echo "FAIL  $ACTION $b/$OBJ answered $code"; fail=1; fi
done
exit "$fail"

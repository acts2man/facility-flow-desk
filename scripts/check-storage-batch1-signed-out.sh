#!/usr/bin/env bash
# Signed-out check for storage stage 3, batch 1. Needs no login and changes nothing: three HEAD requests and one list request.
#   bash scripts/check-storage-batch1-signed-out.sh before   # run ONCE before merging the migration PR
#   bash scripts/check-storage-batch1-signed-out.sh after    # run right after the migration is applied
# before: every old public link must answer 200 and the signed-out list of kb-images must show files. If not, STOP: the
#         "after" result would prove nothing.
# after : no old public link may answer 200, and the signed-out list of kb-images must be empty or refused.
# Exit 0 = every line PASS. SUPABASE_URL / SUPABASE_ANON_KEY may be set; the anon key is public by design (it ships in the
# browser bundle) and is read from src/lib/supabaseConfig.js when not set.
set -uo pipefail
MODE="${1:-}"; [ "$MODE" = before ] || [ "$MODE" = after ] || { echo "usage: $0 before|after"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
BASE="${SUPABASE_URL:-https://ntkmjjfjlipdqxkykrtw.supabase.co}"
KEY="${SUPABASE_ANON_KEY:-$(grep -o 'eyJ[A-Za-z0-9._-]*' "$HERE/src/lib/supabaseConfig.js" 2>/dev/null | head -1)}"
LINKS=(
  "user-profile-photos/41e48971-5109-4b7f-b81c-02177f6cf06a/profile-1780964689272.jpg"
  "facility-images/edb9aad7-684d-4a6a-bbda-0fe854d9a463/1781054141389-unnamed.webp"
  "kb-images/articles/1786567584181-Service_Time_Log_Guide.pdf"
)
fail=0
for p in "${LINKS[@]}"; do
  code="$(curl -s -m 25 -o /dev/null -I -w '%{http_code}' "$BASE/storage/v1/object/public/$p" || true)"; code="${code:-000}"
  if [ "$MODE" = before ]; then
    if [ "$code" = 200 ]; then echo "PASS  before: ${p%%/*} old link answers 200"; else echo "FAIL  before: ${p%%/*} old link answers $code (expected 200) - stop"; fail=1; fi
  else
    if [ "$code" != 200 ] && [ "$code" != 206 ] && [ "$code" != 000 ]; then echo "PASS  after:  ${p%%/*} old link refused ($code)"
    elif [ "$code" = 000 ]; then echo "FAIL  after:  ${p%%/*} no answer (000): cannot tell, check the network and re-run"; fail=1
    else echo "FAIL  after:  ${p%%/*} old link STILL answers $code"; fail=1; fi
  fi
done
if [ -z "$KEY" ]; then echo "SKIP  kb-images signed-out list: no anon key found (set SUPABASE_ANON_KEY)"; [ "$MODE" = after ] && fail=1
else
  tmp="$(mktemp)"
  lcode="$(curl -s -m 25 -o "$tmp" -w '%{http_code}' -X POST "$BASE/storage/v1/object/list/kb-images" -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{"prefix":"articles","limit":10}' || true)"; lcode="${lcode:-000}"
  n="$(grep -o '"name"' "$tmp" | wc -l | tr -d ' ')"; rm -f "$tmp"
  if [ "$lcode" = 000 ]; then echo "FAIL  $MODE: signed-out list of kb-images got no answer (000): cannot tell, check the network and re-run"; fail=1
  elif [ "$MODE" = before ]; then
    if [ "$lcode" = 200 ] && [ "$n" -gt 0 ]; then echo "PASS  before: signed-out list of kb-images shows $n file(s)"; else echo "FAIL  before: signed-out list of kb-images answered $lcode with $n file(s) - stop"; fail=1; fi
  else
    if [ "$n" = 0 ]; then echo "PASS  after:  signed-out list of kb-images shows no files (answer $lcode)"; else echo "FAIL  after:  signed-out list of kb-images still shows $n file(s)"; fail=1; fi
  fi
fi
[ "$fail" = 0 ] && echo "ALL SIGNED-OUT CHECKS PASSED ($MODE)" || echo "SIGNED-OUT CHECK FAILED ($MODE)"
exit "$fail"

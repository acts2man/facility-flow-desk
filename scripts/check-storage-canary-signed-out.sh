#!/usr/bin/env bash
# Signed-out check for the storage stage 3 batches, using a harmless CANARY file instead of a real document. Needs no login and
# changes nothing: one HEAD request and one list request per bucket.
#   bash scripts/check-storage-canary-signed-out.sh before <bucket>...   # run ONCE before merging the migration PR
#   bash scripts/check-storage-canary-signed-out.sh after  <bucket>...   # run right after the migration is applied
# Prerequisite: the canary file exists at _canary/storage-lockdown-canary.txt in each bucket (see the PR's README; scripts/storage-canary.sh put ...).
# before: the canary's old public link must answer 200. after: it must NOT answer 200/206. Either way a signed-out LIST of the
#         bucket's _canary folder must show no files (there is no anonymous policy on these buckets).
# Exit 0 = every line PASS. SUPABASE_URL / SUPABASE_ANON_KEY may be set; the anon key is public by design (it ships in the browser
# bundle) and is read from src/lib/supabaseConfig.js when not set.
set -uo pipefail
MODE="${1:-}"; shift || true
{ [ "$MODE" = before ] || [ "$MODE" = after ]; } && [ "$#" -ge 1 ] || { echo "usage: $0 before|after <bucket> [<bucket>...]"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
BASE="${SUPABASE_URL:-https://ntkmjjfjlipdqxkykrtw.supabase.co}"
KEY="${SUPABASE_ANON_KEY:-$(grep -o 'eyJ[A-Za-z0-9._-]*' "$HERE/src/lib/supabaseConfig.js" 2>/dev/null | head -1)}"
CAN="_canary/storage-lockdown-canary.txt"
fail=0
for b in "$@"; do
  code="$(curl -s -m 25 -o /dev/null -I -w '%{http_code}' "$BASE/storage/v1/object/public/$b/$CAN" || true)"; code="${code:-000}"
  if [ "$code" = 000 ]; then echo "FAIL  $MODE: $b canary link got no answer (000): cannot tell, check the network and re-run"; fail=1
  elif [ "$MODE" = before ]; then
    if [ "$code" = 200 ]; then echo "PASS  before: $b canary public link answers 200"; else echo "FAIL  before: $b canary public link answers $code (expected 200; is the canary uploaded?) - stop"; fail=1; fi
  else
    if [ "$code" != 200 ] && [ "$code" != 206 ]; then echo "PASS  after:  $b canary public link refused ($code)"; else echo "FAIL  after:  $b canary public link STILL answers $code"; fail=1; fi
  fi
  if [ -z "$KEY" ]; then echo "SKIP  $b signed-out list: no anon key found (set SUPABASE_ANON_KEY)"; [ "$MODE" = after ] && fail=1; continue; fi
  tmp="$(mktemp)"
  lcode="$(curl -s -m 25 -o "$tmp" -w '%{http_code}' -X POST "$BASE/storage/v1/object/list/$b" -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{"prefix":"_canary","limit":10}' || true)"; lcode="${lcode:-000}"
  n="$(grep -o '"name"' "$tmp" | wc -l | tr -d ' ')"; rm -f "$tmp"
  if [ "$lcode" = 000 ]; then echo "FAIL  $MODE: $b signed-out list got no answer (000): cannot tell, check the network and re-run"; fail=1
  elif [ "$n" = 0 ]; then echo "PASS  $MODE: $b signed-out list shows no files (answer $lcode)"
  else echo "FAIL  $MODE: $b signed-out list shows $n file(s): an anonymous read policy exists"; fail=1; fi
done
[ "$fail" = 0 ] && echo "ALL SIGNED-OUT CHECKS PASSED ($MODE)" || echo "SIGNED-OUT CHECK FAILED ($MODE)"
exit "$fail"

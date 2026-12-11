#!/usr/bin/env bash
# Proves "Move to problems" against a THROWAWAY PostgreSQL cluster: the payload the changed screen sends is saved and
# submitted by the REAL mar_check_save / mar_check_submit, and the tasks and the alert are counted. Nothing touches live.
#   bash supabase/tests/mar_check/run_local_move.sh
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55471}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$T/../../.." && pwd)"
S1="$REPO/supabase/migrations/20261203040000_overseer_portal_core.sql"
MIG="$REPO/supabase/migrations/20261203181000_mar_check.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55471}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }

echo "-> fixture"
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
echo "-> Slice 1 helpers and task guard, extracted from the real Slice 1 migration"
python3 - "$S1" "$WORK/slice1.sql" <<'PY'
import re, sys
src = open(sys.argv[1]).read()
names = ['overseer__role','overseer__is_leadership','overseer__is_overseer','overseer__setting','overseer__today',
         'overseer__portal_open','overseer__week_start','overseer__thursday','overseer__my_homes','overseer__home_ok','overseer__practice_ok']
out = []
for n in names:
    m = re.search(r'create or replace function public\.' + n + r'\(.*?\n(?:\$\$;|end \$\$;)', src, re.S)
    assert m, n
    out.append(m.group(0))
g = re.search(r'create or replace function public\.task_walkthrough_item_guard\(\).*?execute function public\.task_walkthrough_item_guard\(\);', src, re.S)
assert g
out.append(g.group(0))
open(sys.argv[2], 'w').write('\n\n'.join(out) + '\n')
PY
run -q -v ON_ERROR_STOP=1 -f "$WORK/slice1.sql" >/dev/null
echo "-> the MAR check migration, applied for real (unchanged by this pull request)"
run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
echo "-> the converted data, saved and submitted, in one transaction that always rolls back"
OUT="$(run -q -f "$T/03_move_to_problems_proof.sql" 2>&1 || true)"
echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //'
if echo "$OUT" | grep -qE "^FAIL |FATAL:"; then echo "move-to-problems: FAILED"; exit 1; fi
echo "$OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL" || { echo "move-to-problems: no clean result line"; exit 1; }
echo "-> nothing persisted: the transaction ended in RAISE EXCEPTION"
echo "move-to-problems: all checks passed on the throwaway cluster"

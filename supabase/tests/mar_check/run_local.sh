#!/usr/bin/env bash
# Proves the MAR check migration against a THROWAWAY PostgreSQL cluster. Nothing here touches live.
#   bash supabase/tests/mar_check/run_local.sh
# Order: fixture -> the REAL Slice 1 helpers and task guard (text extracted from the Slice 1 migration) -> part A -> migration -> part B.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$T/../../.." && pwd)"
S1="$REPO/supabase/migrations/20261203040000_overseer_portal_core.sql"
MIG="${MIGRATION_FILE:-$REPO/supabase/migrations/20261203181000_mar_check.sql}"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55461}"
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
print(len(out), 'definitions extracted')
PY
run -q -v ON_ERROR_STOP=1 -f "$WORK/slice1.sql" >/dev/null

echo "-> rolled-back proof: part A, the migration text, part B, in one transaction on a clean base (report is the error text)"
{ echo "begin;"; cat "$T/01a_before.sql"; cat "$MIG"; cat "$T/01b_proof.sql"; } > "$WORK/proof.sql"
OUT="$(run -q -f "$WORK/proof.sql" 2>&1 || true)"
echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //'
if echo "$OUT" | grep -qE "^FAIL |FATAL:"; then echo "mar_check: FAILED"; exit 1; fi
echo "$OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL" || { echo "mar_check: no clean result line"; exit 1; }
echo "-> migration applied twice for real after the proof (must re-run cleanly)"
run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null

echo "mar_check: all checks passed on the throwaway cluster"

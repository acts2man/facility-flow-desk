#!/usr/bin/env bash
# Throwaway PG16 proof for 20270103194100 (overseer discharge) and 20270103194300 (discharge FYIs). Nothing touches live.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  S="$(mktemp -d)"; chown nobody "$S"
  exec runuser -u nobody -- env TMPDIR="$S" HOME="$S" bash "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do PATH="$d:$PATH"; done
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$HERE/../../.."
W="$(mktemp -d)"; P=55471
trap 'pg_ctl -D "$W/d" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$W/d" >/dev/null
mkdir -p "$W/r"; pg_ctl -D "$W/d" -o "-k $W/r -p $P -c listen_addresses=''" -l "$W/d/log" start >/dev/null; sleep 2
q() { psql -h "$W/r" -p $P -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
q -f "$HERE/00_local_fixture.sql" >/dev/null
q -f "$HERE/00b_live_discharge_resident.sql" >/dev/null
for m in 20270103194100_discharge_resident_with_rules 20270103194200_discharge_task_collect_wording 20270103194300_discharge_fyi_notices; do
  q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
  q -f "$REPO/supabase/migrations/$m.sql" >/dev/null   # re-apply must be safe
done
OUT="$(psql -h "$W/r" -p $P -U postgres -q -f "$HERE/01_proof.sql" 2>&1 || true)"
echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //'
echo "$OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL" || { echo "overseer discharge proof: FAILED"; exit 1; }
echo "overseer discharge proof: all checks passed"

#!/usr/bin/env bash
# Prove 20261216224500_overseer_edit_home_info.sql on a throwaway PostgreSQL cluster (nothing touches live).
#   bash scripts/verify-overseer-home-info-sql.sh
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/overseer_home_info"; MIG="$REPO/supabase/migrations/20261216224500_overseer_edit_home_info.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
run -q -v ON_ERROR_STOP=1 -f "$T/fixture.sql" >/dev/null
echo "=== BEFORE migration (negative control: overseer write is refused today) ==="; run -qAt -f "$T/proof.sql" 2>&1 | grep RESULT | head -1
echo "=== AFTER migration, applied twice ==="
run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null; run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
OUT="$(run -qAt -f "$T/proof.sql" 2>&1 | grep RESULT | grep -v BEFORE || true)"
echo "$OUT"
FAIL="$(echo "$OUT" | grep -c '|false$' || true)"; PASS="$(echo "$OUT" | grep -c '|true$' || true)"
echo "PASS=$PASS FAIL=$FAIL"; [ "$FAIL" = "0" ] && [ "$PASS" -ge 15 ]

#!/usr/bin/env bash
# Prove 20261221201500_maintenance_vendor_routing on a THROWAWAY PostgreSQL cluster. Nothing here touches the live database.
#   bash scripts/verify-maintenance-vendor-routing-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/maintenance_vendor_routing"
MIG="$REPO/supabase/migrations/20261221201500_maintenance_vendor_routing.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55461}"
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; PGRUN="runuser -u postgres --"; else PGRUN=""; fi
trap '$PGRUN pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
$PGRUN initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -n "$PGRUN" ] && chown postgres "$WORK/run"
$PGRUN pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
echo "→ fixture"; run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ migration"; run -q -f "$MIG" >/dev/null 2>&1
echo "→ migration again (clean re-run)"; run -q -f "$MIG" >/dev/null 2>&1
echo "→ seed"; run -q -f "$T/02_seed.sql" >/dev/null
echo "→ checks"
out="$(run -q -f "$T/03_checks.sql" 2>&1)" && rc=0 || rc=$?; echo "$out" | sed -n -e 's/.*NOTICE:  //p' -e 's/.*ERROR:  /ERROR  /p'
[ "$rc" = 0 ] || { echo "CHECKS FAILED"; exit 1; }; echo "ALL CHECKS PASSED"

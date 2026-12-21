#!/usr/bin/env bash
# Prove 20261221223100_maintenance_request_vendor_routing on a THROWAWAY PostgreSQL cluster. Nothing here touches the live database.
# It applies 20261221201500 and its proof first, then this migration (twice), then re-runs the 20261221201500 checks as a regression,
# then the request checks.
#   bash scripts/verify-maintenance-request-vendor-routing-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T0="$REPO/supabase/tests/maintenance_vendor_routing"
T="$REPO/supabase/tests/maintenance_request_vendor_routing"
MIG0="$REPO/supabase/migrations/20261221201500_maintenance_vendor_routing.sql"
MIG="$REPO/supabase/migrations/20261221223100_maintenance_request_vendor_routing.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55462}"
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; PGRUN="runuser -u postgres --"; else PGRUN=""; fi
trap '$PGRUN pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
$PGRUN initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -n "$PGRUN" ] && chown postgres "$WORK/run"
$PGRUN pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
checks() { local out rc; out="$(run -q -f "$1" 2>&1)" && rc=0 || rc=$?; echo "$out" | sed -n -e 's/.*NOTICE:  //p' -e 's/.*ERROR:  /ERROR  /p'; [ "$rc" = 0 ] || { echo "CHECKS FAILED"; exit 1; }; }
echo "→ fixture"; run -q -f "$T0/01_fixture.sql" >/dev/null; run -q -f "$T/01_fixture_extra.sql" >/dev/null
echo "→ 20261221201500"; run -q -f "$MIG0" >/dev/null 2>&1
echo "→ 20261221223100"; run -q -f "$MIG" >/dev/null
echo "→ 20261221223100 again (clean re-run)"; run -q -f "$MIG" >/dev/null 2>&1
echo "→ walkthrough repair seed + checks (regression)"; run -q -f "$T0/02_seed.sql" >/dev/null; checks "$T0/03_checks.sql"
echo "→ request seed + checks"; run -q -f "$T/02_seed.sql" >/dev/null; checks "$T/03_checks.sql"
echo "ALL CHECKS PASSED"

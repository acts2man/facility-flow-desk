#!/usr/bin/env bash
# Proof for 20261231063700_maintenance_payout_queue on a THROWAWAY cluster. Never touches live.
#   bash scripts/verify-maintenance-payout-queue-sql.sh   (as root it runs Postgres as the postgres user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55473}"
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; PGRUN="runuser -u postgres --"; else PGRUN=""; fi
trap '$PGRUN pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
$PGRUN initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -n "$PGRUN" ] && chown postgres "$WORK/run"
$PGRUN pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/log" start >/dev/null
sleep 2
run() { (cd "$REPO" && psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"); }
run -q -f supabase/tests/maintenance_vendor_routing/01_fixture.sql >/dev/null
run -q -f supabase/migrations/20261221201500_maintenance_vendor_routing.sql >/dev/null 2>&1
out="$(run -q -f supabase/tests/maintenance_payout_queue/01_proof.sql 2>&1)" || { echo "$out"; echo "PROOF FAILED"; exit 1; }
echo "$out" | grep -E "NOTICE|ERROR" || true

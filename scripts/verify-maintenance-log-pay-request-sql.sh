#!/usr/bin/env bash
# Proof for 20261223131700_maintenance_log_pay_request on a THROWAWAY cluster. Never touches live.
#   runuser -u postgres -- bash scripts/verify-maintenance-log-pay-request-sql.sh   (or as a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55471}"
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; PGRUN="runuser -u postgres --"; else PGRUN=""; fi
trap '$PGRUN pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
$PGRUN initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -n "$PGRUN" ] && chown postgres "$WORK/run"
$PGRUN pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/log" start >/dev/null
sleep 2
run() { (cd "$REPO" && psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"); }
run -q -f supabase/tests/maintenance_vendor_routing/01_fixture.sql >/dev/null
out="$(run -q -f supabase/tests/maintenance_log_pay_request/01_proof.sql 2>&1)" || { echo "$out"; echo "PROOF FAILED"; exit 1; }
echo "$out" | grep -E "NOTICE|ERROR" || true

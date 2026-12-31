#!/usr/bin/env bash
# Run migration 20270103040000 (Checks Not in Bank report) and its behaviour proof against a throwaway
# PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-checks-not-in-bank-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
cd "$REPO"
T=supabase/tests/checks_not_in_bank
M=supabase/migrations/20270103040000_checks_not_in_bank_report.sql
echo "→ fixture";   run -q -f "$T/01_local_fixture.sql" >/dev/null
echo "→ migration"; run -q -f "$M" >/dev/null
echo "→ migration again (must be a no-op)"; run -q -f "$M" >/dev/null
echo "→ seed";      run -q -f "$T/02_seed.sql" >/dev/null
echo "→ behaviour"; run -q -f "$T/03_checks.sql"
echo "ALL PASS"

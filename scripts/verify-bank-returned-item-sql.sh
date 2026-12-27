#!/usr/bin/env bash
# Run migration 20261227083700 (returned deposit items) and its behaviour proof against a
# throwaway PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-bank-returned-item-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
cd "$REPO"
T=supabase/tests/bank_returned_item
echo "→ fixture";      run -q -f "$T/01_local_fixture.sql" >/dev/null
echo "→ live coding";  PGOPTIONS='-c check_function_bodies=off' run -q -f supabase/migrations/20261117003500_company_level_coding.sql >/dev/null
echo "→ live returns"; PGOPTIONS='-c check_function_bodies=off' run -q -f supabase/migrations/20261214233000_returned_payment.sql >/dev/null
run -q -f "$T/02_live_patch.sql" >/dev/null
echo "→ migration";    run -q -f supabase/migrations/20261227083700_bank_returned_item.sql >/dev/null
echo "→ migration again (must be a no-op)"; run -q -f supabase/migrations/20261227083700_bank_returned_item.sql >/dev/null
echo "→ behaviour";    run -q -f "$T/03_checks.sql"

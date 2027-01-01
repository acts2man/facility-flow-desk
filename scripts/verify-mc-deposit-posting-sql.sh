#!/usr/bin/env bash
# Run migrations 20261225211700 + 20261227153100 + 20261227160500 + 20270103203100 (MasterCare deposits -> resident invoices) and its behaviour proof against a
# throwaway PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-mc-deposit-posting-sql.sh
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
T=supabase/tests/mc_deposit_posting
echo "→ fixture";   run -q -f "$T/01_local_fixture.sql" >/dev/null
echo "→ migration"; run -q -f supabase/migrations/20261225211700_mastercare_deposit_posting.sql >/dev/null
echo "→ migration again (re-apply is safe)"; run -q -f supabase/migrations/20261225211700_mastercare_deposit_posting.sql >/dev/null
echo "→ ambiguous-month hold"; run -q -f supabase/migrations/20261227153100_mc_deposit_ambiguous_month_hold.sql >/dev/null
echo "→ pick button"; run -q -f supabase/migrations/20261227160500_mc_deposit_pick_invoice.sql >/dev/null
echo "→ behaviour"; run -q -f "$T/02_checks.sql" 2>&1 | sed "s/^psql:[^:]*:[0-9]*: //" | grep -v "^$"
echo "→ transfer fixture"; run -q -f "$T/03_transfer_fixture.sql" >/dev/null
echo "→ wrong-company transfer"; run -q -f supabase/migrations/20270103203100_mc_deposit_wrong_company_transfer.sql >/dev/null 2>&1
echo "→ wrong-company transfer again (re-apply is safe)"; run -q -f supabase/migrations/20270103203100_mc_deposit_wrong_company_transfer.sql >/dev/null 2>&1
echo "→ transfer behaviour"; run -q -f "$T/04_transfer_checks.sql" 2>&1 | sed "s/^psql:[^:]*:[0-9]*: //" | grep -v "^$"

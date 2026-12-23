#!/usr/bin/env bash
# Prove the Plaid sync migrations on a throwaway PostgreSQL cluster as real roles (anon / authenticated / service_role).
# Nothing here touches live.   bash scripts/verify-plaid-bank-sync-sql.sh
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/plaid_bank_sync"
M="$REPO/supabase/migrations"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
run -q -f "$T/00_local_fixture.sql" >/dev/null
run -q -f "$M/20261120161205_plaid_live_feed_prep.sql" >/dev/null
run -q -f "$M/20261120163628_bank_transaction_plaid_columns_guard.sql" >/dev/null
run -q -f "$M/20261224141700_plaid_bank_sync.sql" >/dev/null
run -q -f "$M/20261224141700_plaid_bank_sync.sql" >/dev/null   # re-runs cleanly
OUT="$(run -q -f "$T/01_checks.sql" 2>&1)" || { echo "$OUT" | grep -vE "NOTICE: +(PASS|column)" | tail -5; echo "plaid bank sync proof: the checks stopped on an error"; exit 1; }
run -q -f "$M/20261224201500_plaid_add_accounts.sql" >/dev/null
run -q -f "$M/20261224201500_plaid_add_accounts.sql" >/dev/null   # re-runs cleanly
OUT2="$(run -q -f "$T/02_add_accounts.sql" 2>&1)" || { echo "$OUT2" | tail -5; echo "plaid add-accounts proof stopped on an error"; exit 1; }
run -q -f "$M/20261225043000_plaid_add_accounts_own_rows.sql" >/dev/null
run -q -f "$M/20261225043000_plaid_add_accounts_own_rows.sql" >/dev/null   # re-runs cleanly
OUT3="$(run -q -f "$T/03_add_accounts_own_rows.sql" 2>&1)" || { echo "$OUT3" | tail -5; echo "plaid add-accounts own-rows proof stopped on an error"; exit 1; }
OUT="$OUT
$OUT2
$OUT3"
echo "$OUT" | grep -oE "(PASS|FAIL) .*"
P=$(echo "$OUT" | grep -c "PASS " || true); F=$(echo "$OUT" | grep -c "FAIL " || true)
echo "plaid bank sync proof: $P pass, $F fail"
[ "$F" = "0" ] && [ "$P" -gt 30 ]

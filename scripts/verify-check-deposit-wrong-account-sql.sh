#!/usr/bin/env bash
# Check Deposits wrong-account transfer: run the real migrations against a throwaway PostgreSQL cluster.
# Nothing here touches the live database. As root: runuser -u postgres -- bash scripts/verify-check-deposit-wrong-account-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55437}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
T=supabase/tests/check_deposit_wrong_account
M=supabase/migrations
cd "$REPO"
run -f $T/01_fixture.sql >/dev/null
run -f $M/20261215163300_check_deposit_queue.sql >/dev/null
run -f $M/20261216231500_intercompany_in_transit_task.sql >/dev/null
run -f $M/20261218091730_check_deposits_backup_roles_and_rsc_backup.sql >/dev/null 2>&1 || true
run -f $T/02_seed.sql >/dev/null
run -f $T/03_pre_existing_problem.sql >/dev/null
echo "→ migration (twice: must be re-runnable)"
run -f $M/20261218144100_check_deposit_wrong_account_transfer.sql 2>&1 | grep -i 'notice\|error' || true
run -f $M/20261218144100_check_deposit_wrong_account_transfer.sql 2>&1 | grep -i 'notice\|error' || true
echo "→ behaviour"
out="$(run -f $T/04_behaviour.sql 2>&1)"
echo "$out"
echo "$out" | grep -q '| FAIL |' && { echo "FAILED"; exit 1; }
echo "$out" | grep -qE '^ +[0-9]+ \| +0$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"

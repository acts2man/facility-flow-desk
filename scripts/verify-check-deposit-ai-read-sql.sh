#!/usr/bin/env bash
# Check Deposits AI receipt read (migration 20261222093700): the real migrations on a throwaway PostgreSQL cluster.
# Nothing here touches the live database. As root: runuser -u postgres -- bash scripts/verify-check-deposit-ai-read-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55438}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
W=supabase/tests/check_deposit_wrong_account
T=supabase/tests/check_deposit_ai_read
M=supabase/migrations
cd "$REPO"
run -f $W/01_fixture.sql >/dev/null
run -f $M/20261215163300_check_deposit_queue.sql >/dev/null
run -f $M/20261216231500_intercompany_in_transit_task.sql >/dev/null
run -f $M/20261218091730_check_deposits_backup_roles_and_rsc_backup.sql >/dev/null 2>&1 || true
run -f $W/02_seed.sql >/dev/null
run -f $M/20261218144100_check_deposit_wrong_account_transfer.sql >/dev/null
snap() { run -At -c "select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) from (
  select to_jsonb(p) - 'created_at' as t from public.accounting_payment p union all
  select to_jsonb(d) - 'updated_at' from public.check_deposit d union all
  select to_jsonb(k) from public.task k union all select to_jsonb(i) from public.intercompany_transfer i) x"; }
BEFORE="$(snap)"
echo "→ migration (twice: must be re-runnable)"
run -f $M/20261222093700_check_deposit_receipt_ai_read.sql
run -f $M/20261222093700_check_deposit_receipt_ai_read.sql
AFTER="$(snap)"
[ "$BEFORE" = "$AFTER" ] && echo "PASS  applying the migration changed no payment, deposit, task or transfer row" \
  || { echo "FAIL  applying the migration changed data"; exit 1; }
echo "→ behaviour"
out="$(run -f $T/01_behaviour.sql 2>&1)"
echo "$out"
echo "$out" | grep -q '| FAIL |' && { echo "FAILED"; exit 1; }
echo "$out" | grep -qE '^ +[0-9]+ \| +0$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"

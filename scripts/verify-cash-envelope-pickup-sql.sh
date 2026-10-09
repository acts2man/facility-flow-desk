#!/usr/bin/env bash
# Run 20261008143144_cash_envelope_pickup_tasks, then
# 20261009033408_cash_envelope_pickup_cancel_sibling on top of it (applied
# twice, to prove a re-run replaces the trigger cleanly), and their behavioural
# proofs against a throwaway PostgreSQL cluster. Nothing here touches the live
# database.
#
#   ./scripts/verify-cash-envelope-pickup-sql.sh
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55434}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture (live shapes: task + RLS, task_event, system_alert, users, money stand-in)"
run -q -f "$REPO/supabase/tests/cash_envelope_pickup/01_fixture.sql" >/dev/null

echo "→ 20261008143144_cash_envelope_pickup_tasks"
run -q -f "$REPO/supabase/migrations/20261008143144_cash_envelope_pickup_tasks.sql" >/dev/null

echo "→ behaviour"
run -f "$REPO/supabase/tests/cash_envelope_pickup/02_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^RESET\|^GRANT\|^SELECT [0-9]\|^$'

# ── Cancel closes the sibling too (20261009033408) ─────────────────────────
echo "→ 20261009033408_cash_envelope_pickup_cancel_sibling (over the old trigger)"
run -q -f "$REPO/supabase/migrations/20261009033408_cash_envelope_pickup_cancel_sibling.sql" >/dev/null

echo "→ behaviour (cancel)"
run -f "$REPO/supabase/tests/cash_envelope_pickup/03_cancel_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^RESET\|^GRANT\|^SELECT [0-9]\|^CREATE\|^$'

echo "→ 20261009033408 applied a second time (re-run)"
run -q -f "$REPO/supabase/migrations/20261009033408_cash_envelope_pickup_cancel_sibling.sql" >/dev/null

echo "→ behaviour (re-run)"
run -f "$REPO/supabase/tests/cash_envelope_pickup/04_rerun_check.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^RESET\|^GRANT\|^SELECT [0-9]\|^CREATE\|^$'

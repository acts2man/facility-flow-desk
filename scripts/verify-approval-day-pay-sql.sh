#!/usr/bin/env bash
# Prove 20261223050000_approval_regarding_and_holiday_pay.sql on a THROWAWAY PostgreSQL cluster (never the live database).
# Applies the fixture, the migration once, then the behaviour checks. Exits non-zero on any FAIL.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then
  REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
  exec su -s /bin/bash nobody -c "REPO='$REPO' bash '$REPO/scripts/verify-approval-day-pay-sql.sh'"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/approval_day_pay"; MIG="$(ls "$REPO"/supabase/migrations/*_approval_regarding_and_holiday_pay.sql)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55561}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run=(psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q)
"${run[@]}" -f "$T/00_fixture.sql" >/dev/null
"${run[@]}" -f "$MIG" >/dev/null
"${run[@]}" -f "$T/10_checks.sql" >/dev/null 2>"$WORK/err" || { cat "$WORK/err"; exit 1; }
"${run[@]}" -At -c "select case when pass then 'PASS' else 'FAIL' end || ' | ' || name || coalesce('   <<< ' || detail, '') from chk_out order by ord"
fails=$("${run[@]}" -At -c "select count(*) from chk_out where not pass")
total=$("${run[@]}" -At -c "select count(*) from chk_out")
echo "approval day pay proof: $total checks, $fails failed"
[ "$fails" = 0 ]

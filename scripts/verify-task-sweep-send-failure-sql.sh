#!/usr/bin/env bash
# Prove task_sweep_send_failure on a throwaway PostgreSQL cluster: the migration (twice), a role-by-role check battery, the REAL
# task-reminder-sweep code writing into the REAL table (vitest "real Postgres" mode), a read-back by seat, and the rollback.
# Nothing touches the live database.
#   ./scripts/verify-task-sweep-send-failure-sql.sh
# PostgreSQL refuses to run as root. As root (a container), the database SERVER is started as the "postgres" OS user and everything
# else (psql, vitest) runs as you; as a normal user everything runs as you.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/task_sweep_send_failure"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55543}"
AS=""
if [ "$(id -u)" = "0" ]; then AS="runuser -u postgres -- env PATH=$PATH"; chown postgres "$WORK"; fi
trap '$AS pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
$AS initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -z "$AS" ] || chown postgres "$WORK/run"
$AS pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
MIG="$(ls "$REPO"/supabase/migrations/*_task_sweep_send_failure.sql)"
RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_task_sweep_send_failure.sql)"
: > "$WORK/out.txt"
run -d t -q -f "$T/00_fixture.sql" >/dev/null
run -d t -q -f "$MIG" >/dev/null && echo "PASS: migration applies on a fresh database" | tee -a "$WORK/out.txt"
run -d t -q -f "$MIG" >/dev/null && echo "PASS: migration applies a second time (idempotent)" | tee -a "$WORK/out.txt"
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -f "$T/01_checks.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed 's/^psql:[^ ]* NOTICE:  //;s/^NOTICE:  //' | tee -a "$WORK/out.txt" || true
# the real sweep code -> the real table
cd "$REPO"
SWEEP_PG_SOCKET="$WORK/run" SWEEP_PG_PORT="$PORT" npx vitest run src/lib/__tests__/taskSweepSendFailure.test.js 2>&1 | tee "$WORK/vitest.txt" | tail -25
grep -qE 'Tests .*failed' "$WORK/vitest.txt" && { echo "FAIL: vitest in real-Postgres mode failed"; exit 1; } || true
grep -E 'Tests ' "$WORK/vitest.txt" | sed 's/^/vitest (both modes): /' | tee -a "$WORK/out.txt"
# the sweep's last test leaves its rows in place on purpose
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -f "$T/02_after_sweep.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed 's/^psql:[^ ]* NOTICE:  //;s/^NOTICE:  //' | tee -a "$WORK/out.txt" || true
# rollback removes it, and a second rollback is harmless
run -d t -q -f "$RB" >/dev/null && [ "$(run -d t -qAt -c "select to_regclass('public.task_sweep_send_failure') is null")" = "t" ] && echo "PASS: rollback removes the table" | tee -a "$WORK/out.txt"
run -d t -q -f "$RB" >/dev/null && echo "PASS: rollback is repeatable" | tee -a "$WORK/out.txt"
echo "----"; echo "PASS lines: $(grep -c 'PASS' "$WORK/out.txt")   FAIL/ERROR lines: $(grep -cE 'FAIL|ERROR' "$WORK/out.txt" || true)"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 55 ] || { echo "FAIL: fewer than 55 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"

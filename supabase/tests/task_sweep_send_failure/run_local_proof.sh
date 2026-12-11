#!/usr/bin/env bash
# Prove task_sweep_send_failure on a throwaway PostgreSQL cluster: the migration (twice), a role-by-role check battery, the REAL
# task-reminder-sweep code writing into the REAL table (vitest "real Postgres" mode), a read-back by seat, and the rollback.
# Nothing touches the live database.
#   bash supabase/tests/task_sweep_send_failure/run_local_proof.sh
# PostgreSQL refuses to run as root. As root (a container), the database SERVER is started as the "postgres" OS user and everything
# else (psql, vitest) runs as you; as a normal user everything runs as you.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
REPO="${REPO:-$(cd "$T/../../.." && pwd)}"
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
# the fixture simulates Supabase's default privileges BEFORE the migration: prove a brand-new table really starts out with service_role able to delete and truncate
if [ "$(run -d t -qAt -c "select has_table_privilege('service_role','public._default_priv_probe','DELETE') and has_table_privilege('service_role','public._default_priv_probe','TRUNCATE') and has_table_privilege('service_role','public._default_priv_probe','SELECT,INSERT,UPDATE')")" = "t" ]; then
  echo "PASS: fixture: a brand-new public table starts with service_role holding select, insert, update, delete AND truncate (Supabase default privileges simulated first)" | tee -a "$WORK/out.txt"
else echo "FAIL: fixture did not simulate the default privileges, so the delete/truncate checks below would prove nothing" | tee -a "$WORK/out.txt"; exit 1; fi
run -d t -q -c "drop table public._default_priv_probe" >/dev/null
# negative control: the SAME migration with only the revoke line removed must be stopped by its own self-check
createdb -h "$WORK/run" -p "$PORT" -U postgres t2
run -d t2 -q -f "$T/00_fixture.sql" >/dev/null
grep -v '^revoke delete, truncate on public.task_sweep_send_failure from service_role;' "$MIG" > "$WORK/mig_without_revoke.sql"
[ "$(diff "$MIG" "$WORK/mig_without_revoke.sql" | grep -c '^<')" = "1" ] || { echo "FAIL: negative control did not remove exactly the one revoke line"; exit 1; }
if run -d t2 -q -f "$WORK/mig_without_revoke.sql" > "$WORK/neg.txt" 2>&1; then echo "FAIL: migration WITHOUT the revoke was accepted: its self-check does not catch a service_role that can still delete/truncate" | tee -a "$WORK/out.txt"; exit 1
elif grep -q 'service_role can still DELETE or TRUNCATE' "$WORK/neg.txt"; then echo "PASS: negative control: the migration without the revoke line is refused by its own self-check (service_role can still DELETE or TRUNCATE)" | tee -a "$WORK/out.txt"
else echo "FAIL: negative control failed for a different reason:"; cat "$WORK/neg.txt"; exit 1; fi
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
[ "$(grep -c PASS "$WORK/out.txt")" -ge 62 ] || { echo "FAIL: fewer than 62 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"

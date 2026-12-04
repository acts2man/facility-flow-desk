#!/usr/bin/env bash
# Prove the overseer timecard lock (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-overseer-timecard-lock-sql.sh     (PostgreSQL refuses to run as root; as root this script re-runs itself as a normal user)
# Part 1: the lock itself, as 19 logins / API roles, before, after, and after the rollback file.
# Part 2: the LIVE proof's own plumbing (supabase/tests/overseer_timecard_lock/01_proof.sql.in), run end to end against stand-in objects with
#         the same names and login ids, so a typo is found here and not in the one live run. It says nothing about live data.
set -euo pipefail
if [ -z "${T:-}" ]; then
  REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
  T="$REPO/supabase/tests/overseer_timecard_lock"
  MIG="$(ls "$REPO"/supabase/migrations/*_overseer_timecard_lock.sql)"
  RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_overseer_timecard_lock.sql)"
  LOCKMIG="$(ls "$REPO"/supabase/migrations/*_overseer_lock_fail_closed.sql)"
  LIVEPROOF="$(mktemp)"
  BOARD_MIGRATION_FILE="$T/91_board_stub_migration.sql" bash "$T/assemble_proof.sh" "$LIVEPROOF" 2>/dev/null
  # negative controls: the same live proof, assembled around a deliberately WRONG lock. It must say FAIL for each.
  NEGDIR="$(mktemp -d)"
  printf '%s\n' "-- a lock that does nothing (policy true for everyone): the overseers must NOT pass" "drop policy if exists timecard_overseer_lock on public.timecard;" \
    "create policy timecard_overseer_lock on public.timecard as restrictive for all to authenticated using (true) with check (true);" > "$NEGDIR/noop.sql"
  printf '%s\n' "-- a lock that shuts out everybody: the seats that are not overseers must NOT pass" "drop policy if exists timecard_overseer_lock on public.timecard;" \
    "create policy timecard_overseer_lock on public.timecard as restrictive for all to authenticated using (false) with check (false);" > "$NEGDIR/everyone.sql"
  for neg in noop everyone; do
    MIGRATION_FILE="$NEGDIR/$neg.sql" BOARD_MIGRATION_FILE="$T/91_board_stub_migration.sql" bash "$T/assemble_proof.sh" "$NEGDIR/neg_$neg.sql" 2>/dev/null
  done
  if [ "$(id -u)" = "0" ]; then
    # Copy just the files this proof reads into a world-readable folder and run as an ordinary user.
    id pgtest >/dev/null 2>&1 || useradd -m pgtest
    COPY="$(mktemp -d)"; mkdir -p "$COPY/t"
    cp "$T"/*.sql "$COPY/t/"; cp "$MIG" "$COPY/mig.sql"; cp "$RB" "$COPY/rb.sql"; cp "$LOCKMIG" "$COPY/lock.sql"; cp "$LIVEPROOF" "$COPY/live_proof.sql"; cp "$NEGDIR"/neg_*.sql "$COPY/"
    cp "${BASH_SOURCE[0]:-$0}" "$COPY/run.sh"; chmod -R a+rX "$COPY"
    rc=0; su pgtest -s /bin/bash -c "T='$COPY/t' MIG='$COPY/mig.sql' RB='$COPY/rb.sql' LOCKMIG='$COPY/lock.sql' LIVEPROOF='$COPY/live_proof.sql' NEGDIR='$COPY' bash '$COPY/run.sh'" || rc=$?
    rm -rf "$COPY" "$LIVEPROOF" "$NEGDIR"; exit $rc
  fi
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
WORK="$(mktemp -d)"; PORT="${PGPORT:-55571}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -d t -q -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -v lockmig="$LOCKMIG" -f "$T/00_fixture.sql" >/dev/null
U() { printf '00000000-0000-0000-0000-0000000000%02d' "$1"; }
SEATS=(
  "app_manager|$(U 1)|authenticated" "executive_director|$(U 2)|authenticated" "office_manager|$(U 3)|authenticated" "compliance_manager|$(U 4)|authenticated"
  "home_director|$(U 5)|authenticated" "home_admin|$(U 6)|authenticated" "accounting_manager|$(U 7)|authenticated"
  "resident_services_coordinator|$(U 8)|authenticated" "placement_agent|$(U 9)|authenticated" "caregiver|$(U 10)|authenticated"
  "platform_admin_no_role|$(U 11)|authenticated" "login_no_role|$(U 12)|authenticated"
  "service_role||service_role" "anon||anon"
  "overseer|$(U 21)|authenticated" "overseer_2|$(U 22)|authenticated" "overseer_inactive|$(U 23)|authenticated"
  "overseer_role_not_first|$(U 24)|authenticated" "overseer_also_executive|$(U 25)|authenticated"
)
measure_all() { # $1 = pass number
  run -v pass="$1" -f "$T/30_schema_snap.sql"
  for s in "${SEATS[@]}"; do IFS='|' read -r name uid role <<<"$s"; run -v pass="$1" -v seat="$name" -v uid="$uid" -v role="$role" -f "$T/10_measure.sql"; done
}
measure_all 1
run -f "$MIG"
measure_all 2
run -f "$MIG"   # applying it twice must be harmless
run -c "insert into public.proof_snap select 2, 'schema', 'apply_twice', case when count(*) = 1 then 'ok: one lock policy' else 'BAD: ' || count(*) end from pg_policies where schemaname='public' and tablename='timecard' and policyname='timecard_overseer_lock'"
run -f "$RB"
measure_all 3
run -f "$T/20_compare.sql" 2>&1 | tee "$WORK/out.txt"
! grep -qE '^FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c '^PASS' "$WORK/out.txt")" -ge 63 ] || { echo "FAIL: fewer than 63 PASS lines"; exit 1; }

echo "--- the LIVE proof's plumbing, against stand-in objects (says nothing about live data) ---"
createdb -h "$WORK/run" -p "$PORT" -U postgres t2
psql -h "$WORK/run" -p "$PORT" -U postgres -d t2 -q -v ON_ERROR_STOP=1 -v lockmig="$LOCKMIG" -f "$T/90_live_proof_stubs.sql" >/dev/null
psql -h "$WORK/run" -p "$PORT" -U postgres -d t2 -q -f "$LIVEPROOF" > "$WORK/live_out.txt" 2>&1 || true
sed -e 's/^psql:[^ ]* ERROR:  //' "$WORK/live_out.txt" | grep -E '^(PROOF_REPORT|[ABC]\. |PASS|FAIL|INFO|SUMMARY|   \()' | cut -c1-250
grep -q 'PROOF_REPORT' "$WORK/live_out.txt" || { echo "FAIL: the live proof did not reach its report"; sed -n 1,12p "$WORK/live_out.txt"; exit 1; }
grep -qE '^SUMMARY  PASS [0-9]+  FAIL 0$' "$WORK/live_out.txt" || { echo "FAIL: the live proof reported failures against the stand-in objects"; exit 1; }
[ "$(grep -c '^PASS' "$WORK/live_out.txt")" -ge 20 ] || { echo "FAIL: fewer than 20 PASS lines in the live-proof plumbing check"; exit 1; }

# --- negative controls: the live proof must say FAIL when the lock is wrong ---
for neg in noop everyone; do
  psql -h "$WORK/run" -p "$PORT" -U postgres -d t2 -q -f "$NEGDIR/neg_$neg.sql" > "$WORK/neg_out_$neg.txt" 2>&1 || true
  f="$(grep -E '^SUMMARY' "$WORK/neg_out_$neg.txt" | sed 's/^psql:[^ ]* ERROR:  //')"
  echo "negative control '$neg': $f"
  echo "$f" | grep -qE 'FAIL [1-9]' || { echo "FAIL: the proof did not catch the broken lock '$neg'"; exit 1; }
done
echo "ALL PROOFS PASSED"

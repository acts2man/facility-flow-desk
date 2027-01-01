#!/usr/bin/env bash
# Overseers add and edit medications, never delete one or log a dose (migration 20270104163000). Throwaway PostgreSQL; never live.
# Every function and policy comes from the REAL migration files. As root: runuser -u postgres -- bash scripts/verify-overseer-medication-entry-sql.sh
# Expect: before the migration exactly the three LOCK lines fail; after it none do; after the rollback the same three fail again.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; M="$REPO/supabase/migrations"; T="$REPO/supabase/tests"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -w -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -X -q "$@"; }
fn() { # fn <file> <name>...: those functions, verbatim from the migration
  local f="$1"; shift
  for n in "$@"; do awk -v n="$n" '$0 ~ "^create or replace function public\\." n "\\(" {p=1} p{print} p&&/\$\$;[ \t]*(--.*)?$/{exit}' "$f"; done; }

run -f "$T/medication_rbac/00_fixture.sql" >/dev/null
run -f "$T/medication_rbac/10_seats_and_data.sql" >/dev/null
CAL="$M/20261223093700_overseer_calendar.sql"; CORE="$M/20261203040000_overseer_portal_core.sql"; COVER="$M/20261212191000_overseer_cover.sql"; GRACE="$M/20261215070000_overseer_home_grace.sql"
{ fn "$CAL" overseer__role_of overseer__role; fn "$CORE" overseer__is_overseer overseer__today overseer__my_homes overseer__home_ok; } | run >/dev/null
run -f "$M/20261203040100_overseer_portal_resident_access.sql" -f "$M/20261203120000_overseer_portal_database_locks.sql" -f "$M/20261203155500_overseer_lock_fail_closed.sql" -f "$M/20261212124800_medication_rbac_policies.sql" >/dev/null 2>&1
{ for t in "overseer_cover:$COVER" "user_facility_access_removal:$GRACE"; do awk -v n="${t%%:*}" '$0 ~ "^create table if not exists public\\." n " " {p=1} p{print} p&&/^\);/{exit}' "${t#*:}"; done
  fn "$GRACE" overseer__current_homes overseer__my_homes
  fn "$COVER" overseer__own_homes_of overseer__cover_homes overseer__work_homes overseer_can_access_resident; } | run >/dev/null
[ "$(run -At -c "select count(*) from pg_proc where proname = 'overseer_can_access_resident' and prosrc like '%overseer__work_homes%'")" = 1 ] || { echo "FAIL: the covered-home rule was not loaded"; exit 1; }

check() { # check <label> <expected FAIL count>, and every FAIL must be a LOCK line
  local out bad; out="$(run -At -f "$T/overseer_medication_entry/01_behaviour.sql")"; echo "== $1"; echo "$out"
  [ "$(echo "$out" | grep -c ' | ')" = 22 ] || { echo "FAILED: expected 22 checks"; exit 1; }
  bad="$(echo "$out" | grep -c '^FAIL' || true)"; [ "$bad" = "$2" ] || { echo "FAILED: $bad failing, expected $2"; exit 1; }
  ! echo "$out" | grep '^FAIL' | grep -qv 'LOCK' || { echo "FAILED: a non-LOCK line failed"; exit 1; }; }
check "before the migration (the three LOCK lines must fail)" 3
run -1 -f "$M/20270104163000_overseer_no_dose_logging.sql" >/dev/null 2>&1; run -1 -f "$M/20270104163000_overseer_no_dose_logging.sql" >/dev/null 2>&1
check "after the migration (applied twice)" 0
run -1 -f "$REPO/supabase/rollbacks/20270104163000_rollback_overseer_no_dose_logging.sql" >/dev/null
check "after the rollback" 3
echo "ALL PASS"

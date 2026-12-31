#!/usr/bin/env bash
# Throwaway PG16 proof for 20270103150700_citation_exact_violation.sql (on top of the visit chain). Never touches live.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PGBIN=/usr/lib/postgresql/16/bin
WORK="$(mktemp -d)"; PORT=55471
RUNAS=(); [ "$(id -u)" = 0 ] && { chown postgres "$WORK"; RUNAS=(runuser -u postgres --); }
cleanup(){ "${RUNAS[@]}" $PGBIN/pg_ctl -D "$WORK/d" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${RUNAS[@]}" $PGBIN/initdb -D "$WORK/d" -A trust >/dev/null
"${RUNAS[@]}" $PGBIN/pg_ctl -D "$WORK/d" -o "-p $PORT -k $WORK" -l "$WORK/log" -w start >/dev/null
P=("${RUNAS[@]}" $PGBIN/psql -h "$WORK" -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -X)
"${P[@]}" -d postgres -c "create database t" >/dev/null
"${P[@]}" -d t -f "$ROOT/supabase/tests/facility_visits/01_fixture.sql" >/dev/null
"${P[@]}" -d t -f "$ROOT/supabase/migrations/20261222093100_facility_visits_tab.sql" >/dev/null
"${P[@]}" -d t -f "$ROOT/supabase/tests/facility_visit_uploads/01_fixture_extra.sql" >/dev/null
"${P[@]}" -d t -f "$ROOT/supabase/migrations/20261230101500_home_staff_leader_rule.sql" >/dev/null
"${P[@]}" -d t -1 -f "$ROOT/supabase/migrations/20261230104500_facility_visit_uploads.sql" >/dev/null
"${P[@]}" -d t -f "$ROOT/supabase/tests/visit_type_penalty/01_fixture_extra.sql" >/dev/null
for M in 20261230161500_visit_type_penalty 20261230161600_civil_penalty_task_trigger 20261230161650_civil_penalty_task_guard 20261230161700_facility_visit_delete; do
  "${P[@]}" -d t -1 -f "$ROOT/supabase/migrations/$M.sql" >/dev/null; echo "$M applied once"
  "${P[@]}" -d t -1 -f "$ROOT/supabase/migrations/$M.sql" >/dev/null; echo "$M applied twice (idempotent)"
done
"${P[@]}" -d t -f "$ROOT/supabase/tests/citation_exact_violation/01_fixture_extra.sql" >/dev/null
for M in 20270103150700_citation_exact_violation; do
  "${P[@]}" -d t -1 -f "$ROOT/supabase/migrations/$M.sql" >/dev/null; echo "$M applied once"
  "${P[@]}" -d t -1 -f "$ROOT/supabase/migrations/$M.sql" >/dev/null; echo "$M applied twice (idempotent)"
done
"${P[@]}" -d t -A -t -f "$ROOT/supabase/tests/citation_exact_violation/02_checks.sql"

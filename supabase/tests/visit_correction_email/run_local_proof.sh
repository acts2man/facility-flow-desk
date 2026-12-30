#!/usr/bin/env bash
# Throwaway PG16 proof for 20261230235500_visit_correction_email.sql + 20261230235600_visit_correction_reply_trigger.sql,
# on top of the visit chain. Never touches live. Run: bash supabase/tests/visit_correction_email/run_local_proof.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"; PGBIN=/usr/lib/postgresql/16/bin
WORK="$(mktemp -d)"; PORT=55473
RUNAS=(); [ "$(id -u)" = 0 ] && { chown postgres "$WORK"; RUNAS=(runuser -u postgres --); }
cleanup(){ "${RUNAS[@]}" $PGBIN/pg_ctl -D "$WORK/d" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"${RUNAS[@]}" $PGBIN/initdb -D "$WORK/d" -A trust >/dev/null
"${RUNAS[@]}" $PGBIN/pg_ctl -D "$WORK/d" -o "-p $PORT -k $WORK" -l "$WORK/log" -w start >/dev/null
P=("${RUNAS[@]}" $PGBIN/psql -h "$WORK" -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -X)
"${P[@]}" -d postgres -c "create database t" >/dev/null
T="$ROOT/supabase/tests"; M="$ROOT/supabase/migrations"
"${P[@]}" -d t -f "$T/facility_visits/01_fixture.sql" >/dev/null
"${P[@]}" -d t -f "$M/20261222093100_facility_visits_tab.sql" >/dev/null
"${P[@]}" -d t -f "$T/facility_visit_uploads/01_fixture_extra.sql" >/dev/null
"${P[@]}" -d t -f "$M/20261230101500_home_staff_leader_rule.sql" >/dev/null
"${P[@]}" -d t -1 -f "$M/20261230104500_facility_visit_uploads.sql" >/dev/null
"${P[@]}" -d t -f "$T/visit_type_penalty/01_fixture_extra.sql" >/dev/null
for X in 20261230161500_visit_type_penalty 20261230161600_civil_penalty_task_trigger 20261230161650_civil_penalty_task_guard 20261230161700_facility_visit_delete; do
  "${P[@]}" -d t -1 -f "$M/$X.sql" >/dev/null
done
"${P[@]}" -d t -f "$T/visit_correction_email/01_fixture_extra.sql" >/dev/null
for X in 20261230235500_visit_correction_email 20261230235600_visit_correction_reply_trigger; do
  "${P[@]}" -d t -1 -f "$M/$X.sql" >/dev/null; echo "$X applied once"
  "${P[@]}" -d t -1 -f "$M/$X.sql" >/dev/null; echo "$X applied twice (idempotent)"
done
"${P[@]}" -d t -A -t -f "$T/visit_correction_email/02_checks.sql"

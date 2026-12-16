#!/usr/bin/env bash
# Prove 20261207051500_overseer_duty_engine.sql against a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   TEST_LOGIN_EMAIL=<the test login's address> ./scripts/verify-overseer-duty-engine-sql.sh
#
# The test login's address is read from the environment at run time and is never written to a file in the repo
# (the migration compares an md5 of it).
#
# Order: fixture (live-shaped tables, real roles, a pg_cron stand-in) -> the REAL date helpers, the REAL overseer__today /
# overseer__week_start / overseer__my_homes and the REAL overseer_rule table with its live seed values, all cut out of the
# committed migrations -> synthetic people and homes -> the migration (applied twice) -> behaviour checks -> re-apply over a
# job and a switch the owner turned on -> the rollback, then the migration again.
# MIGRATION_FILE overrides the file under test (the mutation script uses that).
set -euo pipefail

if [ -z "${TEST_LOGIN_EMAIL:-}" ]; then
  echo "set TEST_LOGIN_EMAIL to the test login's address (it is not stored in the repo)"; exit 2
fi

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55471}" \
       TEST_LOGIN_EMAIL="$TEST_LOGIN_EMAIL" MIGRATION_FILE="${MIGRATION_FILE:-}" QUIET="${QUIET:-}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/overseer_duty_engine"
M="$REPO/supabase/migrations"
MIGRATION="${MIGRATION_FILE:-$M/20261207051500_overseer_duty_engine.sql}"
[ -n "$MIGRATION" ] || MIGRATION="$M/20261207051500_overseer_duty_engine.sql"
ROLLBACK="$REPO/supabase/rollbacks/20261207051500_rollback_overseer_duty_engine.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55471}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
say() { [ -n "${QUIET:-}" ] || echo "$@"; }

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

# cut ONE function (from its "create or replace function ..." line to the closing "$$;") out of a committed migration
cut_fn() {  # file, exact start of the create line
  awk -v pat="$2" 'f==0 && index($0,pat)==1 {f=1; print; if (gsub(/\$\$/,"&")>=2) exit; next} f==1 {print; if ($0 ~ /\$\$;[ \t]*$/) exit}' "$1"
}

say "-> fixture"
run -q -f "$T/00_local_fixture.sql" >/dev/null

say "-> the real date helpers (20261117180100_recurring_tasks.sql) and overseer helpers (20261203040000_overseer_portal_core.sql)"
{
  cut_fn "$M/20261117180100_recurring_tasks.sql" "create or replace function public.is_work_day(p_date date)"
  cut_fn "$M/20261117180100_recurring_tasks.sql" "create or replace function public.next_work_day_on_or_after(p_date date)"
  cut_fn "$M/20261117180100_recurring_tasks.sql" "create or replace function public.add_work_days(p_date date, p_n int)"
  cut_fn "$M/20261117180100_recurring_tasks.sql" "create or replace function public.prev_work_day_on_or_before(p_date date)"
  cut_fn "$M/20261117180100_recurring_tasks.sql" "create or replace function public.recurring_task_shift(p_date date, p_rule text)"
  cut_fn "$M/20261203040000_overseer_portal_core.sql" "create or replace function public.overseer__today()"
  cut_fn "$M/20261203040000_overseer_portal_core.sql" "create or replace function public.overseer__week_start(d date)"
  cut_fn "$M/20261203040000_overseer_portal_core.sql" "create or replace function public.overseer__my_homes()"
} > "$WORK/helpers.sql"
for f in is_work_day next_work_day_on_or_after add_work_days prev_work_day_on_or_before recurring_task_shift overseer__today overseer__week_start overseer__my_homes; do
  grep -q "function public.$f(" "$WORK/helpers.sql" || { echo "FAIL: could not cut $f out of the committed migrations"; exit 1; }
done
run -q -f "$WORK/helpers.sql" >/dev/null

say "-> the real overseer_rule table and its live seed values (20261203180000_overseer_rules.sql)"
awk '/^create table if not exists public.overseer_rule/{f=1} f{print} f&&/^on conflict \(key\) do nothing;/{exit}' \
    "$M/20261203180000_overseer_rules.sql" > "$WORK/rules.sql"
test -s "$WORK/rules.sql"
run -q -f "$WORK/rules.sql" >/dev/null

say "-> synthetic people and homes"
run -q -v test_email="$TEST_LOGIN_EMAIL" -f "$T/01_local_seed.sql" >/dev/null

say "-> the LIVE proof batch (assembled exactly as it will be pasted into live), run here against the synthetic data"
bash "$T/assemble_live.sh" "$WORK/live_batch.sql" >/dev/null
LIVE_OUT="$(run -1 -f "$WORK/live_batch.sql" 2>&1 || true)"   # -1: one transaction, like one execute_sql call
grep -E "^(PASS|FAIL|INFO)|RESULT:|ERROR|DETAIL|CONTEXT" <<<"$LIVE_OUT" | sed -e "s/^psql:[^ ]* //" | cut -c1-200 | { [ -n "${QUIET:-}" ] && grep -E "FAIL|ERROR|RESULT" || cat; }
if ! grep -qE "RESULT: [0-9]+ PASS, 0 FAIL" <<<"$LIVE_OUT"; then echo "FAIL: the live proof batch did not pass locally"; grep -E "ERROR|DETAIL|CONTEXT|FAIL" <<<"$LIVE_OUT" | head; exit 1; fi
if [ "$(grep -cE '^(psql:[^ ]* )?(ERROR|FAIL)' <<<"$LIVE_OUT" || true)" -gt 1 ]; then echo "FAIL: unexpected errors in the live proof batch"; exit 1; fi
if [ "$(run -At -c "select count(*) from pg_proc where proname like 'overseer\\_\\_duty\\_%' or proname = 'overseer_duty_engine';")" != "0" ]; then echo "FAIL: the live proof batch left functions behind"; exit 1; fi
if [ "$(run -At -c "select (select count(*) from public.system_alert) || '|' || (select count(*) from public.overseer_rule where key = 'duty_alerts_enabled') || '|' || (select count(*) from cron.job);")" != "0|0|0" ]; then echo "FAIL: the live proof batch left alerts, a switch row or a job behind"; exit 1; fi
say "PASS: the assembled live batch passes against the synthetic data and leaves nothing behind"

say "-> the migration, applied twice (must re-run cleanly)"
run -q -f "$MIGRATION" >/dev/null
run -q -f "$MIGRATION" >/dev/null

say "-> behaviour"
OUT="$(run -v test_email="$TEST_LOGIN_EMAIL" -f "$T/03_local_behaviour.sql" 2>&1 || true)"
echo "$OUT" | grep -E "PASS|FAIL|ERROR|^== " | sed -e 's/^psql:[^ ]* //' -e 's/^NOTICE:  //' | { [ -n "${QUIET:-}" ] && grep -E "FAIL|ERROR" || cat; }
if grep -qE "FAIL|ERROR" <<<"$OUT"; then echo "overseer duty engine: FAILED"; exit 1; fi
P="$(grep -c 'PASS' <<<"$OUT" || true)"
if [ "$P" -lt 120 ]; then echo "overseer duty engine: FAILED (only $P checks reported PASS; the file did not run to the end)"; exit 1; fi
say "behaviour checks passed: $P"

say "-> the read-only live dry run (a standalone SELECT) must equal the engine's own dry run, row for row"
PORT_SQL="$(sed -e 's/;[[:space:]]*$//' "$T/20_live_dry_run_port.sql" | awk -v rep="(select array_agg(g::date) from generate_series(date '2026-12-01', date '2027-01-15', interval '1 day') g)" '
  { while ((i = index($0, "/*DATES-BEGIN*/")) > 0 && (j = index($0, "/*DATES-END*/")) > 0) { $0 = substr($0, 1, i-1) rep substr($0, j+13) } print }')"
grep -q "generate_series(date '2026-12-01'" <<<"$PORT_SQL" || { echo "FAIL: could not set the day range in the port"; exit 1; }
{
  echo "\\set ON_ERROR_STOP on"
  variant() {  # name, min rows expected, setup sql
    cat <<SQL
begin;
select t.on();
$3
create temp table eng on commit drop as
  select d::date as for_day, e.o_action, e.o_duty, e.o_level, e.o_week, e.o_due, e.o_level_date, e.o_overseer, e.o_home, e.o_recipient, e.o_key
    from generate_series(date '2026-12-01', date '2027-01-15', interval '1 day') d, lateral public.overseer_duty_engine(true, d::date) e
   where e.o_action in ('would create', 'skipped: already created') and e.o_key is not null;
create temp table prt on commit drop as
  select for_day, o_action, o_duty, o_level, o_week, o_due, o_level_date, o_overseer, o_home, o_recipient, o_key from ($PORT_SQL) p;
select t.ok('port = engine dry run: $1 (' || (select count(*) from eng) || ' rows)',
  (select count(*) from eng) >= $2
  and (select count(*) from (select * from eng except all select * from prt) a) = 0
  and (select count(*) from (select * from prt except all select * from eng) b) = 0);
rollback;
SQL
  }
  variant "seed as shipped" 150 ""
  variant "after real runs (already-created keys appear as skipped)" 100 "select count(*) from public.overseer_duty_engine(false, '2026-12-07'); select count(*) from public.overseer_duty_engine(false, '2026-12-08'); select count(*) from public.overseer_duty_engine(false, '2026-12-14');"
  variant "submitted, draft, practice and cancelled rows" 100 "insert into public.walkthrough (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001','2026-12-07','submitted',false),('00000000-0000-0000-0000-00000000f002','2026-12-14','draft',false),('00000000-0000-0000-0000-00000000f003','2026-12-14','submitted',true); insert into public.mar_check (facility_id, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001','2026-12-14','submitted',false),('00000000-0000-0000-0000-00000000f003','2026-12-07','submitted',true); insert into public.scorecard (facility_id, kind, week_start, status, is_practice) values ('00000000-0000-0000-0000-00000000f001','resident','2026-12-14','submitted',false),('00000000-0000-0000-0000-00000000f001','facility','2026-12-14','submitted',false),('00000000-0000-0000-0000-00000000f001','staff','2026-12-14','submitted',false),('00000000-0000-0000-0000-00000000f002','resident','2026-12-21','submitted',false),('00000000-0000-0000-0000-00000000f002','resident','2026-12-21','submitted',false);"
  variant "other rhythm, other late days, other start weeks" 100 "select t.rule('rhythm.walkthrough','{\"weekday\":2,\"holiday_shift\":\"previous\",\"late1\":2,\"late2\":4}'::jsonb); select t.rule('rhythm.mar_check','{\"weekday\":5,\"holiday_shift\":\"next\",\"late1\":1,\"late2\":3}'::jsonb); select t.rule('rhythm.scorecard','{\"weekday\":1,\"holiday_shift\":\"next\",\"late1\":1,\"late2\":2}'::jsonb); select t.rule('walkthrough_late_start_week','\"2026-12-14\"'::jsonb); select t.rule('late_flags_start_week','\"2026-12-07\"'::jsonb); select t.rule('mar_check_first_week','\"2026-12-21\"'::jsonb);"
  variant "a Monday and a Tuesday holiday" 100 "insert into public.holidays (holiday_date, name) values ('2026-12-14','m'),('2026-12-08','t'),('2026-12-31','y');"
  variant "no Team Lead, day 2 scope changed" 60 "update public.user_profile set is_active = false where id in ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b2'); select t.rule('late_alert','{\"day1_role\":\"compliance_manager\",\"day1_label\":\"TL\",\"day1_scope\":\"all\",\"day2_role\":\"home_director\",\"day2_label\":\"HD\",\"day2_scope\":\"mine\"}'::jsonb);"
  variant "exclusions removed or changed" 150 "update public.user_profile set exclude_from_task_assignment = false where id = '00000000-0000-0000-0000-0000000000a7'; update public.user_profile set is_active = true where id = '00000000-0000-0000-0000-0000000000a6'; update public.facility set home_number = '6' where id = '00000000-0000-0000-0000-00000000f005'; update public.facility set name = '#9 Garden Home' where id = '00000000-0000-0000-0000-00000000f009'; update public.facility set status = 'active' where id = '00000000-0000-0000-0000-00000000f0bb';"
  variant "malformed rules (scorecard weekday 9, MAR late1 after late2; walkthrough still valid)" 20 "select t.rule('rhythm.scorecard','{\"weekday\":9,\"holiday_shift\":\"previous\",\"late1\":1,\"late2\":2}'::jsonb); select t.rule('rhythm.mar_check','{\"weekday\":3,\"holiday_shift\":\"next\",\"late1\":3,\"late2\":2}'::jsonb);"
} > "$WORK/port_check.sql"
PORT_OUT="$(run -f "$WORK/port_check.sql" 2>&1 || true)"
grep -E "PASS|FAIL|ERROR|DETAIL" <<<"$PORT_OUT" | sed -e 's/^psql:[^ ]* //' -e 's/^NOTICE:  //' | cut -c1-200 | { [ -n "${QUIET:-}" ] && grep -E "FAIL|ERROR" || cat; }
if grep -qE "FAIL|ERROR" <<<"$PORT_OUT"; then echo "overseer duty engine: the live dry-run port DIFFERS from the engine"; exit 1; fi
if [ "$(grep -c 'PASS: port = engine' <<<"$PORT_OUT" || true)" != "8" ]; then echo "FAIL: expected 8 port comparisons"; exit 1; fi

say "-> applied again over a job and a switch the owner turned on"
run -q -c "select cron.alter_job((select jobid from cron.job where jobname = 'overseer-duty-engine-daily'), active := true);
           update public.overseer_rule set value = 'true'::jsonb where key = 'duty_alerts_enabled';
           update public.overseer_rule set value = '14'::jsonb where key = 'late_alert_hour';" >/dev/null
run -q -f "$MIGRATION" >/dev/null
AFTER="$(run -At -c "select (select count(*) from cron.job where jobname = 'overseer-duty-engine-daily') || '|' ||
                            (select active from cron.job where jobname = 'overseer-duty-engine-daily') || '|' ||
                            (select value from public.overseer_rule where key = 'duty_alerts_enabled') || '|' ||
                            (select value from public.overseer_rule where key = 'late_alert_hour');")"
if [ "$AFTER" != "1|true|true|14" ]; then echo "FAIL: re-applying the migration changed the job or a rule the owner had set: $AFTER"; exit 1; fi
say "PASS: re-applying the migration keeps an active job active, the switch on and the owner's hour"

say "-> rollback, then the migration again"
run -q -f "$ROLLBACK" >/dev/null
LEFT="$(run -At -c "select (select count(*) from pg_proc where proname like 'overseer\\_\\_duty\\_%' or proname = 'overseer_duty_engine')
                         || '|' || (select count(*) from cron.job where jobname = 'overseer-duty-engine-daily')
                         || '|' || (select count(*) from public.overseer_rule where key = 'duty_alerts_enabled')
                         || '|' || (select count(*) from public.overseer_rule where key in ('late_alert','late_alert_hour','rhythm.walkthrough','late_flags_start_week'));")"
if [ "$LEFT" != "0|0|0|4" ]; then echo "FAIL: after the rollback expected 0 functions, 0 jobs, 0 switch rows and the 4 other rules kept, got $LEFT"; exit 1; fi
say "PASS: the rollback removes the 9 functions, the job and the switch, and leaves the other overseer rules alone"
run -q -f "$MIGRATION" >/dev/null
AGAIN="$(run -At -c "select (select count(*) from pg_proc where proname like 'overseer\\_\\_duty\\_%' or proname = 'overseer_duty_engine') || '|' || (select active from cron.job where jobname = 'overseer-duty-engine-daily') || '|' || (select value from public.overseer_rule where key = 'duty_alerts_enabled');")"
if [ "$AGAIN" != "9|false|false" ]; then echo "FAIL: migration after rollback expected 9|false|false, got $AGAIN"; exit 1; fi
say "PASS: the migration after a rollback restores 9 functions, an INACTIVE job and the switch OFF"
say "overseer duty engine: all local checks passed"

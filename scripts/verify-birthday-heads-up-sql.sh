#!/usr/bin/env bash
# Prove 20261204018000_birthday_heads_up_overseers.sql against a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-birthday-heads-up-sql.sh
#
# Order: fixture -> the REAL overseer__my_homes() (cut out of the overseer migration) -> the REAL existing birthday
# migrations -> synthetic people -> snapshot of the existing generator ("before") -> the new migration, applied twice ->
# snapshot again ("after", must be identical) -> behaviour checks -> migration applied a third time -> SQL line format
# compared with the screen's own JavaScript (birthdayLine) for every day of a leap year.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/birthday_heads_up"
M="$REPO/supabase/migrations"
MIGRATION="${MIGRATION_FILE:-$M/20261204018000_birthday_heads_up_overseers.sql}"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "-> fixture"
run -q -f "$T/00_local_fixture.sql" >/dev/null

echo "-> the real overseer__my_homes() from 20261203040000_overseer_portal_core.sql"
awk '/^create or replace function public.overseer__my_homes\(\)/{f=1} f{print} f&&/^\$\$;/{exit}' \
    "$M/20261203040000_overseer_portal_core.sql" > "$WORK/my_homes.sql"
test -s "$WORK/my_homes.sql"
run -q -f "$WORK/my_homes.sql" >/dev/null

echo "-> the real existing birthday report migrations"
run -q -f "$M/20261016132344_weekly_birthday_report.sql" >/dev/null
run -q -f "$M/20261016225120_birthday_report_rsc_coverage_assignees.sql" >/dev/null

echo "-> synthetic people, homes and residents"
run -q -f "$T/01_local_seed.sql" >/dev/null

echo "-> snapshot of the existing generator BEFORE"
run -q -f "$T/02_local_snapshot.sql" -v label=before >/dev/null

echo "-> the LIVE proof batch (assembled exactly as it will be pasted into live), run here against the synthetic data"
bash "$T/assemble_live.sh" "$WORK/live_batch.sql" >/dev/null
LIVE_OUT="$(run -1 -f "$WORK/live_batch.sql" 2>&1 || true)"   # -1: one transaction, like one execute_sql call
echo "$LIVE_OUT" | { grep -E "^(PASS|FAIL|INFO)|RESULT:|ERROR|DETAIL|CONTEXT" || true; } | sed -e "s/^psql:[^ ]* //" | cut -c1-220
if ! echo "$LIVE_OUT" | grep -q "RESULT: [0-9]* PASS, 0 FAIL"; then echo "FAIL: the live proof batch did not pass locally"; echo "$LIVE_OUT" | grep -E "ERROR|DETAIL|CONTEXT" | head; exit 1; fi
if [ "$(run -At -c "select count(*) from pg_proc where proname like 'birthday\\_heads\\_up%' or proname = 'generate_birthday_heads_up_tasks';")" != "0" ]; then echo "FAIL: the live proof batch left functions behind"; exit 1; fi

echo "-> new migration (applied twice: must re-run cleanly)"
run -q -f "$MIGRATION" >/dev/null
run -q -f "$MIGRATION" >/dev/null

echo "-> snapshot of the existing generator AFTER, compared with BEFORE"
run -q -f "$T/02_local_snapshot.sql" -v label=after >/dev/null
DIFF="$(run -At -c "select item from snap.digest b join snap.digest a using (item) where b.label = 'before' and a.label = 'after' and b.val is distinct from a.val;")"
if [ -n "$DIFF" ]; then echo "FAIL: the existing generator changed: $DIFF"; exit 1; fi
N="$(run -At -c "select count(*) from snap.digest where label = 'after';")"
if [ "$N" != "3" ]; then echo "FAIL: expected 3 digests, got $N"; exit 1; fi
echo "PASS: existing generator identical before and after (dry-run rows, real-run task + alert rows, function/trigger/index/config/cron definitions)"

echo "-> behaviour"
OUT="$(run -f "$T/03_local_behaviour.sql" 2>&1 || true)"
echo "$OUT" | grep -E "PASS|FAIL|ERROR|^== " | sed -e 's/^psql:[^ ]* //' -e 's/^NOTICE:  //'
if echo "$OUT" | grep -qE "FAIL|ERROR"; then echo "birthday heads-up: FAILED"; exit 1; fi
P="$(echo "$OUT" | grep -c 'PASS')"
echo "behaviour checks passed: $P"

echo "-> migration applied a third time over a cron job the owner switched on"
run -q -f "$MIGRATION" >/dev/null
run -f "$T/04_local_after_reapply.sql" 2>&1 | grep -E "PASS|FAIL|ERROR" | sed 's/^psql:[^ ]* //;s/^NOTICE:  //'

echo "-> SQL line format vs the screen's JavaScript (every day of 2028, a leap year)"
run -At -F '|' -c "select d::date, public.birthday_heads_up_line('12', 'Jo Doe', d::date, 80 + (extract(doy from d)::int % 20))
                     from generate_series(date '2028-01-01', date '2028-12-31', interval '1 day') d order by 1;" > "$WORK/sql_lines.txt"
( cd "$REPO" && node --input-type=module -e "
import { birthdayLine } from './src/lib/weeklyBirthdays.js';
import fs from 'node:fs';
const rows = fs.readFileSync(process.argv[1], 'utf8').trim().split('\n');
let bad = 0;
for (const r of rows) {
  const i = r.indexOf('|'); const iso = r.slice(0, i); const sqlLine = r.slice(i + 1);
  const doy = Math.round((Date.UTC(+iso.slice(0,4), +iso.slice(5,7)-1, +iso.slice(8,10)) - Date.UTC(2028,0,1)) / 864e5) + 1;
  const js = birthdayLine({ home_number: '12', resident_name: 'Jo Doe', birthday: iso, turning: 80 + (doy % 20) });
  if (js !== sqlLine) { bad++; if (bad < 4) console.log('DIFF', iso, JSON.stringify(js), JSON.stringify(sqlLine)); }
}
if (bad) { console.log('FAIL: ' + bad + ' differences'); process.exit(1); }
console.log('PASS: SQL and JavaScript print the same line on all ' + rows.length + ' days');
" "$WORK/sql_lines.txt" )
echo "birthday heads-up: all local checks passed"

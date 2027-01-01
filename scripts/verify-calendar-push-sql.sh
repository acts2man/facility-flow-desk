#!/usr/bin/env bash
# Prove the calendar phone-notification migration (on top of both calendar migrations) on a THROWAWAY PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-calendar-push-sql.sh
# The overseer helpers it relies on are taken from the REAL migrations by name (never retyped); the tables are minimal copies
# (supabase/tests/overseer_calendar/00_fixture.sql). Every check calls the functions as the real `authenticated` role with that
# login's id, the way the app does. PostgreSQL refuses to run as root; as root this re-runs itself as `nobody`.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then
  REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
  OUTF="${OUT:-/tmp/calendar-push-proof.txt}"; : > "$OUTF"; chmod 666 "$OUTF"
  exec su -s /bin/bash nobody -c "REPO='$REPO' OUT='$OUTF' MIG_OVERRIDE='${MIG_OVERRIDE:-}' bash '$REPO/scripts/verify-calendar-push-sql.sh' $*"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/overseer_calendar"; M="$REPO/supabase/migrations"; X="$REPO/supabase/tests/overseer_cover/extract_fn.py"
one() { local m; m=$(ls "$M"/*_"$1".sql 2>/dev/null); [ -n "$m" ] && [ "$(printf '%s\n' "$m" | wc -l)" = 1 ] || { echo "FAIL: expected exactly one migration named *_$1.sql" >&2; exit 1; }; printf '%s' "$m"; }
MIG1="$(one overseer_calendar)"
MIG2="$(one calendar_locations_invites_task_plans)"
MIG="${MIG_OVERRIDE:-$(one calendar_push_reminders)}"
T3="$REPO/supabase/tests/calendar_push"
MIG4="$(one task_push_queue)"; T4="$REPO/supabase/tests/task_push_queue"   # task notifications use the same phones
T2="$REPO/supabase/tests/calendar_round2"
OUT="${OUT:-/dev/null}"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55564}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
say() { printf '%s\n' "$*" | tee -a "$OUT"; }

CORE="$(one overseer_portal_core)"; GRACE="$(one overseer_home_grace)"; COVER="$(one overseer_cover)"
: > "$WORK/helpers.sql"
for f in overseer__role overseer__is_overseer overseer__is_leadership overseer__week_start overseer__today; do
  python3 -I "$X" "$CORE" "$f" >> "$WORK/helpers.sql"; echo >> "$WORK/helpers.sql"; done
for f in overseer__current_homes overseer__my_homes; do python3 -I "$X" "$GRACE" "$f" >> "$WORK/helpers.sql"; echo >> "$WORK/helpers.sql"; done
for f in overseer__own_homes_of overseer__cover_homes overseer__work_homes overseer_can_access_resident; do
  python3 -I "$X" "$COVER" "$f" >> "$WORK/helpers.sql"; echo >> "$WORK/helpers.sql"; done
cat >> "$WORK/helpers.sql" <<'SQL'
revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__is_leadership(), public.overseer__current_homes(),
  public.overseer__my_homes(), public.overseer__own_homes_of(uuid), public.overseer__cover_homes(), public.overseer__work_homes() from public;
grant execute on function public.overseer_can_access_resident(text) to authenticated;
SQL
[ "$(grep -c '^create or replace function' "$WORK/helpers.sql")" = 11 ] || { echo "FAIL: expected 11 overseer functions from the real migrations"; exit 1; }

RUN=(psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q)
"${RUN[@]}" -f "$T/00_fixture.sql" -f "$T2/00_fixture_extra.sql" -f "$T3/00_fixture_vault.sql" -f "$WORK/helpers.sql" -f "$T/05_seed.sql" >/dev/null
"${RUN[@]}" -c "insert into t.before select id, t.role_now(id) from public.user_profile" >/dev/null
"${RUN[@]}" -f "$MIG1" >/dev/null
"${RUN[@]}" -f "$MIG2" >/dev/null
"${RUN[@]}" -f "$MIG" >/dev/null
"${RUN[@]}" -f "$MIG" >/dev/null          # applying twice is harmless
"${RUN[@]}" -f "$T/10_checks.sql" >/dev/null   # round 1 still holds
"${RUN[@]}" -f "$T2/20_checks.sql" >/dev/null  # round 2 still holds
"${RUN[@]}" -f "$T3/30_checks.sql" >/dev/null
"${RUN[@]}" -f "$MIG4" >/dev/null
"${RUN[@]}" -f "$MIG4" >/dev/null
"${RUN[@]}" -f "$T4/40_checks.sql" >/dev/null
psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -X -At -c "select case when pass then 'PASS' else 'FAIL' end || ' | ' || name || case when pass then '' else '   <<< ' || coalesce(detail, '') end from t.out order by ord" | tee -a "$OUT"
FAILS=$(psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -X -At -c "select count(*) from t.out where not pass")
TOTAL=$(psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -X -At -c "select count(*) from t.out")
say ""; say "CALENDAR PUSH (round 1 + round 2 + notification + task notification checks): $TOTAL checks, $FAILS failed"
[ "$FAILS" = 0 ]

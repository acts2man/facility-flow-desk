#!/usr/bin/env bash
# Prove the overseer-cover migration on a THROWAWAY PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-overseer-cover-sql.sh              the proof (27 seats x 27 medication cases per state, window / role / grant / RPC checks)
#   ./scripts/verify-overseer-cover-sql.sh --mutants    also applies 21 deliberately broken copies of the migration; each must FAIL the proof
# PostgreSQL refuses to run as root; as root this re-runs itself as `nobody`. Output also goes to $OUT.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then
  REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
  OUTF="${OUT:-/tmp/overseer-cover-proof.txt}"; : > "$OUTF"; chmod 666 "$OUTF"
  exec su -s /bin/bash nobody -c "REPO='$REPO' OUT='$OUTF' bash '$REPO/scripts/verify-overseer-cover-sql.sh' $*"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/overseer_cover"; MT="$REPO/supabase/tests/medication_rbac"; M="$REPO/supabase/migrations"
MIG="$M/20261212191000_overseer_cover.sql"
one() { local m; m=$(ls "$M"/*_"$1".sql 2>/dev/null); [ -n "$m" ] && [ "$(printf '%s\n' "$m" | wc -l)" = 1 ] || { echo "FAIL: expected exactly one migration named *_$1.sql" >&2; exit 1; }; printf '%s' "$m"; }
OUT="${OUT:-/dev/null}"; MUTANTS=0; [ "${1:-}" = "--mutants" ] && MUTANTS=1
WORK="$(mktemp -d)"; PORT="${PGPORT:-55541}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
say() { printf '%s\n' "$*" | tee -a "$OUT"; }

# The overseer functions, taken from the REAL migrations by name (never retyped).
CORE="$(one overseer_portal_core)"; SCHED="$(one overseer_schedule_read)"
: > "$WORK/helpers.sql"
for f in overseer__role overseer__is_leadership overseer__is_overseer overseer__my_homes overseer__home_ok overseer__today overseer__setting overseer__portal_open overseer__practice_ok overseer_today overseer_portal_my_access; do
  python3 -I "$T/extract_fn.py" "$CORE" "$f" >> "$WORK/helpers.sql"; echo >> "$WORK/helpers.sql"
done
python3 -I "$T/extract_fn.py" "$SCHED" overseer_schedule_homes >> "$WORK/helpers.sql"
cat >> "$WORK/helpers.sql" <<'SQL'
revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__is_leadership(), public.overseer__my_homes(), public.overseer__home_ok(uuid), public.overseer__today(), public.overseer__setting(text), public.overseer__portal_open(), public.overseer__practice_ok() from public;
revoke all on function public.overseer_today(uuid), public.overseer_portal_my_access(), public.overseer_schedule_homes() from public;
grant execute on function public.overseer_today(uuid), public.overseer_portal_my_access(), public.overseer_schedule_homes() to authenticated, service_role;
SQL
[ "$(grep -c '^create or replace function' "$WORK/helpers.sql")" = 12 ] || { echo "FAIL: expected 12 overseer functions from the real migrations"; exit 1; }

# build NAME MIGRATION_FILE -> a fresh database with everything up to and including the S2 matrix and the 'before' snapshot, then the given migration
build() {
  local db="$1" mig="$2"
  createdb -h "$WORK/run" -p "$PORT" -U postgres "$db"
  local run=(psql -h "$WORK/run" -p "$PORT" -U postgres -d "$db" -v ON_ERROR_STOP=1 -X -q)
  "${run[@]}" -f "$MT/00_fixture.sql" -f "$T/00_cover_fixture.sql" -f "$WORK/helpers.sql" -f "$MT/10_seats_and_data.sql" -f "$MT/20_battery.sql" -f "$T/05_cover_helpers.sql" >/dev/null
  "${run[@]}" -f "$(one overseer_portal_resident_access)" -f "$(one overseer_portal_database_locks)" -f "$(one overseer_lock_fail_closed)" -f "$M/20261212124800_medication_rbac_policies.sql" >/dev/null
  "${run[@]}" -c "select rbac_t.run_state('S2_with_pr_c'); select cover_t.snapshot('before');" >/dev/null
  "${run[@]}" -f "$mig" >/dev/null
}
runchecks() { # db -> prints failures, returns number of failures
  local db="$1"; local run=(psql -h "$WORK/run" -p "$PORT" -U postgres -d "$db" -v ON_ERROR_STOP=1 -X -q -At)
  "${run[@]}" -f "$T/10_cover_checks.sql" >/dev/null
  "${run[@]}" -c "select cover_t.run_all()" >/dev/null
}

say "=== overseer cover proof: the real migration"
build real "$MIG"
runchecks real
psql -h "$WORK/run" -p "$PORT" -U postgres -d real -X -At -c "select grp || ' | ' || case when pass then 'PASS' else 'FAIL' end || ' | ' || name || case when pass then '' else '   <<< ' || coalesce(detail, '') end from cover_t.out order by ord" | tee -a "$OUT"
FAILS=$(psql -h "$WORK/run" -p "$PORT" -U postgres -d real -X -At -c "select count(*) from cover_t.out where not pass")
TOTAL=$(psql -h "$WORK/run" -p "$PORT" -U postgres -d real -X -At -c "select count(*) from cover_t.out")
say ""; say "REAL MIGRATION: $TOTAL checks, $FAILS failed"
[ "$FAILS" = 0 ] || { say "FAIL: the real migration does not pass its own proof"; exit 1; }

if [ "$MUTANTS" = 1 ]; then
  say ""; say "=== mutation checks: each deliberately broken copy must FAIL the proof (or not even apply)"
  survived=0
  for mname in $(grep -oE "^ 'M[0-9]+_[a-z0-9_]+'" "$T/mutate.py" | tr -d " '"); do
    python3 -I "$T/mutate.py" "$mname" "$MIG" "$WORK/$mname.sql" || { say "FAIL: could not build mutant $mname"; exit 1; }
    if ! build "db_$mname" "$WORK/$mname.sql" 2>"$WORK/err.txt"; then
      say "caught  $mname   (the mutant did not even apply: $(head -c 120 "$WORK/err.txt" | tr '\n' ' '))"; continue
    fi
    if ! runchecks "db_$mname" 2>"$WORK/err.txt"; then
      say "caught  $mname   (the proof stopped with an error: $(head -c 120 "$WORK/err.txt" | tr '\n' ' '))"; continue
    fi
    n=$(psql -h "$WORK/run" -p "$PORT" -U postgres -d "db_$mname" -X -At -c "select count(*) from cover_t.out where not pass")
    first=$(psql -h "$WORK/run" -p "$PORT" -U postgres -d "db_$mname" -X -At -c "select name from cover_t.out where not pass order by ord limit 1")
    if [ "$n" -gt 0 ]; then say "caught  $mname   ($n checks failed; first: $first)"; else say "SURVIVED $mname"; survived=$((survived+1)); fi
  done
  say ""; say "MUTANTS SURVIVED: $survived"
  [ "$survived" = 0 ] || exit 1
fi
say "OK"

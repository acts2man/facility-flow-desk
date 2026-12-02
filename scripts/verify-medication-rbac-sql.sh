#!/usr/bin/env bash
# Prove the medication RBAC migration on a THROWAWAY PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-medication-rbac-sql.sh        (PostgreSQL refuses to run as root; as root this re-runs itself as `nobody`)
# Three states, same 22 seats x 21 cases each:
#   S0_live_today     = what production is right now (one open policy per table)
#   S1_overseer_only  = after the overseer portal migrations 2 and 3 (the REAL files, unedited) and the four helper functions from migration 1
#   S2_with_pr_c      = after 20261204000000_medication_rbac_policies.sql
# Output goes to $OUT (default: a file next to the repo's scratch dir) as well as the terminal.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then
  REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
  OUTF="${OUT:-/tmp/medication-rbac-proof.txt}"; : > "$OUTF"; chmod 666 "$OUTF"
  exec su -s /bin/bash nobody -c "REPO='$REPO' OUT='$OUTF' bash '$REPO/scripts/verify-medication-rbac-sql.sh'"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/medication_rbac"; M="$REPO/supabase/migrations"
# The overseer migrations are found by NAME (their stamps have already been re-chosen once); exactly one file must match.
one() { local m; m=$(ls "$M"/*_"$1".sql 2>/dev/null); [ -n "$m" ] && [ "$(printf '%s\n' "$m" | wc -l)" = 1 ] || { echo "FAIL: expected exactly one migration named *_$1.sql" >&2; exit 1; }; printf '%s' "$m"; }
OUT="${OUT:-/dev/null}"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55531}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -d t -v ON_ERROR_STOP=1 -X "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
say() { printf '%s\n' "$*" | tee -a "$OUT"; }
q() { run -At -c "$1" | tee -a "$OUT"; }

# The four overseer helper functions, taken from the REAL migration 1 by name (not retyped), granted the way migration 1 grants them (none to clients).
CORE="$(one overseer_portal_core)"
awk '/^create or replace function public\.(overseer__role|overseer__is_overseer|overseer__my_homes|overseer__home_ok)\(/{p=1} p{print} p&&/^\$\$;/{p=0}' "$CORE" > "$WORK/core_helpers.sql"
[ "$(grep -c '^create or replace function' "$WORK/core_helpers.sql")" = 4 ] || { echo "FAIL: expected 4 helper functions from migration 1"; exit 1; }
cat >> "$WORK/core_helpers.sql" <<'SQL'
revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid) from public;
SQL

run -q -f "$T/00_fixture.sql" >/dev/null
run -q -f "$T/10_seats_and_data.sql" >/dev/null
run -q -f "$T/20_battery.sql" >/dev/null
run -q -f "$T/30_audit_and_report.sql" >/dev/null

say "=== S0_live_today (fixture = production as read on 2026-12-02: one open policy per table)"
q "select 'cases run: ' || rbac_t.run_state('S0_live_today')"

run -q -f "$WORK/core_helpers.sql" >/dev/null
run -q -f "$(one overseer_portal_resident_access)" >/dev/null
run -q -f "$(one overseer_portal_database_locks)" >/dev/null
say "=== S1_overseer_only (overseer migrations 2 and 3 applied, files unedited)"
q "select 'cases run: ' || rbac_t.run_state('S1_overseer_only')"

run -q -f "$M/20261204000000_medication_rbac_policies.sql" >/dev/null
say "=== S2_with_pr_c (20261204000000_medication_rbac_policies.sql applied)"
q "select 'cases run: ' || rbac_t.run_state('S2_with_pr_c')"

for s in S0_live_today S1_overseer_only S2_with_pr_c; do
  say ""; say "##### MATRIX $s   legend: rN = N rows visible | ok = insert allowed | nK = K rows touched | X = refused(42501) | X<code> = other refusal"
  q "select * from rbac_t.matrix('$s')"
done
say ""; say "##### POLICIES AND GRANTS IN S2"
q "select polrelid::regclass || ' | ' || polname || ' | ' || case polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end || ' | ' || case when polpermissive then 'permissive' else 'RESTRICTIVE' end from pg_policy where polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) order by 1"
q "select 'grant ' || table_name || ' ' || grantee || ': ' || string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_schema='public' and table_name in ('medication','medication_log') and grantee in ('authenticated','anon','service_role') group by table_name, grantee order by 1"
say ""; say "##### CHANGES S0_live_today -> S2_with_pr_c (what production sees once the overseer migrations and this one are both applied)"
q "select * from rbac_t.totals('S0_live_today','S2_with_pr_c')"
q "select * from rbac_t.diff_pairs('S0_live_today','S2_with_pr_c')"
say ""; say "##### CHANGES S1_overseer_only -> S2_with_pr_c (what THIS migration alone changes)"
q "select * from rbac_t.totals('S1_overseer_only','S2_with_pr_c')"
q "select * from rbac_t.diff_pairs('S1_overseer_only','S2_with_pr_c')"
say ""; say "##### AUDIT RE-CHECK (S2)"
q "select * from rbac_t.audit_check()"
say ""; say "##### EVERY CASE THAT DIFFERS S0 -> S2 (seat | table | command | case | before -> after)"
q "select * from rbac_t.diff_cases('S0_live_today','S2_with_pr_c')"

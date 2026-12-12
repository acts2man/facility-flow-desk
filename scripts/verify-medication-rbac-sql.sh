#!/usr/bin/env bash
# Prove the medication RBAC migration on a THROWAWAY PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-medication-rbac-sql.sh        (PostgreSQL refuses to run as root; as root this re-runs itself as `nobody`)
# Three states, same 27 seats x 27 cases each (the live dry run uses 23 seats and the first 25 cases):
#   S0_live_today     = what production is right now (one open policy per table)
#   S1_overseer_only  = after the overseer portal migrations 2 and 3 and the fail-closed lock fix 20261203155500 (the REAL files, unedited) and the four helper functions from migration 1
#   S2_with_pr_c      = after 20261212124800_medication_rbac_policies.sql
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
run -q -f "$T/40_extra_checks.sql" >/dev/null

say "=== S0_live_today (fixture = production as read on 2026-12-02: one open policy per table)"
q "select 'cases run: ' || rbac_t.run_state('S0_live_today')"

run -q -f "$WORK/core_helpers.sql" >/dev/null
run -q -f "$(one overseer_portal_resident_access)" >/dev/null
run -q -f "$(one overseer_portal_database_locks)" >/dev/null
run -q -f "$(one overseer_lock_fail_closed)" >/dev/null     # 20261203155500: overseer_lock_applies() fails CLOSED (any home_overseer row, any order, active or not)
say "=== S1_overseer_only (overseer migrations 2 and 3 and the fail-closed fix 20261203155500 applied, files unedited)"
q "select 'cases run: ' || rbac_t.run_state('S1_overseer_only')"

run -q -f "$M/20261212124800_medication_rbac_policies.sql" >/dev/null
say "=== S2_with_pr_c (20261212124800_medication_rbac_policies.sql applied)"
q "select 'cases run: ' || rbac_t.run_state('S2_with_pr_c')"

for s in S0_live_today S1_overseer_only S2_with_pr_c; do
  say ""; say "##### MATRIX $s   legend: rN = N rows visible | ok = insert allowed | nK = K rows touched | X = refused(42501) | B = refused(23001: medication has logs) | X<code> = other refusal"
  q "select * from rbac_t.matrix('$s')"
done
say ""; say "##### CASES: $(run -At -c "select string_agg(case_ord || '=' || case_name, '  ' order by case_ord) from rbac_t.cases()")"
say ""; say "##### EXPECTATIONS (written from the rules, not copied from a run) vs the S2 matrix"
EXP="$(run -At -c "select * from rbac_t.check_expected('S2_with_pr_c')")"; say "$EXP"
echo "$EXP" | grep -q " 0 mismatches" || { say "FAIL: the S2 matrix does not match the expectations"; exit 1; }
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
AUD="$(run -At -c "select * from rbac_t.audit_check()")"; say "$AUD"
! echo "$AUD" | grep -q '^AUDIT FAIL' || { say "FAIL: an audit check failed"; exit 1; }
say ""; say "##### EXTRA CHECKS (exact error text, privileges, grants, triggers, the screen's home rules)"
XC="$(run -At -c "select * from rbac_t.extra_checks()")"; say "$XC"
! echo "$XC" | grep -q '^FAIL' || { say "FAIL: an extra check failed"; exit 1; }
say "extra checks: $(echo "$XC" | grep -c '^PASS') PASS, $(echo "$XC" | grep -c '^FAIL' || true) FAIL"
say ""; say "##### ROLLBACK: the rollback file applied after the migration must put the tables back exactly where the overseer migrations alone leave them (S1)"
run -q -f "$REPO/supabase/rollbacks/20261212124800_rollback_medication_rbac_policies.sql" >/dev/null
q "select 'S3_after_rollback cases run: ' || rbac_t.run_state('S3_after_rollback')"
RBD="$(run -At -c "select count(*) from rbac_t.diff_cases('S1_overseer_only','S3_after_rollback')")"; say "cases that differ S1_overseer_only -> S3_after_rollback: $RBD (must be 0)"
RBL="$(run -At -c "select (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'medication%' and proname not like 'medication_audit%') || ' functions, ' || (select count(*) from pg_trigger t where not t.tgisinternal and t.tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) and t.tgname not like '%audit%') || ' non-audit triggers, policies: ' || (select string_agg(polrelid::regclass || ':' || polname, ' ' order by polrelid::regclass::text, polname) from pg_policy where polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass))")"; say "left behind after the rollback: $RBL"
[ "$RBD" = 0 ] && echo "$RBL" | grep -q '^0 functions, 0 non-audit triggers, policies: medication:authenticated_all medication:medication_overseer_home_lock medication_log:authenticated_all medication_log:medication_log_overseer_home_lock$' || { say "FAIL: the rollback does not restore S1"; exit 1; }
say "PASS: the rollback restores S1 exactly (0 differing cases, 0 functions and triggers left, the two open policies and the two overseer locks back)"
say ""; say "##### EVERY CASE THAT DIFFERS S0 -> S2 (seat | table | command | case | before -> after)"
q "select * from rbac_t.diff_cases('S0_live_today','S2_with_pr_c')"

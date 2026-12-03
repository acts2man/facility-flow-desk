#!/usr/bin/env bash
# Reproduces the whole local proof on a throwaway PostgreSQL 16 cluster. Nothing here can reach a live database.
#   runuser -u postgres -- bash supabase/tests/sql_batch_chunking/run_all.sh        (PostgreSQL refuses to run as root)
# needs: PostgreSQL 16 binaries, python3 with psycopg2, and `git fetch origin claude/overseer-portal-pr-b2 claude/overseer-portal-pr-b3` done once
# (the ~400 KB batch comes from ed658246; the 172,715-byte lock batch and the --ascii/--rollback guard_build.py come from pr-b3 1de3967e).
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; REPO="$(cd "$HERE/../../.." && pwd)"
BASE="${SBC_WORK:-/var/tmp/sbc_run}"; export PGPORT="${PGPORT:-55601}"; export PGSOCK="$BASE/s"
rm -rf "$BASE"; mkdir -p "$BASE/ov" "$BASE/b3" "$BASE/s" "$BASE/r1" "$BASE/r2" "$BASE/r3" "$BASE/r4"
git -c safe.directory="$REPO" -C "$REPO" archive ed658246 supabase | tar -x -C "$BASE/ov"
git -c safe.directory="$REPO" -C "$REPO" archive 1de3967e supabase | tar -x -C "$BASE/b3"
B3GB="$BASE/b3/supabase/tests/overseer_portal/guard_build.py"
bash "$BASE/b3/supabase/tests/overseer_portal/assemble_lock_fail_closed_proof.sh" "$BASE/lock.sql" >/dev/null
[ "$(sha256sum "$BASE/lock.sql" | cut -d" " -f1)" = 83bbda9d0d4d23efeda3dde73afadb9d24aedafe094ccae93291988a460e8a74 ] || { echo "lock batch sha256 differs from the owner's"; exit 1; }
GUARD_BUILD="$B3GB" GUARD_FLAGS=--ascii bash "$HERE/build_real400.sh" "$BASE/ov/supabase" "$BASE/real400a.sql"
GUARD_FLAGS=--ascii python3 "$HERE/make_synth.py" "$BASE/synth_a" "$B3GB" 400000
GB="$BASE/ov/supabase/tests/overseer_portal/guard_build.py"
bash "$HERE/build_real400.sh" "$BASE/ov/supabase" "$BASE/real400.sql"
python3 "$HERE/make_synth.py" "$BASE/synth" "$GB" 400000
SYNTH_SLEEP=30 python3 "$HERE/make_synth.py" "$BASE/synth_slow" "$GB" 400000
initdb -U postgres -A trust -D "$BASE/data" >/dev/null
pg_ctl -D "$BASE/data" -o "-k $BASE/s -p $PGPORT -c listen_addresses='' -c max_wal_size=2GB" -l "$BASE/log" -w start >/dev/null
trap 'pg_ctl -D "$BASE/data" -m immediate stop >/dev/null 2>&1 || true' EXIT
psql -h "$BASE/s" -p "$PGPORT" -U postgres -q -v ON_ERROR_STOP=1 <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role sbadmin login createrole createdb bypassrls;   -- like Supabase's postgres: owns the schema, BYPASSRLS, NOT superuser
grant anon, authenticated, service_role to sbadmin;        -- Supabase's postgres can SET ROLE to them (INFERRED from how the overseer proofs run); needed for the role-switch probes
create database t encoding 'UTF8' lc_collate 'C' lc_ctype 'C' template template0 owner sbadmin;
\c t
alter schema public owner to sbadmin;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role sbadmin in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role sbadmin in schema public grant all on functions to anon, authenticated, service_role;
SQL
python3 "$HERE/run_local_tests.py" "$BASE/r1" "$GB" "$BASE/real400.sql" "$BASE/synth/synth.sql" | tee "$BASE/suite1.log" | cut -c1-260
python3 "$HERE/run_footprint_tests.py" "$BASE/r2" "$BASE/real400.sql" "$BASE/synth/synth.sql" \
  pg_ctl -D "$BASE/data" -m immediate -w -o "-k $BASE/s -p $PGPORT -c listen_addresses='' -c max_wal_size=2GB" -l "$BASE/log" restart | tee "$BASE/suite2.log" | cut -c1-260
python3 "$HERE/run_lo_tests.py" "$BASE/r3" "$GB" "$BASE/real400.sql" "$BASE/synth/synth.sql" \
  pg_ctl -D "$BASE/data" -m immediate -w -o "-k $BASE/s -p $PGPORT -c listen_addresses='' -c max_wal_size=2GB" -l "$BASE/log" restart | tee "$BASE/suite3.log" | cut -c1-260
python3 "$HERE/run_oneline_tests.py" "$BASE/r4" "$B3GB" "$BASE/lock.sql" "$BASE/real400a.sql" "$BASE/synth_a/synth.sql" | tee "$BASE/suite4.log" | cut -c1-260
bash "$HERE/make_oneline_files.sh" "$BASE/lock.sql" "$BASE/real400a.sql" "$BASE/generated" >/dev/null
if cmp -s "$BASE/generated/SHA256SUMS" "$HERE/generated/SHA256SUMS"; then echo "PASS O10 the committed one-line files (generated/) are byte-identical to freshly generated ones | $(cut -c1-16 "$BASE/generated/SHA256SUMS" | tr '\n' ' ')" | tee -a "$BASE/suite4.log"; else echo "FAIL O10 committed one-line files differ from freshly generated ones" | tee -a "$BASE/suite4.log"; fi
echo "TOTAL: PASS $(cat "$BASE"/suite*.log | grep -c '^PASS') FAIL $(cat "$BASE"/suite*.log | grep -c '^FAIL ')"

#!/usr/bin/env bash
# Proof for supabase/migrations/20261215183500_fire_extinguisher_service.sql on a THROWAWAY PostgreSQL cluster.
# Nothing here touches the live database. It loads supabase/tests/fire_extinguisher/00_local_fixture.sql, runs the WHOLE
# migration and checks.sql in one transaction that always ends in RAISE EXCEPTION, then applies the migration for real
# twice (re-applying must be clean and must not schedule a second cron job).
# usage: runuser -u postgres -- bash supabase/tests/fire_extinguisher/verify_local.sh   (initdb refuses to run as root)
set -uo pipefail
cd "$(dirname "$0")/../../.."
root="$PWD"; d="$root/supabase/tests/fire_extinguisher"
mig="$root/supabase/migrations/20261215183500_fire_extinguisher_service.sql"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
work="$(mktemp -d)"; data="$work/pg"; sock="$work/sock"; mkdir -p "$sock"
cleanup() { "$PGBIN/pg_ctl" -D "$data" -s -m immediate stop >/dev/null 2>&1; rm -rf "$work"; }
trap cleanup EXIT
"$PGBIN/initdb" -D "$data" -U postgres --auth=trust >"$work/initdb.log" 2>&1 || { tail -20 "$work/initdb.log"; exit 1; }
"$PGBIN/pg_ctl" -D "$data" -o "-k $sock -h '' -c fsync=off" -l "$work/pg.log" -w start >/dev/null 2>&1 || { tail "$work/pg.log"; exit 1; }
export PGHOST="$sock" PGUSER=postgres PGDATABASE=postgres
psql -v ON_ERROR_STOP=1 -q -f "$d/00_local_fixture.sql" || exit 1

{ echo 'begin;'; cat "$mig" "$d/checks.sql"; } > "$work/proof.sql"
psql -q -f "$work/proof.sql" > "$work/proof.out" 2>&1
grep -E '^(PASS|FAIL)|PROOF' "$work/proof.out" | sed 's/^psql:[^ ]* //; s/^ERROR:  //'
npass="$(grep -c '^PASS' "$work/proof.out")"; nfail="$(grep -c '^FAIL' "$work/proof.out")"
grep -q 'PROOF (rolled back)' "$work/proof.out" || { echo "proof did not finish:"; cat "$work/proof.out"; nfail=$((nfail+1)); }

left="$(psql -tAc "select count(*) from pg_class where relname='facility_fire_extinguisher_service'")"
echo "table left after the rolled-back proof: $left (want 0)"; [ "$left" = 0 ] || nfail=$((nfail+1))

psql -v ON_ERROR_STOP=1 -q -f "$mig" >/dev/null || { echo "FAIL migration does not apply"; nfail=$((nfail+1)); }
psql -v ON_ERROR_STOP=1 -q -f "$mig" >/dev/null || { echo "FAIL migration is not re-appliable"; nfail=$((nfail+1)); }
jobs="$(psql -tAc "select count(*) from cron.job where jobname='fire-extinguisher-reminders-daily'")"
echo "cron jobs after two applies: $jobs (want 1)"; [ "$jobs" = 1 ] || nfail=$((nfail+1))
ok="$(psql -qtAc "insert into facility_document (facility_id, entity_type) values (gen_random_uuid(), 'fire_extinguisher') returning 1")"
echo "facility_document accepts entity_type fire_extinguisher: $ok (want 1)"; [ "$ok" = 1 ] || nfail=$((nfail+1))
echo "RESULT: $npass pass, $nfail fail"
[ "$nfail" = 0 ]

#!/usr/bin/env bash
# Throwaway local PG16: stubs, the migration twice (re-run safe), checks. PGPORT defaults to 55471, PGHOST to /tmp/pgr.
set -euo pipefail
cd "$(dirname "$0")/../../.."
P="runuser -u postgres -- psql -h ${PGHOST:-/tmp/pgr} -p ${PGPORT:-55471} -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists reposition_proof" -c "create database reposition_proof"
D="$P -d reposition_proof"
$D -f supabase/tests/resident_reposition_orders/01_stub.sql
$D -1 -f supabase/migrations/20261230194700_resident_reposition_orders.sql
$D -1 -f supabase/migrations/20261230194700_resident_reposition_orders.sql
$D -f supabase/tests/resident_reposition_orders/02_checks.sql
$D -1 -f supabase/rollbacks/20261230194700_rollback_resident_reposition_orders.sql
$D -c "select 1/(case when to_regprocedure('public.care_order_read(uuid)') is null then 1 else 0 end) as rollback_removed_functions" >/dev/null
$P -c "drop database reposition_proof"
echo "ALL CHECKS PASSED"

#!/usr/bin/env bash
# Throwaway local PG16 (port 55439): stubs, the migration twice, checks.
set -euo pipefail
cd "$(dirname "$0")/../../.."
P="runuser -u postgres -- psql -p ${PGPORT:-55439} -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists home_rooms_proof" -c "create database home_rooms_proof"
D="$P -d home_rooms_proof"
$D -f supabase/tests/home_rooms_sketches/01_stub.sql
$D -f supabase/migrations/20261230190000_home_setup_rooms_and_sketches.sql
$D -f supabase/migrations/20261230190000_home_setup_rooms_and_sketches.sql
$D -f supabase/tests/home_rooms_sketches/02_checks.sql
$P -c "drop database home_rooms_proof"

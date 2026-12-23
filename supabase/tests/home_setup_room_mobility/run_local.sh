#!/usr/bin/env bash
# Throwaway database on a local PG16 (port 55439): stubs, the two home setup migrations, the new one, then the checks.
set -euo pipefail
cd "$(dirname "$0")/../../.."
P="runuser -u postgres -- psql -p ${PGPORT:-55439} -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists home_setup_mobility_proof" -c "create database home_setup_mobility_proof"
for f in supabase/tests/home_setup_room_mobility/01_local_pg16_stub_setup.sql \
         supabase/migrations/20261217080000_home_setup.sql \
         supabase/migrations/20261217103000_home_setup_room_kind_notes.sql \
         supabase/migrations/20261218140500_home_setup_room_mobility.sql \
         supabase/migrations/20261218140500_home_setup_room_mobility.sql \
         supabase/tests/home_setup_room_mobility/02_checks.sql; do
  $P -d home_setup_mobility_proof -f "$f"
done
$P -c "drop database home_setup_mobility_proof"

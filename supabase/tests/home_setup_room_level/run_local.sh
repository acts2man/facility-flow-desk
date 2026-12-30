#!/usr/bin/env bash
# Throwaway local PG16 (port 55439): stubs, the old home setup migrations with old room settings, the new migration twice, checks.
set -euo pipefail
cd "$(dirname "$0")/../../.."
P="runuser -u postgres -- psql -p ${PGPORT:-55439} -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists home_setup_level_proof" -c "create database home_setup_level_proof"
D="$P -d home_setup_level_proof"
for f in supabase/tests/home_setup_room_level/01_stub.sql supabase/migrations/20261217080000_home_setup.sql \
         supabase/migrations/20261217103000_home_setup_room_kind_notes.sql supabase/migrations/20261218140500_home_setup_room_mobility.sql; do
  $D -f "$f"
done
$D -c "update public.room set care_kind='hospice', hospice_bedridden=true where room_number='3'; update public.room set care_kind='bedridden', mobility='non_ambulatory', hospice_bedridden=true where room_number='2'; update public.room set mobility='ambulatory' where room_number='1';"
$D -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='authenticated') then null; end if; end \$\$;"
$D -f supabase/migrations/20261230180000_home_setup_room_level_hospice_waiver.sql
$D -f supabase/migrations/20261230180000_home_setup_room_level_hospice_waiver.sql
$D -f supabase/tests/home_setup_room_level/02_checks.sql
$P -c "drop database home_setup_level_proof"

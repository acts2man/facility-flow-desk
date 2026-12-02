#!/usr/bin/env bash
# The combined rolled-back batch, with the integrity guard. Same file order as assemble_all.sh.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
python3 "$d/guard_build.py" "${1:-/tmp/combined_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" setup_01a="$d/01a_setup.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" run_01b="$d/01b_run.sql" locks_setup_02a="$d/02a_locks_setup.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" locks_run_02b="$d/02b_locks_run.sql" storage_setup_03a="$d/03a_storage_setup.sql" mig4="$m/20261203120100_overseer_portal_storage_locks.sql" storage_run_03b="$d/03b_storage_run.sql"

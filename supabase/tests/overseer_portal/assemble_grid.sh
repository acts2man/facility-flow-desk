#!/usr/bin/env bash
# PR B write grid: core + migration 2 + seats (02a) + grid before + migration 3 + grid after. Ends in RAISE; nothing persists.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
python3 "$d/guard_build.py" "${1:-/tmp/grid_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" seats_02a="$d/02a_locks_setup.sql" grid_before_05a="$d/05a_grid_before.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" grid_after_05b="$d/05b_grid_after.sql"

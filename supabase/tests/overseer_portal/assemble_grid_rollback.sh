#!/usr/bin/env bash
# Call 3: fingerprint, core, migration 2, seats, write grid before, migration 3, write grid after, migration 4, rollbacks 4 / 3 / 1+2, fingerprint, report. Ends in RAISE.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"; rb="$d/../../rollbacks"
python3 "$d/guard_build.py" "${1:-/tmp/grid_rollback_guarded.sql}" snapshot_07a="$d/07a_rollback_snapshot.sql" core="$m/20261203040000_overseer_portal_core.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" seats_02a="$d/02a_locks_setup.sql" grid_before_05a="$d/05a_grid_before.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" grid_after_05b="$d/05b_grid_after.sql" mig4="$m/20261203120100_overseer_portal_storage_locks.sql" rb4="$rb/20261203120100_rollback_overseer_portal_storage_locks.sql" rb3="$rb/20261203120000_rollback_overseer_portal_database_locks.sql" rb12="$rb/20261203040100_rollback_overseer_portal_core_and_resident_access.sql" report_07b="$d/07b_rollback_report.sql"

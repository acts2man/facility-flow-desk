#!/usr/bin/env bash
# Rollback test: fingerprint, apply migrations 1-4, roll back 4, 3, then 1+2, fingerprint again and compare. Ends in RAISE; nothing persists.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"; rb="$d/../../rollbacks"
python3 "$d/guard_build.py" "${1:-/tmp/rollback_guarded.sql}" snap_07a="$d/07a_rollback_snapshot.sql" core="$m/20261203040000_overseer_portal_core.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" mig4="$m/20261203120100_overseer_portal_storage_locks.sql" rb4="$rb/20261203120100_rollback_overseer_portal_storage_locks.sql" rb3="$rb/20261203120000_rollback_overseer_portal_database_locks.sql" rb12="$rb/20261203040100_rollback_overseer_portal_core_and_resident_access.sql" report_07b="$d/07b_rollback_report.sql"

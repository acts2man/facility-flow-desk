#!/usr/bin/env bash
# Storage-lock proof only (migrations 1, 2, 3, 4 in order, each needed by the next). Ends in RAISE; nothing persists.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
cat "$m/20261203040000_overseer_portal_core.sql" "$d/01a_setup.sql" "$m/20261203040100_overseer_portal_resident_access.sql" "$d/02a_locks_setup.sql" "$m/20261203120000_overseer_portal_database_locks.sql" "$d/03a_storage_setup.sql" "$m/20261203120100_overseer_portal_storage_locks.sql" "$d/03c_storage_only_run.sql"

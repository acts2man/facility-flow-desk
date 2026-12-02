#!/usr/bin/env bash
# Proven migrations 1-4 + the standard test harness, then ONE independent probe file (written by the reviewer, run unmodified).
# Usage: assemble_with_probe.sh /path/to/probe.sql   The probe must end in RAISE EXCEPTION so nothing persists.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
cat "$m/20261201140500_overseer_portal_core.sql" "$d/01a_setup.sql" "$m/20261201193000_overseer_portal_resident_access.sql" "$d/02a_locks_setup.sql" "$m/20261201200000_overseer_portal_database_locks.sql" "$d/03a_storage_setup.sql" "$m/20261201203000_overseer_portal_storage_locks.sql" "$1"

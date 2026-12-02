#!/usr/bin/env bash
# ONE rolled-back batch for the locks proof: core + migration 2 + setup/before + migration 3 + after. Always ends in RAISE.
set -e
d="$(cd "$(dirname "$0")" && pwd)"
cat "$d/../../migrations/20261201140500_overseer_portal_core.sql" "$d/../../migrations/20261201193000_overseer_portal_resident_access.sql" "$d/02a_locks_setup.sql" "$d/../../migrations/20261201200000_overseer_portal_database_locks.sql" "$d/02b_locks_run.sql"

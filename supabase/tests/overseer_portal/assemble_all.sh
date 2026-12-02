#!/usr/bin/env bash
# ONE rolled-back batch: core + setup + migration 2 + walkthrough/storage/MAR tests + locks setup + migration 3 + locks tests
# + file-storage setup + migration 4 + file-storage tests. Ends in RAISE; nothing persists.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
cat "$m/20261201140500_overseer_portal_core.sql" "$d/01a_setup.sql" "$m/20261201193000_overseer_portal_resident_access.sql" "$d/01b_run.sql" "$d/02a_locks_setup.sql" "$m/20261201200000_overseer_portal_database_locks.sql" "$d/02b_locks_run.sql" "$d/03a_storage_setup.sql" "$m/20261201203000_overseer_portal_storage_locks.sql" "$d/03b_storage_run.sql"

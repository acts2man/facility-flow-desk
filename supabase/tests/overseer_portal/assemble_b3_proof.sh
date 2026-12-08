#!/usr/bin/env bash
# B3 proof batch (rolled back): PR A + PR B + B2 applied inside the batch, then B3's before/after measurement, B3, and the named tests.
# Usage: assemble_b3_proof.sh OUT.sql [EMIT_DIR]. Ends in RAISE.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
EMIT=(); [ -n "$2" ] && EMIT=(--emit "$2")
python3 "$d/guard_build.py" "${1:-/tmp/b3_proof_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" seats_02a="$d/02a_locks_setup.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" mig4="$m/20261203120100_overseer_portal_storage_locks.sql" mig_b2="$m/20261203150000_overseer_resident_document_readonly.sql" b3_before_09a="$d/09a_b3_before.sql" mig_b3="$m/20261203155000_overseer_home_scope_facility_tables.sql" b3_after_09b="$d/09b_b3_after.sql" "${EMIT[@]}"

#!/usr/bin/env bash
# B2 proof batch (rolled back): PR A + PR B applied inside the batch, then B2's before/after measurement and named tests.
# Usage: assemble_b2_proof.sh OUT.sql [EMIT_DIR]. Ends in RAISE.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
EMIT=(); [ -n "$2" ] && EMIT=(--emit "$2")
python3 "$d/guard_build.py" "${1:-/tmp/b2_proof_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" seats_02a="$d/02a_locks_setup.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" mig4="$m/20261203120100_overseer_portal_storage_locks.sql" b2_before_08a="$d/08a_b2_before.sql" mig_b2="$m/20261203150000_overseer_resident_document_readonly.sql" b2_after_08b="$d/08b_b2_after.sql" "${EMIT[@]}"

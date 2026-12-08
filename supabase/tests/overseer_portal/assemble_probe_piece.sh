#!/usr/bin/env bash
# Reviewer probe piece N (1-6) on the CURRENT files: PR A + PR B + B2 applied inside the batch, then the piece. Always ends in RAISE (rolled back).
# Usage: assemble_probe_piece.sh N OUT.sql [EMIT_DIR]
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"; n="$1"
piece=$(ls "$d"/probe/piece${n}_*.sql | head -1); [ -f "$piece" ] || { echo "no piece $n" >&2; exit 1; }
EMIT=(); [ -n "$3" ] && EMIT=(--emit "$3")
python3 "$d/guard_build.py" "${2:-/tmp/probe_piece${n}.sql}" core="$m/20261203040000_overseer_portal_core.sql" setup_01a="$d/01a_setup.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" seats_02a="$d/02a_locks_setup.sql" mig3="$m/20261203120000_overseer_portal_database_locks.sql" storage_setup_03a="$d/03a_storage_setup.sql" mig4="$m/20261203120100_overseer_portal_storage_locks.sql" mig_b2="$m/20261203150000_overseer_resident_document_readonly.sql" piece${n}="$piece" "${EMIT[@]}"

#!/usr/bin/env bash
# PR A re-run: core + migration 2 and their proofs, nothing from PR B. Usage: assemble_rerun_a.sh OUT.sql [EMIT_DIR]. Ends in RAISE (rolled back).
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
EMIT=(); [ -n "$2" ] && EMIT=(--emit "$2")
python3 "$d/guard_build.py" "${1:-/tmp/rerun_a_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" setup_01a="$d/01a_setup.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" run_01b="$d/01b_run.sql" seats_02a="$d/02a_locks_setup.sql" sweep_06="$d/06_sweep_test.sql" fncheck="@functions:$m/20261203040000_overseer_portal_core.sql,$m/20261203040100_overseer_portal_resident_access.sql" report_99a="$d/99_report_a.sql" "${EMIT[@]}"

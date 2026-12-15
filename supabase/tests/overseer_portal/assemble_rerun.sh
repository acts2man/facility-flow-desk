#!/usr/bin/env bash
# THE COMBINED RE-RUN (everything in one rolled-back batch). Usage: assemble_rerun.sh OUT.sql [EMIT_DIR]
# Order: core, setup, migration 2, walkthrough/MAR run, seats, sweep test, migration 3, locks run, storage setup, migration 4,
#        function-body check (all 4 migrations), storage run (stores its report), final compact report (raises).
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
M="$m/20261203040000_overseer_portal_core.sql,$m/20261203040100_overseer_portal_resident_access.sql,$m/20261203120000_overseer_portal_database_locks.sql,$m/20261203120100_overseer_portal_storage_locks.sql"
EMIT=(); [ -n "$2" ] && EMIT=(--emit "$2")
python3 "$d/guard_build.py" "${1:-/tmp/rerun_guarded.sql}" \
  core="$m/20261203040000_overseer_portal_core.sql" setup_01a="$d/01a_setup.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" \
  run_01b="$d/01b_run.sql" seats_02a="$d/02a_locks_setup.sql" sweep_06="$d/06_sweep_test.sql" \
  mig3="$m/20261203120000_overseer_portal_database_locks.sql" locks_run_02b="$d/02b_locks_run.sql" storage_setup_03a="$d/03a_storage_setup.sql" \
  mig4="$m/20261203120100_overseer_portal_storage_locks.sql" fncheck="@functions:$M" storage_run_03b="$d/03b_storage_run.sql" report_99="$d/99_report.sql" "${EMIT[@]}"

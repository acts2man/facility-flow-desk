#!/usr/bin/env bash
# Call 2: the walkthrough/MAR run (core, 01a, migration 2, 01b), then the sweep test, then a report of the tail of part 1 and the sweep. Ends in RAISE.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
python3 "$d/guard_build.py" "${1:-/tmp/part1_sweep_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" setup_01a="$d/01a_setup.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql" run_01b="$d/01b_run.sql" seats_02a="$d/02a_locks_setup.sql" sweep_06="$d/06_sweep_test.sql" report_01z="$d/01z_report_tail.sql"

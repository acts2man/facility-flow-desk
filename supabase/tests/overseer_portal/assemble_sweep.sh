#!/usr/bin/env bash
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
python3 "$d/guard_build.py" "${1:-/tmp/sweep_guarded.sql}" core="$m/20261203040000_overseer_portal_core.sql" seats_02a="$d/02a_locks_setup.sql" sweep_06="$d/06_sweep_test.sql"

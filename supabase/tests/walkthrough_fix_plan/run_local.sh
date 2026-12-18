#!/usr/bin/env bash
# Local PostgreSQL 16 proof (stub tables, no live data). Usage: PSQL="psql -p 55439 -d scratch" bash run_local.sh
# Applies the migration TWICE (it must be re-runnable), then runs the plan/submit checks and the old-path checks.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261218153500_walkthrough_fix_plan.sql"
PSQL=${PSQL:-psql}
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/00_stubs.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$mig"
$PSQL -q -v ON_ERROR_STOP=1 -f "$mig"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/01_data.sql"
$PSQL -f "$here/02_plan_and_submit.sql"
$PSQL -f "$here/03_old_path.sql"

#!/usr/bin/env bash
# Local PG16 proof (never live). Usage: PSQL="psql -h /tmp -p 55441 -d <db>" bash run_local.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261218171500_visit_two_hour_cap_practice_for_overseers.sql"
$PSQL -v ON_ERROR_STOP=1 -q -f "$here/00_stubs.sql"
$PSQL -v ON_ERROR_STOP=1 -q -f "$mig"
$PSQL -v ON_ERROR_STOP=1 -q -f "$mig"   # applied twice: no error, no duplicate
$PSQL -v ON_ERROR_STOP=1 -q -At -f "$here/02_checks.sql"

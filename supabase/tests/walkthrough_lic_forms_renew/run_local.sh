#!/usr/bin/env bash
# Local PostgreSQL 16 proof (stub tables, no live data). Usage: PSQL="psql -p 55440 -d scratch" bash run_local.sh
# Applies 20261218153500 and 20261218160500 (what this builds on), then this migration TWICE (it must be re-runnable), then
# the checks, then the rollback (which must put walkthrough_submit back to the 20261218160500 text).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
PSQL=${PSQL:-psql}
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/00_stubs.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218153500_walkthrough_fix_plan.sql"
$PSQL -q -v ON_ERROR_STOP=1 -c "insert into public.walkthrough_item (code,label,category,sort,section,per_resident) values ('F01','Resident file','files',2610,'forms',true),('F02','Employee file','files',2620,'forms',true);"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218160500_walkthrough_forms_choices.sql"
before=$($PSQL -Atc "select md5(prosrc) from pg_proc where proname='walkthrough_submit'")
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218163500_walkthrough_lic_forms_renew.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218163500_walkthrough_lic_forms_renew.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/01_data.sql"
$PSQL -f "$here/02_checks.sql"
echo "--- rollback"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../rollbacks/20261218163500_rollback_walkthrough_lic_forms_renew.sql"
after=$($PSQL -Atc "select md5(prosrc) from pg_proc where proname='walkthrough_submit'")
[ "$before" = "$after" ] && echo "PASS rollback restores the 20261218160500 walkthrough_submit ($after)" || { echo "FAIL rollback text differs"; exit 1; }

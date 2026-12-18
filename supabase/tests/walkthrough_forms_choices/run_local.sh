#!/usr/bin/env bash
# Local PostgreSQL 16 proof (stub tables, no live data). Usage: PSQL="psql -p 55439 -d scratch" bash run_local.sh
# Applies 20261218153500 (the function this one builds on), then this migration TWICE (it must be re-runnable), then the checks.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
PSQL=${PSQL:-psql}
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/00_stubs.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218153500_walkthrough_fix_plan.sql"
$PSQL -q -v ON_ERROR_STOP=1 -c "insert into public.walkthrough_item (code,label,category,sort,section,per_resident) values ('F01','Resident file','files',2610,'forms',true),('F02','Employee file','files',2620,'forms',true);"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218160500_walkthrough_forms_choices.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../migrations/20261218160500_walkthrough_forms_choices.sql"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/01_data.sql"
$PSQL -f "$here/02_forms.sql"
echo "--- rollback"
$PSQL -q -v ON_ERROR_STOP=1 -f "$here/../../rollbacks/20261218160500_rollback_walkthrough_forms_choices.sql"
$PSQL -c "select code, active from public.walkthrough_item where code in ('F01','F02','F01-602') order by code;"
$PSQL -c "select count(*) as fns_with_form_issue from pg_proc where proname in ('walkthrough_save_answers','walkthrough_get','walkthrough_submit') and prosrc like '%form_issue%';"

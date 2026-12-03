#!/usr/bin/env bash
# build_real400.sh OVERSEER_SUPABASE_DIR OUT.sql  - the REAL guarded overseer batch, built with the repo's own guard_build.py
# (from origin/claude/overseer-portal-pr-b2, ed658246), plus ONE duplicate segment of post_merge_check_a.sql to reach ~400 KB (labelled pad_pm_check_a).
set -euo pipefail
B="$1"; OUT="$2"; m=$B/migrations; t=$B/tests/overseer_portal; r=$B/rollbacks; p=$t/probe
M="$m/20261203040000_overseer_portal_core.sql,$m/20261203040100_overseer_portal_resident_access.sql,$m/20261203120000_overseer_portal_database_locks.sql,$m/20261203120100_overseer_portal_storage_locks.sql,$m/20261203150000_overseer_resident_document_readonly.sql"
args=( core="$m/20261203040000_overseer_portal_core.sql" setup_01a="$t/01a_setup.sql" mig2="$m/20261203040100_overseer_portal_resident_access.sql"
 run_01b="$t/01b_run.sql" seats_02a="$t/02a_locks_setup.sql" sweep_06="$t/06_sweep_test.sql"
 mig3="$m/20261203120000_overseer_portal_database_locks.sql" locks_run_02b="$t/02b_locks_run.sql" storage_setup_03a="$t/03a_storage_setup.sql"
 mig4="$m/20261203120100_overseer_portal_storage_locks.sql" mig_b2="$m/20261203150000_overseer_resident_document_readonly.sql"
 fncheck="@functions:$M" storage_run_03b="$t/03b_storage_run.sql"
 b2_before_08a="$t/08a_b2_before.sql" b2_after_08b="$t/08b_b2_after.sql" grid_before_05a="$t/05a_grid_before.sql" grid_after_05b="$t/05b_grid_after.sql"
 snap_07a="$t/07a_rollback_snapshot.sql" rep_07b="$t/07b_rollback_report.sql"
 pm_check_a="$t/post_merge_check_a.sql" pm_check_b="$t/post_merge_check_b.sql" pm_check_b2="$t/post_merge_check_b2.sql"
 rb1="$r/20261203040100_rollback_overseer_portal_core_and_resident_access.sql" rb2="$r/20261203120000_rollback_overseer_portal_database_locks.sql"
 rb3="$r/20261203120100_rollback_overseer_portal_storage_locks.sql" rb4="$r/20261203150000_rollback_overseer_resident_document_readonly.sql" )
i=0; for f in "$p"/*.sql; do i=$((i+1)); args+=( "probe$i=$f" ); done
args+=( pad_pm_check_a="$t/post_merge_check_a.sql" report_99="$t/99_report.sql" )
GB="${GUARD_BUILD:-$t/guard_build.py}"   # GUARD_BUILD / GUARD_FLAGS: use the pr-b3 guard_build.py (has --ascii) for the one-line mode
python3 "$GB" "$OUT" "${args[@]}" ${GUARD_FLAGS:-} | tail -1

#!/usr/bin/env bash
# Migration-7 proof batch (the overseer lock fails closed), rolled back.
# Order: 10a (setup + BEFORE checks, 11 seats) -> migrations 1-6 -> 10m (MID checks, same 11 seats) -> migration 7 -> function-body check of
# all 7 files -> 10b (AFTER checks, overseer, executive and grants tests, PASS/FAIL list, PREPARE zz_lfc_report). MID -> AFTER isolates migration 7. Built with guard_build.py --ascii (no non-ASCII byte in the batch) and
# --rollback zz_lfc_report (BEGIN ... ROLLBACK; then EXECUTE zz_lfc_report prints the report and the database state after the rollback).
# Regenerate the three check files first if lock_fail_closed_checks.py changed:  python3 lock_fail_closed_checks.py
# Usage: assemble_lock_fail_closed_proof.sh OUT.sql [EMIT_DIR]
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
EMIT=(); [ -n "$2" ] && EMIT=(--emit "$2")
M1="$m/20261203040000_overseer_portal_core.sql"; M2="$m/20261203040100_overseer_portal_resident_access.sql"
M3="$m/20261203120000_overseer_portal_database_locks.sql"; M4="$m/20261203120100_overseer_portal_storage_locks.sql"
M5="$m/20261203150000_overseer_resident_document_readonly.sql"; M6="$m/20261203155000_overseer_home_scope_facility_tables.sql"
M7="$m/20261203155500_overseer_lock_fail_closed.sql"
python3 "$d/guard_build.py" "${1:-/tmp/lock_fail_closed_proof.sql}" \
  before_10a="$d/10a_lock_fail_closed_before.sql" \
  mig1="$M1" mig2="$M2" mig3="$M3" mig4="$M4" mig5="$M5" mig6="$M6" \
  mid_10m="$d/10m_lock_fail_closed_mid.sql" \
  mig7="$M7" \
  functions="@functions:$M1,$M2,$M3,$M4,$M5,$M6,$M7" \
  after_10b="$d/10b_lock_fail_closed_after.sql" \
  --ascii --rollback zz_lfc_report --timeout 240s "${EMIT[@]}"

#!/usr/bin/env bash
# Prints the one batch to run on live: the three migration files, then the checks (always ends in RAISE EXCEPTION).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
for f in 20270103010000_payroll_page_grant_own_pay_block 20270103010100_payroll_grant_staff_read 20270103010200_payroll_grant_timecard_read; do
  cat "$here/../../migrations/$f.sql"; echo
done
cat "$here/02_checks.sql"

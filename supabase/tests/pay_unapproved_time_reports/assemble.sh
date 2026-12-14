#!/usr/bin/env bash
# Prints the ONE batch to paste into a single execute_sql call on live:
# the migration text, then the proof. The proof always ends in RAISE EXCEPTION,
# so nothing it creates or changes persists.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261214190000_pay_unapproved_time_reports_opt_in.sql"
echo
cat "$here/01_rollback_test.sql"

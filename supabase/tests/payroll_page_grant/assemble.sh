#!/usr/bin/env bash
# Prints the one batch to run on live: migration text, then the checks (always ends in RAISE EXCEPTION).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20270103010000_payroll_page_grant_own_pay_block.sql"
echo
cat "$here/02_checks.sql"

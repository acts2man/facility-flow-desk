#!/usr/bin/env bash
# Prints the migration followed by the checks, for one rolled-back execute_sql call.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261217041500_collector_credit_billing_side_payments.sql" "$here/01_checks.sql"

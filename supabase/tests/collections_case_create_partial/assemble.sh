#!/usr/bin/env bash
# Prints the migration followed by the checks, for one rolled-back execute_sql call.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261215231500_collections_case_create_and_partial_payment.sql" "$here/01_checks.sql"

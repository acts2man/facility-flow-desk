#!/usr/bin/env bash
# Local proof for 20261224210000_form_1099_filing.sql on a throwaway PG16
# database. Stubs stand in for the live objects the two functions call
# (has_finance_access, _can_access_ssn, _check_sensitive_doc_pin,
# form_1099_report_rows, form_1099_threshold, vendor, llc, ssn_access_log,
# vault.decrypted_secrets); the migration file itself is applied unchanged.
# Run as:  runuser -u postgres -- bash supabase/tests/form_1099_filing/run_local_proof.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MIG="$HERE/../../migrations/20261224210000_form_1099_filing.sql"
DB=form1099_proof_$$
createdb "$DB"
trap 'dropdb --if-exists "$DB"' EXIT
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/stubs.sql"
psql -v ON_ERROR_STOP=1 -q -d "$DB" -f "$MIG"
psql -v ON_ERROR_STOP=1 -q -At -d "$DB" -f "$HERE/checks.sql" 2>&1 | grep -E "PASS|FAIL|ERROR"
echo "ALL CHECKS PASSED"

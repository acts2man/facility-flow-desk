#!/usr/bin/env bash
# Builds the ONE rolled-back proof batch for the ACH payee bank-details savers:
# the migration text followed by supabase/tests/ach_payee_bank_details/01_rollback_test.sql.
# Paste the output into a single execute_sql call on live. The DO block always
# ends in RAISE EXCEPTION, so the functions, fixtures and audit rows roll back;
# the report comes back as the error text and must read "0 FAILED".
#
# Usage: bash scripts/verify-ach-bank-details.sh > /tmp/ach_proof.sql
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
mig="$(ls "$root"/supabase/migrations/*_ach_payee_bank_details_edit.sql | tail -1)"
proof="$root/supabase/tests/ach_payee_bank_details/01_rollback_test.sql"
[ -f "$mig" ] || { echo "migration not found" >&2; exit 1; }
[ -f "$proof" ] || { echo "proof not found" >&2; exit 1; }
if grep -qiE '^\s*drop\s' "$mig"; then echo "migration contains DROP; refusing" >&2; exit 1; fi
grep -q "raise exception E'\\\\n==== ACH payee bank details" "$proof" || { echo "proof does not end in RAISE EXCEPTION" >&2; exit 1; }
cat "$mig"
printf '\n'
cat "$proof"

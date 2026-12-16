#!/usr/bin/env bash
# Builds the one rolled-back live batch: BEGIN, the migration text, the checks, and a final RAISE that undoes
# everything (the gate registration, the policies, the functions). NOTIFY inside a rolled-back transaction is
# never delivered, so PostgREST does not reload. Output: stdout, paste into a single SQL call.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
echo "begin;"
cat "$ROOT/supabase/migrations/20261216061000_mfa_enforced_in_database.sql"
sed "s/raise notice 'ALL CHECKS PASSED: %', passes;/raise exception 'ALL CHECKS PASSED: % (dry run, rolled back)', passes;/" \
  "$ROOT/supabase/tests/mfa_enforced_in_database/01_checks.sql"

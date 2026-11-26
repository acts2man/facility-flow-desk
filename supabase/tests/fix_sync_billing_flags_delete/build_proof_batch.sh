#!/usr/bin/env bash
# Builds the proof as ONE statement: the template with its "-- @@MIGRATION@@" line replaced by the migration, run via
# EXECUTE. One statement = one transaction; it always ends in RAISE EXCEPTION, so nothing persists.
set -euo pipefail
cd "$(dirname "$0")/../../.."
python3 - <<'PY'
t = open("supabase/tests/fix_sync_billing_flags_delete/01_rollback_test.template.sql").read()
m = open("supabase/migrations/20261126021500_fix_sync_billing_flags_delete.sql").read()
assert "$mig$" not in m
t = t.replace("  -- @@MIGRATION@@", "  execute $mig$\n" + m + "\n$mig$;")
print(t)
PY

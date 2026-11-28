#!/usr/bin/env bash
# Builds the proof as ONE statement (template with the migration run through EXECUTE). One statement = one transaction; it
# always ends in RAISE EXCEPTION, so nothing persists. Prints the SQL to stdout.
set -euo pipefail
cd "$(dirname "$0")/../../.."
python3 - <<'PY'
t = open("supabase/tests/definer_revoke_batch3/01_rollback_test.template.sql").read()
m = open("supabase/migrations/20261128023000_definer_revoke_batch3_role_helpers.sql").read()
assert "$mig$" not in m
assert "      -- @@MIGRATION@@" in t
t = t.replace("      -- @@MIGRATION@@", "      execute $mig$\n" + m + "\n$mig$;")
print(t)
PY

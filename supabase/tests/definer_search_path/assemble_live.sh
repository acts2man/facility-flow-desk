#!/usr/bin/env bash
# Builds live_batch.sql = the migration embedded in a DO block that always ends in RAISE EXCEPTION (so nothing persists).
# Run it through the Supabase MCP execute_sql as ONE statement; the result is the exception text. Never run it with a tool that commits.
set -euo pipefail
H="$(cd "$(dirname "$0")" && pwd)"; R="$H/../../.."
python3 - "$H" "$R" <<'PY'
import sys
h, r = sys.argv[1], sys.argv[2]
t = open(f"{h}/live_batch.template.sql").read()
mig = open(f"{r}/supabase/migrations/20261212195200_definer_search_path_pg_temp.sql").read()
assert "$mig$" not in mig
open(f"{h}/live_batch.sql", "w").write(t.replace("@@MIG@@", mig))
print("live_batch.sql", len(open(f"{h}/live_batch.sql").read()), "bytes")
PY

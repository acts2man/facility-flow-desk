#!/usr/bin/env bash
# usage: bash assemble.sh true|false   -> prints the one SQL batch for the Supabase MCP execute_sql (always ends in RAISE EXCEPTION)
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
mig="$d/../../migrations/20261211140500_notes_delete_gate_and_close_delete_policy.sql"
python3 - "$1" "$d/01_live_dry_run.sql.in" "$mig" <<'PY'
import sys
apply_, tpl, mig = sys.argv[1], open(sys.argv[2]).read(), open(sys.argv[3]).read()
assert apply_ in ("true", "false") and "$mig$" not in mig
print(tpl.replace("__APPLY__", apply_).replace("__MIGRATION__", mig))
PY

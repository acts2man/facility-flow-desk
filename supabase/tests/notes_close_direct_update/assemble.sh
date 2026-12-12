#!/usr/bin/env bash
# usage: bash assemble.sh true|false <SECTIONS>   e.g.  bash assemble.sh true ABG
# Prints the one SQL batch for the Supabase MCP execute_sql. It always ends in RAISE EXCEPTION (nothing persists).
# SECTIONS is a string of letters: A B C D E F G H I M (see the header of 01_live_dry_run.sql.in).
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$d"/../../migrations/*_notes_close_direct_update.sql | head -1)"
python3 - "$1" "${2:-ABCDEFGHIM}" "$d/01_live_dry_run.sql.in" "$mig" <<'PY'
import sys
apply_, secs, tpl, mig = sys.argv[1], sys.argv[2], open(sys.argv[3]).read(), open(sys.argv[4]).read()
assert apply_ in ("true", "false") and "$mig$" not in mig and secs.isalpha()
print(tpl.replace("__APPLY__", apply_).replace("__SECTIONS__", secs).replace("__MIGRATION__", mig))
PY

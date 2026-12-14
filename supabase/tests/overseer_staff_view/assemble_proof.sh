#!/usr/bin/env bash
# Builds the rolled-back proof for 20261204014000_overseer_staff_directory_scope.sql with the migration text inlined.
#   assemble_proof.sh OUT.sql         -> OUT.sql (one batch; ALWAYS ends in RAISE EXCEPTION, so nothing is kept on live)
#   STRIP_COMMENTS=1 assemble_proof.sh OUT.sql  -> also drops whole-line "--" comments from the INLINED migration (smaller to paste; no statement changes)
# Run it with the Supabase MCP execute_sql (or psql) against the live project; read the answer in the PROOF_REPORT error text.
set -e
d="$(cd "$(dirname "$0")" && pwd)"
mig="$d/../../migrations/20261204014000_overseer_staff_directory_scope.sql"
if grep -q '\$mig\$' "$mig"; then echo "migration contains the \$mig\$ delimiter" >&2; exit 1; fi
python3 - "$d/01_proof.sql.in" "$mig" "${1:-/dev/stdout}" "${STRIP_COMMENTS:-0}" <<'PY'
import sys, re
tpl, mig, out, strip = sys.argv[1:5]
m = open(mig).read()
if strip == "1":
    m = "\n".join(l for l in m.split("\n") if not l.lstrip().startswith("--"))
    m = re.sub(r"\n{3,}", "\n\n", m)
open(out, "w").write(open(tpl).read().replace("@@MIGRATION@@", m))
PY

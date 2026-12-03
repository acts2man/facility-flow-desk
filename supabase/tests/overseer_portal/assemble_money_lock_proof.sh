#!/usr/bin/env bash
# Builds the rolled-back proof for 20261203172000_overseer_money_lock.sql: 11_money_lock_proof.sql.in with the migration text inlined.
# Usage: assemble_money_lock_proof.sh OUT.sql   (then run OUT.sql on live; it always ends in RAISE EXCEPTION, so nothing is kept)
set -e
d="$(cd "$(dirname "$0")" && pwd)"
mig="$d/../../migrations/20261203172000_overseer_money_lock.sql"
if grep -q '\$mig\$' "$mig"; then echo "migration contains the \$mig\$ delimiter" >&2; exit 1; fi
python3 - "$d/11_money_lock_proof.sql.in" "$mig" "${1:-/dev/stdout}" <<'PY'
import sys
tpl, mig, out = sys.argv[1:4]
body = open(mig).read()
text = open(tpl).read().replace("@@MIGRATION@@", body)
open(out, "w").write(text)
PY

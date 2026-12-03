#!/usr/bin/env bash
# Builds the rolled-back proof for 20261204020000_overseer_ride_money_guard.sql: 12_ride_money_guard_proof.sql.in with the migration inlined.
# Usage: assemble_ride_money_guard_proof.sh OUT.sql   (run OUT.sql on live; it always ends in RAISE EXCEPTION, so nothing is kept)
set -e
d="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$d"/../../migrations/*_overseer_ride_money_guard.sql)"
if grep -q '\$mig\$' "$mig"; then echo "migration contains the \$mig\$ delimiter" >&2; exit 1; fi
python3 - "$d/12_ride_money_guard_proof.sql.in" "$mig" "${1:-/dev/stdout}" <<'PY'
import sys
tpl, mig, out = sys.argv[1:4]
open(out, "w").write(open(tpl).read().replace("@@MIGRATION@@", open(mig).read()))
PY

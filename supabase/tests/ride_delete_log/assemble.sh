#!/usr/bin/env bash
# Builds the proof = the migration text placed inside the single rolled-back DO block.  Usage: bash assemble.sh > proof.sql
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$d"/../../migrations/*_resident_transportation_delete_log.sql)"
python3 -I - "$d/01_live_rolled_back_proof.sql.in" "$mig" <<'PY'
import sys
t = open(sys.argv[1]).read(); m = open(sys.argv[2]).read()
assert "$mig$" not in m, "the migration must not contain the dollar-quote tag the proof wraps it in"
sys.stdout.write(t.replace("@@MIGRATION@@", m))
PY

#!/usr/bin/env bash
# Builds proof.sql = the migration text placed inside the single rolled-back DO block. Usage: bash assemble.sh > proof.sql
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
mig="$(ls "$d"/../../migrations/*_maintenance_request_owner.sql)"
python3 - "$d/01_live_rolled_back_proof.sql.in" "$mig" <<'PY'
import sys
t=open(sys.argv[1]).read(); m=open(sys.argv[2]).read()
assert "$mig$" not in m
sys.stdout.write(t.replace("@@MIGRATION@@", m))
PY

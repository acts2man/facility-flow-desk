#!/usr/bin/env bash
# Builds the rolled-back proof for 20261204013000 + 20261204013100: 13_shared_transport_hold_proof.sql.in with both migrations inlined VERBATIM.
# Usage: assemble_shared_transport_hold_proof.sh OUT.sql   (OUT.sql always ends in RAISE EXCEPTION, so nothing is kept)
# The migration has three DROP POLICY lines; the Supabase MCP asks a person to confirm any statement containing DROP. Approve it.
set -e
d="$(cd "$(dirname "$0")" && pwd)"
python3 - "$d/13_shared_transport_hold_proof.sql.in" "$d/../../migrations/20261204013000_overseer_ride_delete_and_pcs_upload.sql" "$d/../../migrations/20261204013100_overseer_hold_payer_reads.sql" "${1:-/dev/stdout}" <<'PY'
import sys
tpl, m1, m2, out = sys.argv[1:5]
a, b = open(m1).read(), open(m2).read()
assert '$mig$' not in a + b
open(out, "w").write(open(tpl).read().replace("@@MIG1@@", a).replace("@@MIG2@@", b))
PY

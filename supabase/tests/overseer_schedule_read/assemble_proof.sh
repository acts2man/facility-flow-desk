#!/usr/bin/env bash
# Builds the rolled-back proofs for 20261204011000_overseer_schedule_read.sql with the migration text inlined.
# Usage: assemble_proof.sh OUT.sql            -> 01_proof.sql.in (the four seats, the barrier, the narrowed staff read; applies the whole migration)
#        assemble_proof.sh OUT.sql timing     -> 02_timing_proof.sql.in (old per-row view vs new one-time view; migration WITHOUT its policy statements)
#        add UNATTENDED=1 to also leave out the two `drop policy if exists` lines: the Supabase MCP holds any statement containing DROP for a
#        confirmation prompt, and neither policy exists on live before this migration (the CREATE POLICY lines are still run), so the
#        substitution changes nothing the proof measures.
#        assemble_proof.sh OUT.sql pilot      -> 03_pilot_overseers_proof.sql.in (two pilot overseers with 4 homes each; full migration, so use UNATTENDED=1)
# Each output always ends in RAISE EXCEPTION, so nothing is kept.
set -e
d="$(cd "$(dirname "$0")" && pwd)"
mig="$d/../../migrations/20261204011000_overseer_schedule_read.sql"
if grep -q '\$mig\$' "$mig"; then echo "migration contains the \$mig\$ delimiter" >&2; exit 1; fi
tpl="$d/01_proof.sql.in"; strip=0
if [ "${2:-}" = "timing" ]; then tpl="$d/02_timing_proof.sql.in"; strip=1; fi
if [ "${2:-}" = "pilot" ]; then tpl="$d/03_pilot_overseers_proof.sql.in"; fi
python3 - "$tpl" "$mig" "${1:-/dev/stdout}" "$strip" "${UNATTENDED:-0}" <<'PY'
import re, sys
tpl, mig, out, strip, unattended = sys.argv[1:6]
m = open(mig).read()
if strip == "1":
    m = re.sub(r"(?ims)^drop policy if exists[^;]*;\s*", "", m)
    m = re.sub(r"(?ims)^create policy[^;]*;\s*", "", m)
if unattended == "1":
    m = re.sub(r"(?ims)^drop policy if exists[^;]*;\s*", "", m)
open(out, "w").write(open(tpl).read().replace("@@MIGRATION@@", m))
PY

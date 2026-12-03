#!/usr/bin/env bash
# make_oneline_files.sh LOCK.sql REAL400A.sql OUTDIR  - writes the two ONE-LINE files (no line break, ASCII only) and their sha256 list. Local text only.
#   LOCK.sql     = bash supabase/tests/overseer_portal/assemble_lock_fail_closed_proof.sh LOCK.sql   (from origin/claude/overseer-portal-pr-b3 1de3967e; sha256 83bbda9d...)
#   REAL400A.sql = GUARD_BUILD=<pr-b3 guard_build.py> GUARD_FLAGS=--ascii bash build_real400.sh <ed658246 supabase dir> REAL400A.sql
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; mkdir -p "$3"
python3 "$HERE/oneline.py" "$1" "$3/oneline_lock_1de3967e.sql"
python3 "$HERE/oneline.py" "$2" "$3/oneline_real400_ed658246_ascii.sql"
( cd "$3" && sha256sum oneline_*.sql > SHA256SUMS && for f in oneline_*.sql; do printf '%s: %s chars, %s lines, %s bytes above 127\n' "$f" "$(wc -c < "$f")" "$(wc -l < "$f")" "$(LC_ALL=C tr -d '\0-\177' < "$f" | wc -c)"; done )

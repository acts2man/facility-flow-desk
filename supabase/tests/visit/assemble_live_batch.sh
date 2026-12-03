#!/usr/bin/env bash
# Assemble the ONE rolled-back live batch for the walkthrough_visit migration. It writes a file; it sends nothing anywhere.
#
#   GUARD_BUILD=/path/to/guard_build.py  supabase/tests/visit/assemble_live_batch.sh OUT.sql [EMIT_DIR]
#
# guard_build.py is the integrity-guard builder that every rolled-back live batch uses (it lives on the overseer-portal-pr-b2
# branch, supabase/tests/overseer_portal/guard_build.py); it is not copied into this branch. Segments, in order (each embedded
# verbatim with its md5 and byte length, re-checked inside the database before it runs):
#   core        Slice 1 core migration, read by `git show` from CORE_COMMIT (the head of overseer-portal-pr-b), not from the working tree
#   s1_rules    S1's rules migration, read by `git show` from S1_RULES_COMMIT
#   visit       this branch's visit migration
#   fn_check    md5 of every public function body in the three migrations vs md5(prosrc) in the database
#   fixture     04_live_fixture.sql
#   proof       02_live_rolled_back_proof.sql (ends in RAISE EXCEPTION, which rolls everything back)
set -euo pipefail
: "${GUARD_BUILD:?set GUARD_BUILD to the path of guard_build.py}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
T="$REPO/supabase/tests/visit"
CORE_COMMIT="${CORE_COMMIT:-fa7b7fcfa7855acb549ea97da034f51d9c85e9ca}"
S1_RULES_COMMIT="${S1_RULES_COMMIT:-b723fa15a366e5869e7dff1b6523dda08b84dbca}"
OUT="${1:?usage: assemble_live_batch.sh OUT.sql [EMIT_DIR]}"
EMIT=(); [ -n "${2:-}" ] && EMIT=(--emit "$2")
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
g() { git -c safe.directory="$REPO" -C "$REPO" "$@"; }
core_path="$(g ls-tree -r --name-only "$CORE_COMMIT" supabase/migrations | grep '_overseer_portal_core\.sql$' | head -1)"
s1_path="$(g ls-tree -r --name-only "$S1_RULES_COMMIT" supabase/migrations | grep '_overseer_rules\.sql$' | head -1)"
g show "$CORE_COMMIT:$core_path" > "$W/core.sql"
g show "$S1_RULES_COMMIT:$s1_path" > "$W/s1_rules.sql"
VISIT="$(ls "$REPO"/supabase/migrations/*_walkthrough_visit.sql | head -1)"
python3 "$GUARD_BUILD" "$OUT" core="$W/core.sql" s1_rules="$W/s1_rules.sql" visit="$VISIT" \
  fn_check="@functions:$W/core.sql,$W/s1_rules.sql,$VISIT" fixture="$T/04_live_fixture.sql" proof="$T/02_live_rolled_back_proof.sql" "${EMIT[@]}"

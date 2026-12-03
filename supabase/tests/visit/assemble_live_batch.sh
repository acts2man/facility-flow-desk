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
# ASCII ONLY: the batch is sent by retyping it through a connector, and a character that is not plain ASCII (the box-drawing U+2500 in
# comments, a literal U+00A0) is where a retype goes wrong. The visit migration and the two test files are ASCII in the repository. Slice 1
# core and S1 come from other commits and still carry U+2500 in their comments, so each is run through ascii_fold.py, which replaces only
# U+2500 with '-' and REFUSES (exit 1, nothing built) unless the file with its SQL comments stripped is byte-identical before and after.
# The finished batch is then scanned: any non-ASCII byte anywhere stops the build.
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
g show "$CORE_COMMIT:$core_path" > "$W/core_raw.sql"
g show "$S1_RULES_COMMIT:$s1_path" > "$W/s1_rules_raw.sql"
echo "core raw  sha256 $(sha256sum "$W/core_raw.sql" | cut -d' ' -f1)  (git show $CORE_COMMIT)"
echo "s1 raw    sha256 $(sha256sum "$W/s1_rules_raw.sql" | cut -d' ' -f1)  (git show $S1_RULES_COMMIT)"
python3 "$T/ascii_fold.py" fold "$W/core_raw.sql" "$W/core.sql"
python3 "$T/ascii_fold.py" fold "$W/s1_rules_raw.sql" "$W/s1_rules.sql"
VISIT="$(ls "$REPO"/supabase/migrations/*_walkthrough_visit.sql | head -1)"
python3 "$GUARD_BUILD" "$OUT" core="$W/core.sql" s1_rules="$W/s1_rules.sql" visit="$VISIT" \
  fn_check="@functions:$W/core.sql,$W/s1_rules.sql,$VISIT" fixture="$T/04_live_fixture.sql" proof="$T/02_live_rolled_back_proof.sql" "${EMIT[@]}"
if LC_ALL=C grep -q -P '[^\x00-\x7F]' "$OUT"; then
  echo "assemble_live_batch: the batch still holds a non-ASCII byte, so it is not a usable batch:" >&2
  LC_ALL=C grep -n -o -P '.{0,30}[^\x00-\x7F].{0,10}' "$OUT" | head -5 >&2
  rm -f "$OUT"; exit 1
fi
# A backslash followed by u and four hex digits is decoded to one real character by the connector that carries the batch (the live run of
# 2026-12-03 came up 12 bytes short for that reason), so no segment may spell one. \x5c is the backslash, kept out of this line on purpose.
if LC_ALL=C grep -q -P '\x5cu[0-9a-fA-F]{4}' "$OUT"; then
  echo "assemble_live_batch: the batch spells a backslash-u escape, which the connector would decode and so change its length:" >&2
  LC_ALL=C grep -n -o -P '.{0,30}\x5cu[0-9a-fA-F]{4}.{0,10}' "$OUT" | head -5 >&2
  rm -f "$OUT"; exit 1
fi
echo "backslash-u escapes in the batch: 0"
echo "non-ASCII bytes in the batch: 0 ($(LC_ALL=C tr -d '\000-\177' < "$OUT" | wc -c) counted)"

#!/usr/bin/env bash
# Builds the ONE-QUERY live dry-run batch for the medication RBAC migration. It does NOT run anything and touches no database.
#   bash supabase/tests/medication_rbac/live/build_live_batch.sh [OUT_DIR]        (default OUT_DIR: supabase/tests/medication_rbac/live/out)
# Writes OUT_DIR/medication_rbac_live_batch.sql, OUT_DIR/fragments/*.sql and OUT_DIR/constants.txt, and prints the constants.
# The five overseer fragments are cut by MARKER from the overseer migrations in this working tree (found by name, not by stamp),
# so if those files change, the hashes change: rebuild and compare again.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../../.." && pwd)"
L="${LIVE_SRC:-$REPO/supabase/tests/medication_rbac/live}"; M="$REPO/supabase/migrations"
OUT="${1:-$L/out}"; F="$OUT/fragments"; mkdir -p "$F"; rm -f "$F"/*.sql
one() { local m; m=$(ls "$M"/*_"$1".sql 2>/dev/null); [ -n "$m" ] && [ "$(printf '%s\n' "$m" | wc -l)" = 1 ] || { echo "FAIL: expected exactly one migration named *_$1.sql" >&2; exit 1; }; printf '%s' "$m"; }
CORE="$(one overseer_portal_core)"; M2="$(one overseer_portal_resident_access)"; M3="$(one overseer_portal_database_locks)"
MINE="$M/20261204000000_medication_rbac_policies.sql"; [ -f "$MINE" ] || { echo "FAIL: $MINE not found" >&2; exit 1; }

# ---- the six texts, in the order they run ---------------------------------------------------------------------------------
# 1. the four helper functions from overseer migration 1, cut by name, plus ONE added line (revoke from public, as migration 1's grant loop does)
awk '/^create or replace function public\.(overseer__role|overseer__is_overseer|overseer__my_homes|overseer__home_ok)\(/{p=1} p{print} p&&/^\$\$;/{p=0}' "$CORE" > "$F/1_ovr_core_helpers.sql"
echo 'revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid) from public;' >> "$F/1_ovr_core_helpers.sql"
# 2. overseer migration 2, section 1 (overseer_can_access_resident and its grants), verbatim
awk '/^-- ── 1\./{p=1} /^-- ── 2\./{p=0} p' "$M2" > "$F/2_ovr_m2_access_fn.sql"
# 3. overseer migration 2, section 3 (the MAR audit: tables, functions, triggers), verbatim up to the final notify
awk '/^-- ── 3\./{p=1} /^notify pgrst/{p=0} p' "$M2" > "$F/3_ovr_m2_audit.sql"
# 4. overseer migration 3, the lock wrappers and their grants, verbatim
awk '/^-- Granted wrappers/{p=1} /^-- Tables keyed by resident_id/{p=0} p' "$M3" > "$F/4_ovr_m3_wrappers.sql"
# 5. overseer migration 3, the restrictive-policy loop, with its table list narrowed to the two medication tables (the ONLY edit to a cut text)
awk '/^-- Tables keyed by resident_id/{p=1} p{print} p&&/^end \$lock\$;/{p=0}' "$M3" \
  | perl -0pe "s/array\['resident_note',.*?'insurance_policy'\]/array['medication', 'medication_log']/s" > "$F/5_ovr_m3_lock_medication_only.sql"
awk '/^-- Tables keyed by resident_id/{p=1} p{print} p&&/^end \$lock\$;/{p=0}' "$M3" > "$F/5_ovr_m3_lock_ORIGINAL_for_comparison.txt"
# 6. my migration, byte for byte
cp "$MINE" "$F/6_mine.sql"

# ---- sanity: each cut found what it should --------------------------------------------------------------------------------
chk() { grep -q -- "$2" "$F/$1" || { echo "FAIL: $1 does not contain: $2" >&2; exit 1; }; }
[ "$(grep -c '^create or replace function' "$F/1_ovr_core_helpers.sql")" = 4 ] || { echo "FAIL: expected 4 helper functions" >&2; exit 1; }
chk 2_ovr_m2_access_fn.sql 'overseer_can_access_resident'; chk 3_ovr_m2_audit.sql 'trg_medication_audit_write'; chk 3_ovr_m2_audit.sql 'trg_medication_audit_append_only'
chk 4_ovr_m3_wrappers.sql 'overseer_lock_applies'; chk 5_ovr_m3_lock_medication_only.sql "array\['medication', 'medication_log'\] loop"; chk 6_mine.sql 'medication_access_level'
! grep -q "resident_note" "$F/5_ovr_m3_lock_medication_only.sql" || { echo "FAIL: the lock block still names other tables" >&2; exit 1; }
for h in 10_preflight 20_scaffold 30_run 05_bootstrap 00_guard; do [ -s "$L/$h.sql" ] || { echo "FAIL: missing $L/$h.sql" >&2; exit 1; }; ! grep -q '\$rbac_t\$' "$L/$h.sql" || { echo "FAIL: dollar tag appears inside $h.sql" >&2; exit 1; }; done
for f in "$F"/[1-6]_*.sql; do [ -s "$f" ] || { echo "FAIL: empty fragment $f" >&2; exit 1; }; ! grep -q '\$rbac_t\$' "$f" || { echo "FAIL: dollar tag appears inside $f" >&2; exit 1; }; done

# ---- the batch ------------------------------------------------------------------------------------------------------------
# Order: part 0 (commit guard, caps) | the embedded texts | part 1.5 (bootstrap: checks part 0 took effect, verifies EVERY text, runs the harness from them).
# The harness files 10, 20 and 30 are NOT pasted into the batch as code: they are embedded as hash-checked TEXT and executed by the bootstrap.
B="$OUT/medication_rbac_live_batch.sql"; TMP="$OUT/.batch.tmp"
{
  cat "$L/00_guard.sql"
  echo "create temp table rbac_texts (k text primary key, ord int not null, kind text not null, body text not null, want_md5 text not null, want_sha256 text not null);"
  i=0
  for f in "$F"/[1-6]_*.sql; do
    i=$((i+1)); k="$(basename "$f" .sql)"; md=$(md5sum "$f" | cut -d' ' -f1); sh=$(sha256sum "$f" | cut -d' ' -f1)
    printf "insert into rbac_texts values ('%s', %s, 'ddl', \$rbac_t\$" "${k#?_}" "$i"; cat "$f"; printf "\$rbac_t\$, '%s', '%s');\n" "$md" "$sh"
  done
  for pair in "preflight:10_preflight" "scaffold:20_scaffold" "run:30_run"; do
    i=$((i+1)); k="${pair%%:*}"; f="$L/${pair##*:}.sql"; md=$(md5sum "$f" | cut -d' ' -f1); sh=$(sha256sum "$f" | cut -d' ' -f1)
    printf "insert into rbac_texts values ('%s', %s, 'harness', \$rbac_t\$" "$k" "$i"; cat "$f"; printf "\$rbac_t\$, '%s', '%s');\n" "$md" "$sh"
  done
  cat "$L/05_bootstrap.sql"
} > "$TMP"
perl -0pe 's/\n+\z//' "$TMP" > "$B"; rm -f "$TMP"      # no trailing newline: the file hash is then exactly what the tool sends, whatever it does with a final newline

# ---- constants ------------------------------------------------------------------------------------------------------------
C="$OUT/constants.txt"
{
  echo "# constants for the live dry-run batch (built $(date -u +%Y-%m-%dT%H:%M:%SZ), repo commit $(git -C "$REPO" rev-parse --short HEAD))"
  echo "# key | bytes | md5 | sha256"
  for f in "$F"/[1-6]_*.sql; do printf '%s | %s | %s | %s\n' "$(basename "$f")" "$(wc -c < "$f")" "$(md5sum "$f" | cut -d' ' -f1)" "$(sha256sum "$f" | cut -d' ' -f1)"; done
  for h in 10_preflight 20_scaffold 30_run; do printf 'HARNESS %s.sql (hash-checked inside the batch) | %s | %s | %s\n' "$h" "$(wc -c < "$L/$h.sql")" "$(md5sum "$L/$h.sql" | cut -d' ' -f1)" "$(sha256sum "$L/$h.sql" | cut -d' ' -f1)"; done
  for h in 00_guard 05_bootstrap; do printf 'NOT HASH-CHECKED INSIDE (self-checked, see README) %s.sql | %s | %s | %s\n' "$h" "$(wc -c < "$L/$h.sql")" "$(md5sum "$L/$h.sql" | cut -d' ' -f1)" "$(sha256sum "$L/$h.sql" | cut -d' ' -f1)"; done
  printf 'BOOTSTRAP AS IT APPEARS IN THE BATCH (05_bootstrap.sql minus its last newline) | %s | %s | %s\n' "$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | wc -c)" "$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | md5sum | cut -d' ' -f1)" "$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | sha256sum | cut -d' ' -f1)"
  printf 'WHOLE BATCH FILE %s | %s | %s | %s\n' "$(basename "$B")" "$(wc -c < "$B")" "$(md5sum "$B" | cut -d' ' -f1)" "$(sha256sum "$B" | cut -d' ' -f1)"
  echo
  echo "# Recompute them YOURSELF (no script of mine involved). Run from the repository root:"
  echo "md5sum    supabase/migrations/20261204000000_medication_rbac_policies.sql ; sha256sum supabase/migrations/20261204000000_medication_rbac_policies.sql     # must equal 6_mine.sql"
  echo "awk '/^create or replace function public\\.(overseer__role|overseer__is_overseer|overseer__my_homes|overseer__home_ok)\\(/{p=1} p{print} p&&/^\\\$\\\$;/{p=0}' supabase/migrations/*_overseer_portal_core.sql > /tmp/f1.sql; echo 'revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid) from public;' >> /tmp/f1.sql; md5sum /tmp/f1.sql; sha256sum /tmp/f1.sql     # 1_ovr_core_helpers"
  echo "awk '/^-- ── 1\\./{p=1} /^-- ── 2\\./{p=0} p' supabase/migrations/*_overseer_portal_resident_access.sql | tee /tmp/f2.sql | md5sum; sha256sum /tmp/f2.sql     # 2_ovr_m2_access_fn"
  echo "awk '/^-- ── 3\\./{p=1} /^notify pgrst/{p=0} p' supabase/migrations/*_overseer_portal_resident_access.sql | tee /tmp/f3.sql | md5sum; sha256sum /tmp/f3.sql     # 3_ovr_m2_audit"
  echo "awk '/^-- Granted wrappers/{p=1} /^-- Tables keyed by resident_id/{p=0} p' supabase/migrations/*_overseer_portal_database_locks.sql | tee /tmp/f4.sql | md5sum; sha256sum /tmp/f4.sql     # 4_ovr_m3_wrappers"
  echo "awk '/^-- Tables keyed by resident_id/{p=1} p{print} p&&/^end \\\$lock\\\$;/{p=0}' supabase/migrations/*_overseer_portal_database_locks.sql | perl -0pe \"s/array\\['resident_note',.*?'insurance_policy'\\]/array['medication', 'medication_log']/s\" | tee /tmp/f5.sql | md5sum; sha256sum /tmp/f5.sql     # 5_ovr_m3_lock_medication_only"
  echo "for f in 10_preflight 20_scaffold 30_run 00_guard 05_bootstrap; do md5sum supabase/tests/medication_rbac/live/\$f.sql; sha256sum supabase/tests/medication_rbac/live/\$f.sql; done     # the three HARNESS texts, and the two unhashed parts"
  echo "perl -0pe 's/\\n+\\z//' supabase/tests/medication_rbac/live/05_bootstrap.sql | tee /tmp/f6.sql | md5sum; sha256sum /tmp/f6.sql     # the bootstrap as it appears in the batch (minus its last newline)"
  echo "md5sum $(realpath --relative-to="$REPO" "$B") ; sha256sum $(realpath --relative-to="$REPO" "$B")     # the whole batch file"
} > "$C"
cat "$C"
echo; echo "batch: $B ($(wc -c < "$B") bytes)"

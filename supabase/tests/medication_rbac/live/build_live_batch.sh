#!/usr/bin/env bash
# Builds the ONE-QUERY live dry-run batch for the medication RBAC migration. It does NOT run anything and touches no database.
#   bash supabase/tests/medication_rbac/live/build_live_batch.sh [OUT_DIR]        (default OUT_DIR: supabase/tests/medication_rbac/live/out)
# Writes OUT_DIR/medication_rbac_live_batch.sql, OUT_DIR/fragments/1_mine.sql and OUT_DIR/constants.txt, and prints the constants.
# The batch is for the state AFTER the overseer portal (PR A, PR B, B2) is applied: it embeds ONLY the medication RBAC migration (no overseer text), and
# its pre-flight refuses to run unless the overseer portal is applied. If the migration or a harness file changes, the hashes change: rebuild and compare again.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../../.." && pwd)"
L="${LIVE_SRC:-$REPO/supabase/tests/medication_rbac/live}"; M="$REPO/supabase/migrations"
OUT="${1:-$L/out}"; F="$OUT/fragments"; mkdir -p "$F"; rm -f "$F"/*.sql
MINE="$M/20261209160059_medication_rbac_policies.sql"; [ -f "$MINE" ] || { echo "FAIL: $MINE not found" >&2; exit 1; }

# ---- the one migration text, byte for byte ----------------------------------------------------------------------------------
cp "$MINE" "$F/1_mine.sql"
chk() { grep -q -- "$2" "$F/$1" || { echo "FAIL: $1 does not contain: $2" >&2; exit 1; }; }
chk 1_mine.sql 'medication_access_level'; chk 1_mine.sql 'medication_delete_gate'; chk 1_mine.sql 'medication_can_manage'
for h in 10_preflight 20_scaffold 30_run 05_bootstrap 00_guard; do [ -s "$L/$h.sql" ] || { echo "FAIL: missing $L/$h.sql" >&2; exit 1; }; ! grep -q '\$rbac_t\$' "$L/$h.sql" || { echo "FAIL: dollar tag appears inside $h.sql" >&2; exit 1; }; done
for f in "$F"/[1-9]_*.sql; do [ -s "$f" ] || { echo "FAIL: empty fragment $f" >&2; exit 1; }; ! grep -q '\$rbac_t\$' "$f" || { echo "FAIL: dollar tag appears inside $f" >&2; exit 1; }; done

# ---- the batch ------------------------------------------------------------------------------------------------------------
# Order: part 0 (commit guard, caps) | the embedded texts | part 1.5 (bootstrap: checks part 0 took effect, verifies EVERY text, runs the harness from them).
# The harness files 10, 20 and 30 are NOT pasted into the batch as code: they are embedded as hash-checked TEXT and executed by the bootstrap.
B="$OUT/medication_rbac_live_batch.sql"; TMP="$OUT/.batch.tmp"
{
  cat "$L/00_guard.sql"
  echo "create temp table rbac_texts (k text primary key, ord int not null, kind text not null, body text not null, want_md5 text not null, want_sha256 text not null);"
  i=0
  for f in "$F"/[1-9]_*.sql; do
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
  for f in "$F"/[1-9]_*.sql; do printf '%s | %s | %s | %s\n' "$(basename "$f")" "$(wc -c < "$f")" "$(md5sum "$f" | cut -d' ' -f1)" "$(sha256sum "$f" | cut -d' ' -f1)"; done
  for h in 10_preflight 20_scaffold 30_run; do printf 'HARNESS %s.sql (hash-checked inside the batch) | %s | %s | %s\n' "$h" "$(wc -c < "$L/$h.sql")" "$(md5sum "$L/$h.sql" | cut -d' ' -f1)" "$(sha256sum "$L/$h.sql" | cut -d' ' -f1)"; done
  for h in 00_guard 05_bootstrap; do printf 'NOT HASH-CHECKED INSIDE (self-checked, see README) %s.sql | %s | %s | %s\n' "$h" "$(wc -c < "$L/$h.sql")" "$(md5sum "$L/$h.sql" | cut -d' ' -f1)" "$(sha256sum "$L/$h.sql" | cut -d' ' -f1)"; done
  printf 'BOOTSTRAP AS IT APPEARS IN THE BATCH (05_bootstrap.sql minus its last newline) | %s | %s | %s\n' "$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | wc -c)" "$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | md5sum | cut -d' ' -f1)" "$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | sha256sum | cut -d' ' -f1)"
  printf 'WHOLE BATCH FILE %s | %s | %s | %s\n' "$(basename "$B")" "$(wc -c < "$B")" "$(md5sum "$B" | cut -d' ' -f1)" "$(sha256sum "$B" | cut -d' ' -f1)"
  echo
  echo "# Recompute them YOURSELF (no script of mine involved). Run from the repository root:"
  echo "md5sum    supabase/migrations/20261209160059_medication_rbac_policies.sql ; sha256sum supabase/migrations/20261209160059_medication_rbac_policies.sql     # must equal 1_mine.sql"
  echo "for f in 10_preflight 20_scaffold 30_run 00_guard 05_bootstrap; do md5sum supabase/tests/medication_rbac/live/\$f.sql; sha256sum supabase/tests/medication_rbac/live/\$f.sql; done     # the three HARNESS texts, and the two unhashed parts"
  echo "perl -0pe 's/\\n+\\z//' supabase/tests/medication_rbac/live/05_bootstrap.sql | tee /tmp/f6.sql | md5sum; sha256sum /tmp/f6.sql     # the bootstrap as it appears in the batch (minus its last newline)"
  echo "md5sum $(realpath --relative-to="$REPO" "$B") ; sha256sum $(realpath --relative-to="$REPO" "$B")     # the whole batch file"
} > "$C"
cat "$C"
echo; echo "batch: $B ($(wc -c < "$B") bytes)"

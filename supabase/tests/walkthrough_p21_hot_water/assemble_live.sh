#!/usr/bin/env bash
# Assembles the rolled-back live batch for the P21 hot water proof. Sends nothing.
# Usage: assemble_live.sh OUT_FILE
# The migration and the rollback file are pasted in byte for byte (inside $mig$ / $rb$ quotes); the output is ONE DO statement,
# so it is atomic by itself and always ends in RAISE EXCEPTION. Prints the md5 of each pasted file and the sha256 of the batch.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"; root="$d/../../.."
out="${1:?usage: assemble_live.sh OUT_FILE}"
set -- "$root"/supabase/migrations/*_walkthrough_p21_hot_water_urgent.sql
[ -f "$1" ] && [ -z "${2:-}" ] || { echo "need exactly one migration *_walkthrough_p21_hot_water_urgent.sql"; exit 1; }
mig="$1"
set -- "$root"/supabase/rollbacks/*_rollback_walkthrough_p21_hot_water_urgent.sql
[ -f "$1" ] && [ -z "${2:-}" ] || { echo "need exactly one rollback file"; exit 1; }
rb="$1"
grep -q '\$mig\$\|\$rb\$' "$mig" "$rb" && { echo "a pasted file contains a reserved quote tag"; exit 1; }
awk -v mig="$mig" -v rb="$rb" '
  function paste(tag, file,   l) { print "  execute $" tag "$"; while ((getline l < file) > 0) print l; close(file); print "$" tag "$;" }
  /^-- @@MIGRATION@@/       { paste("mig", mig); next }
  /^-- @@MIGRATION_AGAIN@@/ { paste("mig", mig); next }
  /^-- @@ROLLBACK@@/        { paste("rb", rb); next }
  { print }
' "$d/01_proof_template.sql" > "$out"
echo "migration  $(basename "$mig")  md5 $(md5sum < "$mig" | cut -d' ' -f1)"
echo "rollback   $(basename "$rb")  md5 $(md5sum < "$rb" | cut -d' ' -f1)"
echo "batch      $out  $(wc -c < "$out") bytes  sha256 $(sha256sum < "$out" | cut -d' ' -f1)"

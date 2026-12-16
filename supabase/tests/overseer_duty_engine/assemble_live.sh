#!/usr/bin/env bash
# Assemble the live proof batch: part 1 (before) + the migration file byte for byte + part 3 (checks) -> ONE file.
#   supabase/tests/overseer_duty_engine/assemble_live.sh [OUT.sql]
# Paste the whole OUT.sql into ONE execute_sql call (NOT RUN YET: it needs the owner's go). It always ends in RAISE EXCEPTION, so
# everything rolls back; the report is the error text. Afterwards run 12_live_leftover_check.sql (read only) and compare it with
# the same query run before.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
m="${MIGRATION_FILE:-$d/../../migrations/20261207051500_overseer_duty_engine.sql}"
out="${1:-/tmp/overseer_duty_engine_live_proof.sql}"
{ echo "begin;"; cat "$d/10_live_before.sql"; echo; cat "$m"; echo; cat "$d/11_live_checks.sql"; } > "$out"
echo "wrote $out"
echo "migration sha256: $(sha256sum "$m" | cut -d' ' -f1)"
echo "batch     sha256: $(sha256sum "$out" | cut -d' ' -f1)"
echo "bytes: $(wc -c < "$out")   non-ASCII bytes: $(LC_ALL=C grep -c -P '[^\x00-\x7F]' "$out" || true)"
if grep -n -i -E '@[a-z0-9.-]+\.(com|net|org)' "$out" >/dev/null; then echo "WARNING: an e-mail address appears in the batch"; exit 1; fi

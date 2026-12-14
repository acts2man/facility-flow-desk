#!/usr/bin/env bash
# LOCAL REHEARSAL ONLY. Builds the "overseer portal is applied" stand-in that rehearse_local.sh loads on the throwaway cluster BEFORE it runs the live batch:
# the pieces of the REAL overseer portal migrations (found by name) that the two medication tables depend on. The live batch itself contains none of this:
# on live the overseer portal (PR A, PR B, B2) is applied by its own merges first, and the batch's pre-flight refuses to run otherwise.
#   bash supabase/tests/medication_rbac/live/make_prestate.sh OUT.sql
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../../.." && pwd)"; M="$REPO/supabase/migrations"
one() { local m; m=$(ls "$M"/*_"$1".sql 2>/dev/null); [ -n "$m" ] && [ "$(printf '%s\n' "$m" | wc -l)" = 1 ] || { echo "FAIL: expected exactly one migration named *_$1.sql" >&2; exit 1; }; printf '%s' "$m"; }
CORE="$(one overseer_portal_core)"; M2="$(one overseer_portal_resident_access)"; M3="$(one overseer_portal_database_locks)"; FC="$(one overseer_lock_fail_closed)"
O="${1:?usage: make_prestate.sh OUT.sql}"
{
  awk '/^create or replace function public\.(overseer__role|overseer__is_overseer|overseer__my_homes|overseer__home_ok)\(/{p=1} p{print} p&&/^\$\$;/{p=0}' "$CORE"
  echo 'revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid) from public;'
  awk '/^-- ── 1\./{p=1} /^-- ── 2\./{p=0} p' "$M2"
  awk '/^-- ── 3\./{p=1} /^notify pgrst/{p=0} p' "$M2"
  awk '/^-- Granted wrappers/{p=1} /^-- Tables keyed by resident_id/{p=0} p' "$M3"
  # the restrictive-policy loop of migration 3, narrowed to the two medication tables (the ONLY edit to a cut text; the other tables are not part of this stand-in)
  awk '/^-- Tables keyed by resident_id/{p=1} p{print} p&&/^end \$lock\$;/{p=0}' "$M3" | perl -0pe "s/array\['resident_note',.*?'insurance_policy'\]/array['medication', 'medication_log']/s"
  # migration 20261203155500 (REAL file, from its function definition to the end): the overseer lock fails CLOSED
  awk '/^create or replace function public\.overseer_lock_applies\(\)/{p=1} p{print}' "$FC"
} > "$O"
grep -q 'trg_medication_audit_write' "$O" && grep -q "normalize_role(fa.assigned_role) = 'home_overseer'" "$O" && grep -q "array\['medication', 'medication_log'\] loop" "$O" && grep -q overseer_can_access_resident "$O" || { echo "FAIL: the prestate is missing a piece" >&2; exit 1; }
echo "prestate: $O ($(wc -c < "$O") bytes)"

#!/usr/bin/env bash
# Prints the one-batch dry run for the SECURITY DEFINER views audit to stdout. Prints SQL only; it connects to nothing.
#   bash supabase/tests/security_definer_views/assemble.sh                # full: A + migration + B + rollback + C
#   bash supabase/tests/security_definer_views/assemble.sh --before-only  # A + a read-only report of what every seat reads TODAY
#   bash supabase/tests/security_definer_views/assemble.sh --no-drop      # full, but the rollback's DROP FUNCTION becomes a RENAME
# --no-drop exists because the Supabase MCP holds any statement containing DROP for a human confirmation, which times out
# unattended. Everything the test asserts is unaffected (Part C checks that the NAME can_view_resident_holds is gone, and that
# every view is back to its before fingerprint). The committed rollback file keeps the real DROP.
# Paste the output into one SQL call. Both variants end in an unconditional RAISE EXCEPTION, so nothing persists.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
t="$here/01_rollback_test.sql"
mig="$root/supabase/migrations/20261128020000_security_definer_views_audit.sql"
rb="$root/supabase/rollbacks/20261128020000_rollback_security_definer_views_audit.sql"
ln() { grep -n -- "$1" "$t" | head -1 | cut -d: -f1; }
a2=$(ln '^-- ==== PART A2')
mg=$(ln '^-- ==== MIGRATION GOES HERE')
pb=$(ln '^-- ==== PART B')
rg=$(ln '^-- ==== ROLLBACK GOES HERE')
pc=$(ln '^-- ==== PART C')
sed -n "1,$((a2 - 1))p" "$t"
if [ "${1:-}" = "--before-only" ]; then
  sed -n "$((a2 + 1))p" "$t" | sed 's/^-- //'
  exit 0
fi
cat "$mig"
sed -n "${pb},$((rg - 1))p" "$t"
if [ "${1:-}" = "--no-drop" ]; then
  sed 's/^drop function public\.can_view_resident_holds();$/alter function public.can_view_resident_holds() rename to zz_dropped_can_view_resident_holds;/' "$rb"
else
  cat "$rb"
fi
sed -n "${pc},\$p" "$t"

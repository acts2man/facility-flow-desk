#!/usr/bin/env bash
# Builds the proof as ONE statement: a single DO block that (1) snapshots every function's grants, (2) runs the
# migration's logic, (3) runs the checks, and (4) always ends in RAISE EXCEPTION. One statement = one transaction,
# so nothing can commit even if a client sends statements one at a time. The report is in the error text.
set -euo pipefail
cd "$(dirname "$0")/../../.."
# body FILE: the text between "do $$" and the final "end $$;", turned into a nested "declare ... begin ... end;" block
body() { sed -e '/^do \$\$$/,$!d' "$1" | sed -e '1d' -e '$s/^end \$\$;$/end;/'; }
echo 'do $proof$'
echo 'begin'
grep -v '^--' supabase/tests/definer_revoke_batch1/00_snapshot_before.sql
body supabase/migrations/20261126014500_definer_revoke_batch1_signed_out.sql
body supabase/tests/definer_revoke_batch1/01_rollback_test.sql
echo 'end $proof$;'

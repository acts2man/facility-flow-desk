#!/usr/bin/env bash
# Mutation check for 20261212194720_definer_search_path_pg_temp: each deliberately broken copy of the migration (or rollback) must make
# scripts/verify-definer-search-path-sql.sh FAIL. If a mutant passes, the proof is too weak. Nothing touches live.
set -uo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
MIG0="$REPO/supabase/migrations/20261212194720_definer_search_path_pg_temp.sql"
RB0="$REPO/supabase/rollbacks/20261212194720_rollback_definer_search_path_pg_temp.sql"
D="$(mktemp -d)"; chmod a+rx "$D"; trap 'rm -rf "$D"' EXIT
mut() {  # name target(mig|rb) python-replace-old python-replace-new
  local name="$1" tgt="$2" old="$3" new="$4" src out
  if [ "$tgt" = mig ]; then src="$MIG0"; else src="$RB0"; fi
  out="$D/$name.sql"
  python3 - "$src" "$out" "$old" "$new" <<'PY'
import sys
s=open(sys.argv[1]).read(); old,new=sys.argv[3],sys.argv[4]
assert s.count(old)==1, f"mutation anchor not found exactly once: {old!r} ({s.count(old)})"
open(sys.argv[2],'w').write(s.replace(old,new))
PY
  [ $? = 0 ] || { echo "MUTANT SETUP ERROR: $name"; FAILS=$((FAILS+1)); return; }
  chmod a+r "$out"
  if [ "$tgt" = mig ]; then MIG="$out" bash "$REPO/scripts/verify-definer-search-path-sql.sh" >/dev/null 2>&1; else RB="$out" bash "$REPO/scripts/verify-definer-search-path-sql.sh" >/dev/null 2>&1; fi
  if [ $? -eq 0 ]; then echo "SURVIVED (BAD): $name"; FAILS=$((FAILS+1)); else echo "killed: $name"; fi
}
FAILS=0
mut no_pg_temp         mig "v_new := array_to_string(v_tokens, ', ') || ', pg_temp';" "v_new := array_to_string(v_tokens, ', ');"
mut pg_temp_first      mig "v_new := array_to_string(v_tokens, ', ') || ', pg_temp';" "v_new := 'pg_temp, ' || array_to_string(v_tokens, ', ');"
mut none_gets_catalog  mig "v_tokens := array['public'];" "v_tokens := array['pg_catalog'];"
mut no_extensions_rule mig "v_tokens := array['public', 'extensions'];" "v_tokens := array['public'];"
mut empty_to_public    mig "v_tokens := array['pg_catalog'];                       -- was the empty string" "v_tokens := array['public'];"
mut drop_one_invoker   mig "'_can_access_ssn()', '_can_impersonate()'," "'_can_impersonate()',"
mut skip_invoker_all   mig "or p.oid = any (array(select to_regprocedure('public.' || s)::oid from unnest(v_invoker) s
                                   where to_regprocedure('public.' || s) is not null)))
     order by" "or false)
     order by"
mut only_none          mig "if r.cur is not null and r.cur ~ 'pg_temp\"?\\s*\$' then" "if r.cur is not null then"
mut rollback_no_reset  rb  "execute format('alter function %s reset search_path', v);" "execute format('alter function %s set search_path = public', v);"
mut rollback_empty_bad rb  "execute format('alter function %s set search_path = %L', v, '');" "execute format('alter function %s reset search_path', v);"
echo "mutants that survived: $FAILS"
[ "$FAILS" = 0 ]

#!/usr/bin/env bash
# Prove the task-attachments bucket migration (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   bash supabase/tests/task_attachments_bucket/run_proof.sh   (PostgreSQL refuses to run as root; as root this script re-runs itself as a normal user)
# Loads the REAL can_see_task migration, the REAL overseer_lock_applies and the REAL overseer storage-lock migration; only the surrounding
# tables / the storage schema are modelled (supabase/tests/task_attachments_bucket/00_fixture.sql).
# Part 1: the real migration: 4 overseer / non-overseer groups of checks, the unchanged-old-buckets comparison, the rollback.
# Part 2: NEGATIVE CONTROLS: four deliberately wrong migrations; the same proof must report at least one FAIL for each.
set -euo pipefail
if [ -z "${T:-}" ]; then
  REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)}"
  if [ "$(id -u)" = "0" ]; then
    id pgtest >/dev/null 2>&1 || useradd -m pgtest
    COPY="$(mktemp -d)"; mkdir -p "$COPY/t"
    cp "$REPO"/supabase/tests/task_attachments_bucket/*.sql "$COPY/t/"
    cp "$REPO"/supabase/migrations/20261211134800_task_attachments_bucket.sql "$COPY/mig.sql"
    cp "$REPO"/supabase/rollbacks/20261211134800_rollback_task_attachments_bucket.sql "$COPY/rb.sql"
    cp "$REPO"/supabase/migrations/20260910103507_task_visibility_rls.sql "$COPY/task.sql"
    cp "$REPO"/supabase/migrations/20261203155500_overseer_lock_fail_closed.sql "$COPY/lock.sql"
    cp "$REPO"/supabase/migrations/20261203120100_overseer_portal_storage_locks.sql "$COPY/storage.sql"
    cp "${BASH_SOURCE[0]:-$0}" "$COPY/run.sh"; chmod -R a+rX "$COPY"
    rc=0; su pgtest -s /bin/bash -c "T='$COPY/t' MIG='$COPY/mig.sql' RB='$COPY/rb.sql' TASKMIG='$COPY/task.sql' LOCKMIG='$COPY/lock.sql' STORAGEMIG='$COPY/storage.sql' W='$COPY' bash '$COPY/run.sh'" || rc=$?
    rm -rf "$COPY"; exit $rc
  fi
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
WORK="$(mktemp -d)"; PORT="${PGPORT:-55583}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
DBN=0
# run_proof <migration file> <label> ; prints the summary and sets PASS / FAIL
run_proof() {
  local mig="$1" label="$2"; DBN=$((DBN+1)); local db="p$DBN"
  createdb -h "$WORK/run" -p "$PORT" -U postgres "$db"
  local P=(psql -h "$WORK/run" -p "$PORT" -U postgres -d "$db" -q -v ON_ERROR_STOP=1)
  "${P[@]}" -v taskmig="$TASKMIG" -v lockmig="$LOCKMIG" -v storagemig="$STORAGEMIG" -f "$T/00_fixture.sql" >/dev/null
  "${P[@]}" -v phase=before -f "$T/10_measure.sql"
  "${P[@]}" -f "$mig" >/dev/null
  "${P[@]}" -f "$T/20_seed_after.sql"
  "${P[@]}" -v phase=after -f "$T/10_measure.sql"
  "${P[@]}" -f "$T/30_assert_after.sql"
  "${P[@]}" -f "$RB" >/dev/null
  "${P[@]}" -v phase=rolled_back -f "$T/10_measure.sql"
  "${P[@]}" -f "$T/40_assert_rolled_back.sql"
  "${P[@]}" -f "$T/50_compare.sql" >/dev/null
  PASS=$("${P[@]}" -At -c "select count(*) from public.proof where ok")
  FAIL=$("${P[@]}" -At -c "select count(*) from public.proof where not ok")
  if [ "${SHOW:-1}" = "1" ] || [ "$FAIL" != "0" ]; then
    "${P[@]}" -At -F ' | ' -c "select case when ok then 'PASS' else 'FAIL' end, phase, name, detail from public.proof order by seq" | { if [ "$label" = "real migration" ]; then cat; else grep '^FAIL' || true; fi; }
  fi
  echo "[$label] PASS=$PASS FAIL=$FAIL"
}
echo "=== Part 1: the real migration ==="
run_proof "$MIG" "real migration"
REAL_PASS=$PASS; REAL_FAIL=$FAIL
echo "=== Part 2: negative controls (each must report at least one FAIL) ==="
NEG="$WORK/neg"; mkdir -p "$NEG"
python3 - "$MIG" "$NEG" <<'PY'
import sys, re
src = open(sys.argv[1]).read(); out = sys.argv[2]
def fn(name):  # the text of one 'create or replace function public.<name>' ... up to its closing $$
    m = re.search(r'create or replace function public\.%s\(.*?\n\$\$;?' % name, src, re.S); return m.group(0)
muts = {}
# 1. can_add says yes to everyone
f = fn('task_attachment_can_add'); muts['can_add_always_true'] = src.replace(f, re.sub(r'select auth\.uid\(\) is not null.*?\n\$\$', 'select true\n$$', f, flags=re.S))
# 2. any uuid counts as a visible task
f = fn('task_attachment_task_visible'); muts['any_uuid_is_a_task'] = src.replace(f, re.sub(r'select public\.task_attachment_folder_uuid\(p_name\) is not null\n\s+and exists.*?\n\$\$', 'select public.task_attachment_folder_uuid(p_name) is not null\n$$', f, flags=re.S))
# 3. the visibility check bypasses row security (SECURITY DEFINER): a legal-case task would count as visible
f = fn('task_attachment_task_visible'); muts['definer_bypasses_task_rls'] = src.replace(f, f.replace('security invoker', 'security definer'))
# 4. the lock hands care-home-files to the permissive policy as well (the thing that must never happen)
f = fn('overseer_can_add_object'); muts['lock_opens_care_home_files'] = src.replace(f, f.replace("else false end", "when p_bucket = 'care-home-files' then true\n    else false end"))
for k, v in muts.items():
    assert v != src, k
    open('%s/%s.sql' % (out, k), 'w').write(v)
PY
BAD=0
for m in can_add_always_true any_uuid_is_a_task definer_bypasses_task_rls lock_opens_care_home_files; do
  SHOW=0 run_proof "$NEG/$m.sql" "negative: $m"
  if [ "$FAIL" = "0" ]; then echo "NEGATIVE CONTROL DID NOT FAIL: $m"; BAD=1; fi
done
echo "=== SUMMARY: real migration PASS=$REAL_PASS FAIL=$REAL_FAIL; negative controls all caught: $([ $BAD = 0 ] && echo yes || echo NO) ==="
[ "$REAL_FAIL" = "0" ] && [ "$BAD" = "0" ]

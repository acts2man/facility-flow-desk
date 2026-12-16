#!/usr/bin/env bash
# Mutation check for 20261207002800_overseer_task_extension_requests: the proof must FAIL when a guard is taken out.
# For each mutation below, ONE statement of the migration is changed in a temporary copy, the whole rolled-back proof
# (scripts/verify-overseer-extension-requests-sql.sh) is run against that copy on a throwaway cluster, and the mutation counts as
# DETECTED only if at least one check other than "the migration applies" (C1 / C2 / C3) turns FAIL. A control run with no change must pass.
# Nothing here touches the live database. Run as a user that may run initdb (not root):
#   runuser -u postgres -- ./scripts/verify-overseer-extension-mutations.sh
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG="$REPO/supabase/migrations/20261207002800_overseer_task_extension_requests.sql"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
chmod 755 "$WORK"

# name | exact text in the migration (must occur exactly once) | replacement   (a mutation may change several statements: list of pairs)
python3 -I - "$MIG" "$WORK" <<'PY'
import sys, json, os
mig, work = sys.argv[1:3]
s = open(mig, encoding='utf-8').read()
M = [
 ("counter_reads_original_due_date (the old rule: any date change uses up her free extension)",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if p_new_due_date <= v_task.due_date + 7 and v_task.original_due_date is null then"),
 ("counter_always_free",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if p_new_due_date <= v_task.due_date + 7 and true then"),
 ("counter_never_free",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if p_new_due_date <= v_task.due_date + 7 and false then"),
 ("free_available_ignores_the_request_rows",
  "and not exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.kind = 'self_service');", "and true;"),
 ("own_due_date_guard_removed",
  "if new.due_date is distinct from old.due_date\n       and v_uid is not null", "if false and new.due_date is distinct from old.due_date\n       and v_uid is not null"),
 ("hand_off_guard_removed",
  "if new.assigned_to is distinct from old.assigned_to\n       and v_signed", "if false and new.assigned_to is distinct from old.assigned_to\n       and v_signed"),
 ("past_due_timesheets_guard_removed",
  "if v_signed\n       and new.due_date is distinct from old.due_date\n       and (old.task_type = 'past_due_timesheets'", "if false and v_signed\n       and new.due_date is distinct from old.due_date\n       and (old.task_type = 'past_due_timesheets'"),
 ("original_due_date_write_guard_removed",
  "if v_signed and new.original_due_date is distinct from old.original_due_date then", "if false and v_signed and new.original_due_date is distinct from old.original_due_date then"),
 ("approval_task_guard_trigger_removed",
  "create trigger trg_task_extension_approval_guard\n  before insert or update on public.task\n  for each row execute function public.task_extension_approval_guard();", "select 1;"),
 ("task_event_append_only_removed",
  "if current_user in ('authenticated', 'anon') then\n    raise exception 'The task history cannot be edited or deleted.'", "if false and current_user in ('authenticated', 'anon') then\n    raise exception 'The task history cannot be edited or deleted.'"),
 ("seven_day_route_condition_removed (every date takes the free route while it is unused)",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if public.task_extension_free_available(p_task_id) then"),
 ("dead_end_back (a date more than 7 days out is refused again instead of going to approval)",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if public.task_extension_free_available(p_task_id) then\n    if p_new_due_date > v_task.due_date + 7 then raise exception 'at most 7 days' using errcode = '22023'; end if;"),
 ("boundary_exactly_7_goes_to_approval (<= becomes <)",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if p_new_due_date < v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then"),
 ("boundary_8_takes_the_free_route (+ 7 becomes + 8 in the route; the table CHECK still stops it)",
  "if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then", "if p_new_due_date <= v_task.due_date + 8 and public.task_extension_free_available(p_task_id) then"),
 ("approval_request_uses_up_the_free_extension (the counter counts every request row, not only self_service)",
  "and not exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.kind = 'self_service');", "and not exists (select 1 from public.task_extension_request r where r.task_id = p_task_id);"),
 ("first_decision_wins_removed (both layers: the early 'already decided' answer AND the compare-and-set; the compare-and-set alone is a race backstop a one-session proof cannot see)",
  [("if v_req.status <> 'pending' then\n    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_req.status);\n  end if;", ""),
   ("where r.id = p_request_id and r.status = 'pending'\n  returning * into v_req;", "where r.id = p_request_id\n  returning * into v_req;")]),
 ("excluded_login_may_approve",
  "and not coalesce(up.exclude_from_task_assignment, false)\n       and up.id is distinct from v_requester", "and up.id is distinct from v_requester"),
 ("requester_may_approve_her_own (approvers)",
  "and up.id is distinct from v_requester\n  ),", "\n  ),"),
 ("requester_may_decide_her_own (executive tier)",
  "and up.id is distinct from (select t.assigned_to from public.task t where t.id = p_task_id)", ""),
]
out = []
for i, (name, *rest) in enumerate(M):
    pairs = rest[0] if isinstance(rest[0], list) else [(rest[0], rest[1])]
    t = s
    for old, new in pairs:
        n = t.count(old)
        if n != 1:
            print(f"MUTATION {name!r}: the target text occurs {n} times (need exactly 1); fix the mutation list", file=sys.stderr); sys.exit(3)
        t = t.replace(old, new)
    p = os.path.join(work, f"m{i:02d}.sql")
    open(p, 'w', encoding='utf-8').write(t)
    os.chmod(p, 0o644)
    out.append({"name": name, "file": p})
json.dump(out, open(os.path.join(work, "list.json"), 'w'))
PY
[ $? -eq 0 ] || exit 3

run_proof() { MIGRATION_FILE="$1" PROOF_OUT="$2" bash "$REPO/scripts/verify-overseer-extension-requests-sql.sh" >"$2.log" 2>&1; }

echo "→ control (no mutation): the proof must pass"
run_proof "$MIG" "$WORK/control.out"
grep -E '^PR1422 PROOF' "$WORK/control.out" || { echo "CONTROL FAILED"; tail -20 "$WORK/control.out.log"; exit 1; }
grep -qE '^PR1422 PROOF: [0-9]+ pass, 0 fail' "$WORK/control.out" || { echo "CONTROL FAILED"; exit 1; }

missed=0; total=0
while IFS=$'\t' read -r name file; do
  total=$((total+1))
  run_proof "$file" "$WORK/o.out"
  fails="$(grep -E '^FAIL' "$WORK/o.out" | sed -E 's/^FAIL ([^ ]+).*/\1/' | sort -u | tr '\n' ' ')"
  real="$(printf '%s\n' "$fails" | tr ' ' '\n' | grep -vE '^(C1|C2|C3|)$' | tr '\n' ' ')"
  if [ -n "$real" ]; then echo "DETECTED  $name  -> $real"; else echo "MISSED    $name  (failing checks: ${fails:-none})"; missed=$((missed+1)); fi
done < <(python3 -I -c "import json,sys; [print(m['name']+'\t'+m['file']) for m in json.load(open(sys.argv[1]))]" "$WORK/list.json")
echo "MUTATIONS: $((total-missed)) of $total detected, $missed missed"
[ "$missed" -eq 0 ]

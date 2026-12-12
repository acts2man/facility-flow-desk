#!/usr/bin/env bash
# Mutation check for the repair-proof (#1450) and walkthrough-task-rules migrations: break the SQL one rule at a time and require that
# scripts/verify-walkthrough-task-rules-sql.sh FAILS for every break. A break that still passes is a rule nothing tests.
# A mutation whose "old" text is not found exactly once is itself an error (it would test nothing).
#   bash scripts/mutate-maintenance-proof-sql.sh
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export REPO
exec python3 - "$@" <<'PY'
import os, subprocess, sys, tempfile

repo = os.environ["REPO"]
base_path = f"{repo}/supabase/migrations/20261212124700_maintenance_proof_photos.sql"
new_path = f"{repo}/supabase/migrations/20261212167000_walkthrough_task_rules.sql"
base_src = open(base_path).read(); new_src = open(new_path).read()
verify = f"{repo}/scripts/verify-walkthrough-task-rules-sql.sh"

# (name, which file, old text that must occur exactly once, new text)
M = [
 # ---- this PR: cancel ----
 ("cancel: the guard no longer refuses a cancel by the assignee", "N", "if new.status is distinct from old.status and new.status = 'cancelled' then", "if false then"),
 ("cancel: the function lets any signed-in login cancel", "N", "if auth.uid() is null or not public.overseer__is_leadership() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;\n  if v_reason is null", "if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;\n  if v_reason is null"),
 ("cancel: the reason is no longer recorded on the event", "N", "'Cancelled by leadership: ' || v_reason", "'Cancelled'"),
 ("cancel: the task's open alerts stay open", "N", "where source_entity_type = 'task' and source_entity_id = p_task_id::text and resolved_at is null;\n", "where false;\n"),
 ("cancel: the alert-closing job cancels a walkthrough task again", "N", "     and t.task_type is distinct from 'walkthrough_item';", "     ;"),
 # ---- this PR: the alert link ----
 ("link: the review URL loses the Today tab", "N", "|| p_facility::text || '&tab=today&repair=' || p_task::text end", "|| p_facility::text || '&repair=' || p_task::text end"),
 ("link: the submitted-repair alert points at /tasks again", "N", "public.repair_review_url(t.facility_id, p_task_id), 'task', p_task_id::text, 'maintenance_proof_submit'", "'/tasks?task=' || p_task_id::text, 'task', p_task_id::text, 'maintenance_proof_submit'"),
 ("link: the submitted-repair alert becomes promotable (a task, so a possible e-mail)", "N", "'maintenance_proof_submit', 'none', false)", "'maintenance_proof_submit', 'none', true)"),
 # ---- this PR: review scope ----
 ("scope: an overseer sees every home", "N", "or (public.overseer__is_overseer() and public.overseer__home_ok(p_facility)))", "or public.overseer__is_overseer())"),
 ("scope: leadership loses the all-homes view", "N", "         public.overseer__is_leadership()\n      or public.overseer__is_member()", "         public.overseer__is_member()"),
 ("scope: the maintenance Primary and backups lose the all-homes view", "N", "      or public.overseer__is_member()\n      or (public.overseer__is_overseer()", "      or (public.overseer__is_overseer()"),
 ("scope: the repair list ignores the scope", "N", "    where public.maintenance_review_scope_ok(t.facility_id)\n      and (p_status", "    where (p_status"),
 ("scope: the review queue ignores the scope", "N", "      and public.maintenance_review_scope_ok(t.facility_id)), '[]'::jsonb));", "      ), '[]'::jsonb));"),
 # ---- this PR: escalation ----
 ("escalation: switch seeded ON", "N", "('walkthrough_escalation_enabled', 'false'::jsonb,", "('walkthrough_escalation_enabled', 'true'::jsonb,"),
 ("escalation: any non-empty value turns the switch on", "N", "select coalesce((select r.value in ('true'::jsonb, '\"true\"'::jsonb) from", "select coalesce((select r.value is not null from"),
 ("escalation: a real run ignores the switch", "N", "if not p_dry_run and not v_on then", "if false then"),
 ("escalation: runs on a weekend", "N", "if not public.is_work_day(v_today) then", "if false then"),
 ("escalation: day 1 is created on the day 2 date", "N", "v_l1 := public.add_work_days(g.due, v_late[1]);", "v_l1 := public.add_work_days(g.due, v_late[2]);"),
 ("escalation: day 2 is created on the day 1 date", "N", "v_l2 := public.add_work_days(g.due, v_late[2]);", "v_l2 := public.add_work_days(g.due, v_late[1]);"),
 ("escalation: a waiting repair's day 2 comes on the day 1 date", "N", "v_l2 := public.add_work_days(r.sub_date, v_late[2]);", "v_l2 := public.add_work_days(r.sub_date, v_late[1]);"),
 ("escalation: a task already done still counts as overdue", "N", "t.task_type = 'walkthrough_item' and t.status in ('pending', 'rework') and t.due_date < v_today", "t.task_type = 'walkthrough_item' and t.due_date < v_today"),
 ("escalation: tasks before the start week count", "N", "and public.overseer__week_start(t.due_date) >= v_gate", "and true"),
 ("escalation: home 5 and practice homes count in the overdue rows", "N", "and f.home_number <> all (c_excluded_homes) and f.name !~* 'practice'\n       and public.overseer__week_start", "\n       and public.overseer__week_start"),
 ("escalation: home 5 and practice homes count in the waiting repairs", "N", "and f.home_number <> all (c_excluded_homes) and f.name !~* 'practice'\n     order by f.home_number::integer, t.submitted_at", "\n     order by f.home_number::integer, t.submitted_at"),
 ("escalation: an overdue alert is promotable (could become a task, then an e-mail)", "N", "'overdue|' || g.due::text || '|' || g.facility_id::text, false)", "'overdue|' || g.due::text || '|' || g.facility_id::text, true)"),
 ("escalation: no replay guard", "N", "v_key := 'walkthrough_escalation:overdue:day' || v_lv || ':' || g.due::text || ':' || g.facility_id::text;\n      if exists (select 1 from public.system_alert sa where sa.context_key = v_key) then", "v_key := 'walkthrough_escalation:overdue:day' || v_lv || ':' || g.due::text || ':' || g.facility_id::text;\n      if false then"),
 ("escalation: a repair that is not waiting still escalates", "N", "t.task_type = 'walkthrough_item' and t.status = 'submitted' and t.submitted_at is not null", "t.task_type = 'walkthrough_item' and t.status in ('submitted', 'approved') and t.submitted_at is not null"),
 ("escalation: the sweep is callable by signed-in logins", "N", "revoke all on function public.walkthrough_task_escalation_sweep(boolean, date) from public, anon, authenticated, service_role;", "revoke all on function public.walkthrough_task_escalation_sweep(boolean, date) from public, anon;\ngrant execute on function public.walkthrough_task_escalation_sweep(boolean, date) to authenticated;"),
 # ---- #1450: the proof rules must keep holding ----
 ("#1450: the switch is seeded ON", "B", "values ('maintenance_proof_enabled', 'false')", "values ('maintenance_proof_enabled', 'true')"),
 ("#1450: any value turns the switch on", "B", "where key = 'maintenance_proof_enabled'), 'false') = 'true'", "where key = 'maintenance_proof_enabled'), 'false') <> 'false'"),
 ("#1450: any signed-in login can review", "B", "select public.maintenance_proof__is_team_lead()\n      or (exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = auth.uid())", "select true\n      or (exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = auth.uid())"),
 ("#1450: the doer can upload to an approved repair", "B", "t.assigned_to = auth.uid() and t.status in ('pending', 'rework'))\n     and public.maintenance_proof__is_repair(p_task_id)", "t.assigned_to = auth.uid() and t.status in ('pending', 'rework', 'approved'))\n     and public.maintenance_proof__is_repair(p_task_id)"),
 ("#1450: a Team Lead reads photos before the repair is submitted", "B", "(t.status = 'submitted' and public.maintenance_proof__is_team_lead())", "(public.maintenance_proof__is_team_lead())"),
 ("#1450: the direct approve is never blocked", "B", "  select public.maintenance_proof__on() and public.maintenance_proof__is_repair(p_task_id)\n$$;\nrevoke all on function public.maintenance_proof_blocks_direct_status", "  select false\n$$;\nrevoke all on function public.maintenance_proof_blocks_direct_status"),
]

# Controls: removing these changes nothing anyone can observe, so they are EXPECTED to survive and are reported as such (an honest limit).
# The two list-scope lines are defence in depth: an overseer-only login is already refused by both lists' own gate, and a login that is both
# an overseer and a Maintenance member or leadership passes the helper's first two arms, so the third arm can never be the only one that matters.
CONTROLS = {"scope: the repair list ignores the scope", "scope: the review queue ignores the scope"}

tmp = tempfile.mkdtemp(); os.chmod(tmp, 0o755)
bad = []; n = 0

def run(base, new, port):
    e = dict(os.environ, PGPORT=str(port))
    if base: e["BASE_MIGRATION_FILE"] = base
    if new: e["MIGRATION_FILE"] = new
    return subprocess.run(["bash", verify], env=e, capture_output=True, text=True)

r = run(None, None, 55470)
if r.returncode != 0:
    print("CONTROL FAILED: the unmutated migrations do not pass the proof:\n" + r.stdout[-2500:] + r.stderr[-1000:]); sys.exit(1)
print("control: unmutated migrations pass the proof")

for i, (name, which, old, new) in enumerate(M):
    src = new_src if which == "N" else base_src
    c = src.count(old)
    if c != 1:
        print(f"ERROR  {name}: the text to change occurs {c} times (must be exactly 1)"); bad.append(name); continue
    p = os.path.join(tmp, f"m{i}.sql"); open(p, "w").write(src.replace(old, new)); os.chmod(p, 0o644)
    r = run(p if which == "B" else None, p if which == "N" else None, 55471)
    n += 1
    if r.returncode == 0 and name in CONTROLS:
        print(f"survived  {name}   (control: expected, see the note above)")
    elif r.returncode == 0:
        print(f"SURVIVED  {name}   <- nothing tests this rule"); bad.append(name)
    else:
        print(f"killed    {name}")
print(f"\n{n} mutations run, {len(bad)} problem(s)")
sys.exit(1 if bad else 0)
PY

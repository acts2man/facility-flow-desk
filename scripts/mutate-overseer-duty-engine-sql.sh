#!/usr/bin/env bash
# Mutation check for 20261207051500_overseer_duty_engine.sql: break the migration one rule at a time and require that
# scripts/verify-overseer-duty-engine-sql.sh FAILS for every break. A mutation that still passes is a rule nothing tests.
# A mutation whose "old" text is not found exactly once is itself an error (it would test nothing).
#
#   TEST_LOGIN_EMAIL=<the test login's address> ./scripts/mutate-overseer-duty-engine-sql.sh
set -euo pipefail
if [ -z "${TEST_LOGIN_EMAIL:-}" ]; then echo "set TEST_LOGIN_EMAIL (the address is not stored in the repo)"; exit 2; fi
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export REPO
exec python3 - "$@" <<'PY'
import os, subprocess, sys, tempfile, shutil

repo = os.environ["REPO"]
src = open(f"{repo}/supabase/migrations/20261207051500_overseer_duty_engine.sql").read()
verify = f"{repo}/scripts/verify-overseer-duty-engine-sql.sh"

# (name, old text that must occur exactly once, new text)
M = [
 ("switch seeded ON", "'false'::jsonb,\n   'Master switch", "'true'::jsonb,\n   'Master switch"),
 ("switch: anything non-null is ON", "select coalesce((select r.value in ('true'::jsonb, '\"true\"'::jsonb)", "select coalesce((select r.value is not null"),
 ("real run ignores the switch", "if not p_dry_run and not v_on then", "if false then"),
 ("no work-day guard", "if not public.is_work_day(v_today) then", "if false then"),
 ("alerts are promotable", "'overseer_duty', v_duty || '|' || v_wk::text || '|' || h.facility_id::text, false)", "'overseer_duty', v_duty || '|' || v_wk::text || '|' || h.facility_id::text, true)"),
 ("reminder on any day after due", "v_a0 := v_today = v_due and", "v_a0 := v_today >= v_due and"),
 ("day 1 waits for late2", "v_a1 := v_ok1 and v_today >= v_l1", "v_a1 := v_ok1 and v_today >= v_l2"),
 ("day 2 fires at late1", "v_a2 := v_ok2 and v_today >= v_l2", "v_a2 := v_ok2 and v_today >= v_l1"),
 ("day 1 ignores the late start week", "v_a1 := v_ok1 and v_today >= v_l1 and v_dueweek >= v_gate_l;", "v_a1 := v_ok1 and v_today >= v_l1 and true;"),
 ("day 2 ignores the late start week", "v_a2 := v_ok2 and v_today >= v_l2 and v_dueweek >= v_gate_l;", "v_a2 := v_ok2 and v_today >= v_l2 and true;"),
 ("reminder ignores its start week", "v_a0 := v_today = v_due and v_dueweek >= v_gate_r;", "v_a0 := v_today = v_due and true;"),
 ("walkthrough gated by late_flags_start_week", "when 'walkthrough' then 'walkthrough_late_start_week'", "when 'walkthrough' then 'late_flags_start_week'"),
 ("MAR reminder gated by late_flags_start_week", "case when p_level = 'reminder' then 'mar_check_first_week'", "case when p_level = 'reminder' then 'late_flags_start_week'"),
 ("MAR late gated by mar_check_first_week", "else 'late_flags_start_week' end\n           when 'scorecard'", "else 'mar_check_first_week' end\n           when 'scorecard'"),
 ("scorecard needs only one kind", "and s.kind in ('resident', 'facility', 'staff')) = 3;", "and s.kind in ('resident', 'facility', 'staff')) >= 1;"),
 ("scorecard counts rows, not kinds", "select count(distinct s.kind) from public.scorecard s", "select count(s.kind) from public.scorecard s"),
 ("scorecard counts a practice row", "and s.status = 'submitted' and not coalesce(s.is_practice, false)", "and s.status = 'submitted'"),
 ("walkthrough counts a practice row", "and w.status = 'submitted' and not coalesce(w.is_practice, false));", "and w.status = 'submitted');"),
 ("walkthrough counts a draft", "and w.status = 'submitted' and not coalesce(w.is_practice, false));", "and w.status <> 'cancelled' and not coalesce(w.is_practice, false));"),
 ("MAR counts a practice row", "and m.status = 'submitted' and not coalesce(m.is_practice, false));", "and m.status = 'submitted');"),
 ("MAR counts a draft", "and m.status = 'submitted' and not coalesce(m.is_practice, false));", "and m.status <> 'cancelled' and not coalesce(m.is_practice, false));"),
 ("submitted checked by the wrong week", "where w.facility_id = p_facility and w.week_start = p_week", "where w.facility_id = p_facility"),
 ("no replay guard", "if exists (select 1 from public.system_alert sa where sa.context_key = v_key) then", "if false then"),
 ("replay guard forgets resolved alerts", "where sa.context_key = v_key) then", "where sa.context_key = v_key and sa.resolved_at is null) then"),
 ("test login not excluded", "and md5(lower(btrim(coalesce(up.email, '')))) <> c_test_login_md5", "and true"),
 ("test login hash wrong", "'445ec7f70855f15de1b5cd70e889e21e'", "'445ec7f70855f15de1b5cd70e889e21f'"),
 ("test login compared case-sensitively", "md5(lower(btrim(coalesce(up.email, '')))) <> c_test_login_md5", "md5(btrim(coalesce(up.email, ''))) <> c_test_login_md5"),
 ("excluded overseers included", "and not coalesce(up.exclude_from_task_assignment, false)", ""),
 ("inactive overseers included", "         where coalesce(up.is_active, false)\n           and not coalesce(up.exclude_from_task_assignment", "         where true\n           and not coalesce(up.exclude_from_task_assignment"),
 ("home 5 not excluded", "c_excluded_homes constant text[]  := array['5']", "c_excluded_homes constant text[]  := array['55']"),
 ("practice homes not excluded", "where x.home_number <> all (c_excluded_homes) and x.home_name !~* 'practice'", "where x.home_number <> all (c_excluded_homes)"),
 ("practice matched case-sensitively", "x.home_name !~* 'practice'", "x.home_name !~ 'practice'"),
 ("home number not trimmed", "select f.id, btrim(f.home_number), regexp_replace", "select f.id, f.home_number, regexp_replace"),
 ("home name keeps its #N prefix", "regexp_replace(f.name, '^#\\d+\\s*', '')", "f.name"),
 ("day 1 role hard-coded", "v_role1  := nullif(btrim(v_la ->> 'day1_role'), '');", "v_role1  := 'home_director';"),
 ("day 2 role hard-coded", "v_role2  := nullif(btrim(v_la ->> 'day2_role'), '');", "v_role2  := 'compliance_manager';"),
 ("day 1 label hard-coded", "v_label1 := coalesce(nullif(btrim(v_la ->> 'day1_label'), ''), v_role1);", "v_label1 := 'Team Lead';"),
 ("day 1 scope not checked", "if v_role1 is null or coalesce(v_la ->> 'day1_scope', '') <> 'all' then", "if v_role1 is null then"),
 ("day 2 scope not checked", "if v_role2 is null or coalesce(v_la ->> 'day2_scope', '') <> 'all' then", "if v_role2 is null then"),
 ("day 1 role holder not checked", "and public.normalize_role(fa.assigned_role) = v_role1) then", "and public.normalize_role(fa.assigned_role) = v_role1 or true) then"),
 ("day 2 role holder not checked", "and public.normalize_role(fa.assigned_role) = v_role2) then", "and public.normalize_role(fa.assigned_role) = v_role2 or true) then"),
 ("role holder need not be active", "where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = v_role1)", "where public.normalize_role(fa.assigned_role) = v_role1)"),
 ("role spelling not normalised (day 2)", "and public.normalize_role(fa.assigned_role) = v_role2)", "and fa.assigned_role = v_role2)"),
 ("late1 in calendar days", "v_l1 := public.add_work_days(v_due, v_late[1]);", "v_l1 := v_due + v_late[1];"),
 ("late2 in calendar days", "v_l2 := public.add_work_days(v_due, v_late[2]);", "v_l2 := v_due + v_late[2];"),
 ("late days hard-coded", "return array[a::integer, b::integer];", "return array[1, 2];"),
 ("late1 may exceed late2", "if a <> trunc(a) or b <> trunc(b) or a < 1 or b < a or b > 30 then return null; end if;", "if a <> trunc(a) or b <> trunc(b) or a < 1 or b > 30 then return null; end if;"),
 ("late days may be zero", "a < 1 or b < a", "a < 0 or b < a"),
 ("late days may be absurd", "or b > 30 then return null", "then return null"),
 ("reminder addressed to a role", "case when v_lv = 0 then o.id::text end,", "null,"),
 ("late alert addressed to a person", "case when v_lv = 0 then o.id::text end,", "o.id::text,"),
 ("late alert not role-addressed", "v_role, case when v_role is null then null else array[v_role] end,", "null, null,"),
 ("alert has no home", "case when v_lv = 0 then o.id::text end, h.facility_id,", "case when v_lv = 0 then o.id::text end, null,"),
 ("key has no overseer", "|| ':' || h.facility_id::text || ':' || o.id::text;", "|| ':' || h.facility_id::text;"),
 ("key has no week", "v_lname || ':' || v_duty || ':' || v_wk::text || ':'", "v_lname || ':' || v_duty || ':'"),
 ("key has no level", "v_key := 'overseer_duty:' || v_lname || ':'", "v_key := 'overseer_duty:' || ':'"),
 ("holiday shift ignored", "return public.recurring_task_shift(p_week_start + (v_wd::integer - 1), v_shift);", "return p_week_start + (v_wd::integer - 1);"),
 ("holiday shift always next", "return public.recurring_task_shift(p_week_start + (v_wd::integer - 1), v_shift);", "return public.recurring_task_shift(p_week_start + (v_wd::integer - 1), 'next');"),
 ("weekday hard-coded", "v_wd := (r ->> 'weekday')::numeric;", "v_wd := 1;"),
 ("weekday range not checked", "v_wd < 1 or v_wd > 7 or", "v_wd < 1 or v_wd > 70 or"),
 ("weekday may be fractional", "if v_wd <> trunc(v_wd) or", "if"),
 ("holiday shift not validated", "coalesce(v_shift, '') not in ('next', 'previous')", "false"),
 ("catch-up window unlimited", "c_catchup_weeks  constant integer := 1;", "c_catchup_weeks  constant integer := 4;"),
 ("no catch-up at all", "c_catchup_weeks  constant integer := 1;", "c_catchup_weeks  constant integer := 0;"),
 ("scorecard dropped", "array['walkthrough', 'mar_check', 'verify', 'scorecard']", "array['walkthrough', 'mar_check', 'verify']"),
 ("MAR check dropped", "array['walkthrough', 'mar_check', 'verify', 'scorecard']", "array['walkthrough', 'verify', 'scorecard']"),
 ("verify built without a record", "if v_duty = 'verify' then", "if false then"),
 ("auto-resolve never resolves", "if public.overseer__duty_submitted(a.d, a.fac, a.wk) then", "if false then"),
 ("auto-resolve resolves unsubmitted", "if public.overseer__duty_submitted(a.d, a.fac, a.wk) then", "if true then"),
 ("auto-resolve touches human-made alerts", "and sa.triggered_by_action = 'overseer_duty_engine'\n       and sa.alert_type in", "and sa.alert_type in"),
 ("auto-resolve touches other domains", "and sa.alert_domain = 'overseer_duty'\n       and sa.triggered_by_action", "and sa.triggered_by_action"),
 ("auto-resolve touches other alert types", "and sa.alert_type in ('overseer_duty_reminder', 'overseer_duty_late_day1', 'overseer_duty_late_day2')\n", "\n"),
 ("auto-resolve trusts malformed text", "       and sa.source_entity_id ~ '^(walkthrough|mar_check|scorecard)\\|\\d{4}-\\d{2}-\\d{2}\\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'\n", ""),
 ("auto-resolve stamps the wrong actor", "resolved_by = 'overseer_duty_engine', resolved_notes", "resolved_by = 'someone', resolved_notes"),
 ("auto-resolve also runs in a dry run", "      if p_dry_run then\n        return query select 'would resolve: submitted'", "      if false then\n        return query select 'would resolve: submitted'"),
 ("engine executable by service_role", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, authenticated, service_role;", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, authenticated;"),
 ("engine executable by authenticated", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, authenticated, service_role;", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, service_role;"),
 ("engine executable by anon", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, authenticated, service_role;", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, authenticated, service_role;"),
 ("engine executable by PUBLIC", "revoke all on function public.overseer_duty_engine(boolean, date)         from public, anon, authenticated, service_role;", "revoke all on function public.overseer_duty_engine(boolean, date)         from anon, authenticated, service_role;"),
 ("homes helper executable", "revoke all on function public.overseer__duty_homes(uuid)                  from public, anon, authenticated, service_role;", ""),
 ("rule reader executable", "revoke all on function public.overseer__duty_rule(text)                   from public, anon, authenticated, service_role;", ""),
 ("search_path not pinned", "returns boolean\nlanguage plpgsql\nstable\nsecurity definer\nset search_path = public, pg_temp\nas $$\nbegin\n  if p_duty = 'walkthrough' then", "returns boolean\nlanguage plpgsql\nstable\nsecurity definer\nas $$\nbegin\n  if p_duty = 'walkthrough' then"),
 ("job registered ACTIVE", "perform cron.alter_job(v_jobid, active := false);", ""),
 ("job hour typed in", "|| '(select (r.value #>> ''{}'')::integer from public.overseer_rule r where r.key = ''late_alert_hour'');');", "|| '9;');"),
 ("job timezone is UTC", "extract(hour from (now() at time zone ''America/Los_Angeles''))", "extract(hour from (now() at time zone ''UTC''))"),
 ("job reset by a re-run", "  if exists (select 1 from cron.job where jobname = 'overseer-duty-engine-daily') then\n    return;\n  end if;\n", ""),
 ("switch reset by a re-run", "on conflict (key) do nothing;\n\ncreate or replace function public.overseer__duty_enabled()", "on conflict (key) do update set value = excluded.value;\n\ncreate or replace function public.overseer__duty_enabled()"),
 ("sign-in claim not put back", "  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);\n", ""),
 ("claims not put back", "  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);\n", ""),
 ("engine writes a billing table", "            get diagnostics v_rows = row_count;\n", "            get diagnostics v_rows = row_count;\n            insert into public.accounting_payment (amount, note) values (1, 'x');\n"),
 ("engine writes a rule", "            get diagnostics v_rows = row_count;\n", "            get diagnostics v_rows = row_count;\n            update public.overseer_rule set updated_at = now() where key = 'late_alert';\n"),
 ("engine marks a walkthrough submitted", "            get diagnostics v_rows = row_count;\n", "            get diagnostics v_rows = row_count;\n            update public.walkthrough set status = 'submitted';\n"),
 ("engine inserts a duty record", "            get diagnostics v_rows = row_count;\n", "            get diagnostics v_rows = row_count;\n            insert into public.mar_check (facility_id, week_start, status) values (h.facility_id, v_wk, 'draft');\n"),
 ("reminder text names a reason", "'. It has not been submitted yet.';", "'. It has not been submitted yet, reason on file.';"),
 ("late text carries an answer", "|| ' late alert, sent to the ' || v_label || '.';", "|| ' late alert, sent to the ' || v_label || ' because of the answer given.';"),
 ("no advisory lock needed (control: must still pass)", "perform pg_advisory_xact_lock(hashtext('overseer_duty_engine'));", "perform 1;"),
]
# the last one is a deliberate CONTROL: removing the advisory lock changes no observable single-session behaviour,
# so it is expected to SURVIVE and is reported as such (an honest limit: concurrency is not tested here).
CONTROLS = {"no advisory lock needed (control: must still pass)"}

tmp = tempfile.mkdtemp(); os.chmod(tmp, 0o755)
env = dict(os.environ, QUIET="1")
bad = []; survived_controls = []; n = 0

def run(path, port):
    e = dict(env, MIGRATION_FILE=path, PGPORT=str(port))
    return subprocess.run(["bash", verify], env=e, capture_output=True, text=True)

base = os.path.join(tmp, "base.sql"); open(base, "w").write(src); os.chmod(base, 0o644)
r = run(base, 55480)
if r.returncode != 0:
    print("CONTROL FAILED: the unmutated migration does not pass the proof:\n" + r.stdout[-2000:] + r.stderr[-1000:]); sys.exit(1)
print("control: unmutated migration passes")

for i, (name, old, new) in enumerate(M):
    c = src.count(old)
    if c != 1:
        print(f"ERROR  {name}: the text to change occurs {c} times (must be exactly 1)"); bad.append(name); continue
    p = os.path.join(tmp, f"m{i}.sql"); open(p, "w").write(src.replace(old, new)); os.chmod(p, 0o644)
    if src.replace(old, new) == src:
        print(f"ERROR  {name}: mutation changes nothing"); bad.append(name); continue
    r = run(p, 55481 + (i % 8)); n += 1
    caught = r.returncode != 0
    if name in CONTROLS:
        print(("caught   " if caught else "survived ") + name + "  [control]")
        if not caught: survived_controls.append(name)
        continue
    print(("CAUGHT   " if caught else "SURVIVED ") + name)
    if not caught: bad.append(name)

shutil.rmtree(tmp, ignore_errors=True)
print(f"\n{n} mutations run, {len(bad)} problems" + (": " + "; ".join(bad) if bad else ""))
if survived_controls: print("controls that survive (expected): " + "; ".join(survived_controls))
sys.exit(1 if bad else 0)
PY

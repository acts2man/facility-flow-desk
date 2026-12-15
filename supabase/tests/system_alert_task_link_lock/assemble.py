#!/usr/bin/env python3
"""Prints ONE rolled-back SQL batch for the Supabase MCP execute_sql (or psql). It ends in SQLSTATE P0777, so nothing persists.
usage:  python3 assemble.py full            BEFORE (live as it is) -> migration text applied -> trusted-frame probes -> logic probes -> checks
        python3 assemble.py real_<case>     the REAL guard, probes as TOP-LEVEL statements (one frame, like PostgREST). One refusal per call:
                                            a refused statement aborts the batch, and the error text IS the evidence.
          cases: ov_insert  ov_update_link  ov_resolve_stranger  cg_insert  tl_update_link  allowed
The migration text is applied INSIDE the batch, so the proof sees what a merge would produce."""
import os, re, sys
d = os.path.dirname(os.path.abspath(__file__))
rd = lambda n: open(os.path.join(d, n)).read()
mig = rd('../../migrations/20261215065100_system_alert_task_link_lock.sql')
mig_nc = '\n'.join(l for l in mig.split('\n') if not l.lstrip().startswith('--') and l.strip())
case = sys.argv[1]
if case == 'full':
    m = re.search(r"create or replace function public\.system_alert_task_link_guard\(\).*?end \$\$;", mig_nc, re.S)
    body = m.group(0)
    needle = "position(E'\\n' in btrim(v_ctx, E'\\n')) > 0"
    assert body.count(needle) == 1, 'frame test not found exactly once'
    variant = body.replace(needle, 'false')
    out = ['begin;', rd('00_bootstrap.sql'), rd('10_seats_fixtures.sql'), rd('20_probes.sql'),
           "select pg_temp.run_stage('1_before'); select pg_temp.run_types('1_before');",
           mig_nc,
           "select pg_temp.run_stage('2_after_trusted');",
           variant,
           "select pg_temp.run_stage('3_after_logic'); select pg_temp.run_types('3_after_logic');",
           rd('95_checks.sql'), rd('90_final.sql')]
    print('\n'.join(out))
else:
    # real_<case>: setup as owner, then ONE top-level statement as the seat; the batch ends in a planned error either way
    seat = {'ov_insert': 'OV', 'ov_update_link': 'OV', 'ov_resolve_stranger': 'OV', 'cg_insert': 'CG', 'tl_update_link': 'TL', 'allowed': 'ADDR'}[case]
    stmts = {
      'ov_insert': "insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, task_id, resolved_at, resolved_by, promotable) values ('proof_forged','task','info','proof','proof:real:A', current_setting('zz.v_a')::uuid, now(), 'proof', false);",
      'cg_insert': "insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, task_id, resolved_at, resolved_by, promotable) values ('proof_forged','task','info','proof','proof:real:A', current_setting('zz.v_a')::uuid, now(), 'proof', false);",
      'ov_update_link': "update public.system_alert set task_id = current_setting('zz.v_a')::uuid, resolved_at = now() where id = current_setting('zz.fp')::uuid;",
      'tl_update_link': "update public.system_alert set task_id = current_setting('zz.v_a')::uuid, resolved_at = now() where id = current_setting('zz.fp')::uuid;",
      'ov_resolve_stranger': "update public.system_alert set resolved_at = now(), resolved_by = 'proof' where id = current_setting('zz.f3')::uuid;",
    }
    out = ['begin;', rd('00_lean.sql'), rd('10_seats_fixtures.sql'), mig_nc,
           "select set_config('zz.v_a', pg_temp.f('V_A'), true), set_config('zz.fp', pg_temp.f('F_PLAIN'), true), set_config('zz.f1', pg_temp.f('F1'), true), set_config('zz.f3', pg_temp.f('F3'), true), set_config('zz.uid', (select uid::text from pg_temp.seats where label = '%s'), true);" % seat,
           "select set_config('request.jwt.claims', json_build_object('sub', current_setting('zz.uid'), 'role','authenticated')::text, true), set_config('request.jwt.claim.sub', current_setting('zz.uid'), true);",
           "set local role authenticated;"]
    if case == 'allowed':
        # top-level, real guard, one frame each: addressee resolves a promoted alert; a plain alert is created and resolved; text of a promoted alert edited
        out += ["update public.system_alert set resolved_at = now(), resolved_by = 'proof' where id = current_setting('zz.f1')::uuid;",
                "insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, resolved_at, promotable) values ('proof_plain','task','info','proof','proof:real:E', now(), false);",
                "update public.system_alert set description = 'proof refresh' where id = current_setting('zz.f1')::uuid;",
                "reset role;",
                "do $x$ declare st text; begin"
                " perform pg_temp.ck('TOP-LEVEL (one frame, real guard): the addressee resolved the alert addressed to them', (select resolved_at is not null and resolved_by = 'proof' from public.system_alert where id = current_setting('zz.f1')::uuid));"
                " perform pg_temp.ck('TOP-LEVEL: a plain alert (no task_id) was created and resolved', exists (select 1 from public.system_alert where context_key = 'proof:real:E' and resolved_at is not null));"
                " perform pg_temp.ck('TOP-LEVEL: the text of a promoted alert was edited', (select description = 'proof refresh' from public.system_alert where id = current_setting('zz.f1')::uuid));"
                " perform public.resolve_alert_tasks();"
                " select status into st from public.task where id = (select task_id from public.system_alert where id = current_setting('zz.f1')::uuid); perform pg_temp.ck('server sweep cancelled the addressee''s own task (legit flow intact): ' || st, st = 'cancelled');"
                " select status into st from public.task where id = current_setting('zz.v_a')::uuid; perform pg_temp.ck('server sweep left an unrelated victim task alone: ' || st, st <> 'cancelled');"
                " end $x$;",
                rd('90_final.sql')]
    else:
        out += [stmts[case], "reset role;", "do $x$ begin raise exception 'PROOF FAILED: the statement above was NOT refused' using errcode = 'P0776'; end $x$;"]
    print('\n'.join(out))

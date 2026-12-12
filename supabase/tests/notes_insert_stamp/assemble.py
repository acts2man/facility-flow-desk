#!/usr/bin/env python3
"""Prints ONE SQL batch for the Supabase MCP execute_sql (or psql). Every batch ends in a statement that raises, so nothing persists.
usage: python3 assemble.py <case> [apply|noapply]
  cases:  S1 (A,B,D,E ok)   S2 (F,G,H system paths + service role)   S3 (I browser shapes, J ok, K non-direct, M metadata)
          R1 caregiver adds billing_general        R2 follow-up assigned to an inactive user
          R3 follow-up with another resident's id  R4 overseer care note on a resident she does not cover
The migration text is applied INSIDE the batch ('apply', default) so the proof sees what a merge would produce; 'noapply' runs the same
probes against live as it is today (negative control).
Every INSERT below is a top-level statement (a function or DO block would add a call frame and fake the 'issued from another function' case).
Seats are real active logins, labelled by ROLE ONLY in the output. cg / it are a second placement agent / second team lead relabelled
for this transaction only (no caregiver or it_department login exists on live)."""
import re, sys, glob, os
d = os.path.dirname(os.path.abspath(__file__))
case = sys.argv[1]
apply_ = (sys.argv[2] if len(sys.argv) > 2 else 'apply') == 'apply'
mig = open(glob.glob(os.path.join(d, '..', '..', 'migrations', '*_notes_insert_stamp.sql'))[0]).read()
mig = '\n'.join(l for l in mig.split('\n') if not l.lstrip().startswith('--') and l.strip())
assert '$mig$' not in mig

def G(n): return "current_setting('zz.%s')::uuid" % n
def AS(n, role='authenticated'):
    if n is None:
        return ("select set_config('request.jwt.claims', json_build_object('role','service_role')::text, true), set_config('request.jwt.claim.sub', '', true);\nset local role service_role;\n")
    return ("select set_config('request.jwt.claims', json_build_object('sub', current_setting('zz.%s'), 'role','authenticated')::text, true), set_config('request.jwt.claim.sub', current_setting('zz.%s'), true);\nset local role %s;\n" % (n, n, role))

PRE = (mig + "\n" if apply_ else "") + r"""
create schema proof;
create table proof.res (n serial, sec text, lbl text, exp text, got text, ok boolean);
create table proof.names (id uuid primary key, nm text);
create function proof.who(u uuid) returns text language sql stable as $$ select coalesce((select nm from proof.names where id = u), case when u is null then '-' else 'unknown' end) $$;
create function proof.rec(p_sec text, p_lbl text, p_exp text, p_got text) returns void language plpgsql as $$
declare v_ok boolean;
begin
  select bool_and(position(e in p_got) > 0) into v_ok from unnest(string_to_array(p_exp, ' & ')) e;
  insert into proof.res(sec, lbl, exp, got, ok) values (p_sec, p_lbl, p_exp, p_got, coalesce(v_ok, false));
end $$;
create function proof.note(p_id uuid) returns text language sql stable as $$
  select coalesce((select 'author=' || proof.who(author_user_id) || ' role=' || coalesce(author_role, '-') || ' type=' || note_type || ' del=' || (deleted_at is not null)::text
    || ' edited=' || (edited_at is not null or edited_by_user_id is not null)::text || ' ehist=' || jsonb_array_length(edit_history) || ' src=' || (source_task_id is not null)::text
    || ' thread=' || jsonb_array_length(thread) || ' created=' || case when created_at = now() then 'now' else created_at::date::text end
    || ' updated=' || case when updated_at = now() then 'now' else updated_at::date::text end || ' pinned=' || coalesce(pinned::text, '-')
    || ' att=' || jsonb_array_length(attachments) || ' body=' || coalesce(left(body, 20), '-')
    from public.resident_note where id = p_id), 'NO-ROW') $$;
create function proof.fu(p_id uuid) returns text language sql stable as $$
  select coalesce((select 'by=' || proof.who(assigned_by_user_id) || ' to=' || proof.who(assigned_to_user_id) || ' role=' || coalesce(assigned_to_role, '-') || ' status=' || status
    || ' count=' || snooze_count || ' shist=' || jsonb_array_length(snooze_history) || ' mag=' || manager_approval_granted::text || ' appr=' || approval_requested::text
    || ' esc=' || escalation_notified::text || ' completed=' || (completed_at is not null or completed_by is not null)::text || ' del=' || (deleted_at is not null)::text
    || ' cancelled=' || (cancelled_reason is not null)::text || ' created=' || case when created_at = now() then 'now' else created_at::date::text end
    || ' updated=' || case when updated_at = now() then 'now' else updated_at::date::text end
    from public.note_follow_up where id = p_id), 'NO-ROW') $$;
-- seats and fixtures (as the table owner; all rolled back)
do $pre$
declare ed uuid; pa uuid; cg uuid; tl uuid; itd uuid; acct uuid; ov uuid; rl uuid; ina uuid; oth uuid; c1 uuid; c2 uuid; r record; v_req uuid; v_task uuid; v_note uuid; v_thr int; v_f uuid;
begin
  select up.id into ed from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='executive_director' order by up.id limit 1;
  select up.id into pa from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='placement_agent' order by up.id limit 1;
  select up.id into cg from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='placement_agent' and up.id<>pa order by up.id limit 1;
  select up.id into tl from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='compliance_manager' order by up.id limit 1;
  select up.id into itd from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='compliance_manager' and up.id<>tl order by up.id limit 1;
  select up.id into acct from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='accounting_manager' order by up.id limit 1;
  select up.id into rl from public.user_profile up where coalesce(up.is_active,true) and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email)=lower(up.email)) order by up.id limit 1;
  select up.id into ina from public.user_profile up where coalesce(up.is_active,true)=false order by up.id limit 1;
  update public.functional_assignment set assigned_role='caregiver', additional_roles='[]'::jsonb where lower(user_email)=(select lower(email) from public.user_profile where id=cg);
  update public.functional_assignment set assigned_role='it_department', additional_roles='[]'::jsonb where lower(user_email)=(select lower(email) from public.user_profile where id=itd);
  select up.id into oth from public.user_profile up where coalesce(up.is_active,true) and up.id not in (ed,pa,cg,tl,itd,acct,coalesce(rl,pa)) order by up.id limit 1;
  -- an overseer with a covered resident, and a resident in a home she does not cover
  for r in select up.id from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role='home_overseer' order by up.id loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.id, 'role','authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', r.id::text, true);
    select x.id into c1 from public.resident x join public.assignment a on a.resident_id=x.id and a.status='active' join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id
     where x.status='active' and coalesce(x.is_soft_deleted,false)=false and rm.facility_id in (select public.overseer__my_homes()) order by x.id limit 1;
    select x.id into c2 from public.resident x join public.assignment a on a.resident_id=x.id and a.status='active' join public.bed b on b.id=a.bed_id join public.room rm on rm.id=b.room_id
     where x.status='active' and coalesce(x.is_soft_deleted,false)=false and rm.facility_id not in (select public.overseer__my_homes()) order by x.id limit 1;
    if c1 is not null and c2 is not null then ov := r.id; exit; end if;
  end loop;
  perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('zz.ed', ed::text, true); perform set_config('zz.pa', pa::text, true); perform set_config('zz.cg', cg::text, true); perform set_config('zz.it', itd::text, true);
  perform set_config('zz.acct', acct::text, true); perform set_config('zz.ov', ov::text, true); perform set_config('zz.rl', coalesce(rl::text,''), true);
  perform set_config('zz.ina', ina::text, true); perform set_config('zz.oth', oth::text, true); perform set_config('zz.c1', c1::text, true); perform set_config('zz.c2', c2::text, true);
  insert into proof.names select * from (values (ed,'ed'),(pa,'pa'),(cg,'cg'),(itd,'it'),(acct,'acct'),(ov,'ov'),(ina,'ina'),(oth,'oth')) v(id,nm) where id is not null;
  -- owner-written notes (the trigger lets the owner through): one on the covered resident, one on the uncovered one
  insert into public.resident_note(resident_id, note_type, body, author_user_id) values (c1, 'care', 'ZZ pre c1', oth) returning id into v_note; perform set_config('zz.n_c1', v_note::text, true);
  insert into public.resident_note(resident_id, note_type, body, author_user_id) values (c2, 'care', 'ZZ pre c2', oth) returning id into v_note; perform set_config('zz.n_c2', v_note::text, true);
  -- the real approval-task path: an existing approval_request task whose synced note carries a thread; its requester and a DIFFERENT executive director
  select t.id, n.id, coalesce(t.assigned_by, t.assigned_to), jsonb_array_length(n.thread) into v_task, v_note, v_req, v_thr
    from public.task t join public.resident_note n on n.source_task_id=t.id where t.task_type='approval_request' and t.resident_id is not null and n.deleted_at is null
    order by jsonb_array_length(n.thread) desc, t.created_at desc limit 1;
  if v_task is not null then
    select up.id into v_f from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where coalesce(up.is_active,true) and fa.assigned_role in ('executive_director','app_manager') and up.id<>v_req order by up.id limit 1;
    perform set_config('zz.f_task', v_task::text, true); perform set_config('zz.f_req', v_req::text, true); perform set_config('zz.f_actor', v_f::text, true); perform set_config('zz.f_thr', v_thr::text, true);
    insert into proof.names values (v_req, 'requester') on conflict do nothing;
    insert into proof.names values (v_f, 'approver') on conflict do nothing;
    delete from public.resident_note where id = v_note;
  end if;
  insert into proof.res(sec, lbl, exp, got, ok) values ('seats', 'seats found', 'every seat found',
    'ed='||(ed is not null)||' pa='||(pa is not null)||' cg='||(cg is not null)||' it='||(itd is not null)||' acct='||(acct is not null)||' ov='||(ov is not null)||' roleless='||(rl is not null)||' inactive='||(ina is not null)||' other='||(oth is not null)||' covered='||(c1 is not null)||' uncovered='||(c2 is not null)||' approval_task='||(v_task is not null), true);
end $pre$;
"""

REPORT = r"""
reset role;
do $rep$ declare v text;
begin
  select string_agg(sec || ' | ' || lbl || E'\n      expected: ' || exp || E'\n      got:      ' || got || E'\n      ' || case when ok then 'PASS' else 'FAIL' end, E'\n' order by n) into v from proof.res;
  raise exception E'APPLY=%s CASE=%s\n%\nTOTAL=% PASS=% FAIL=%', v, (select count(*) from proof.res), (select count(*) filter (where ok) from proof.res), (select count(*) filter (where not ok) from proof.res);
end $rep$;
""".replace('%s CASE=%s', '__AP__ CASE=__CASE__')

def rec(sec, lbl, exp, got): return "select proof.rec(%s, %s, %s, %s);\n" % tuple("'" + x.replace("'", "''") + "'" if i < 3 else x for i, x in enumerate((sec, lbl, exp, got)))
def note(i): return "proof.note('%s')" % i
def fu(i): return "proof.fu('%s')" % i
N = lambda k: "11111111-0000-0000-0000-0000000000%02d" % k
F = lambda k: "22222222-0000-0000-0000-0000000000%02d" % k
body = ""

if case == 'S1':
    body += AS('pa')
    body += "insert into public.resident_note(id, resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('%s', %s, 'LLC-0001', 'care', 'hello', %s, 'executive_director', true, '[{\"n\":1}]', '[]');\n" % (N(1), G('c1'), G('ed'))
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role) values ('%s', %s, 'care', 'null author', null, null);\n" % (N(2), G('c1'))
    body += "reset role;\n"
    body += rec('A', 'forged author_user_id=ed, author_role=executive_director sent by a placement agent', 'author=pa role=placement_agent ', note(N(1)))
    body += rec('A', 'kept as sent: pinned, body, attachments', 'pinned=true & body=hello & att=1', note(N(1)))
    body += rec('A', 'author sent as null is stamped too', 'author=pa role=placement_agent ', note(N(2)))
    body += AS('ed')
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, deleted_at, edit_history, source_task_id, created_at, updated_at, edited_at, edited_by_user_id) values ('%s', %s, 'internal', 'forged extras', %s, 'placement_agent', jsonb_build_array(jsonb_build_object('kind','reply','author_user_id', %s, 'body','fake')), now(), '[{\"edited_by_user_id\":\"x\"}]', gen_random_uuid(), '2001-01-01', '2001-01-02', '2001-01-03', %s);\n" % (N(3), G('c1'), G('pa'), G('pa'), G('pa'))
    body += "reset role;\n"
    body += rec('B', 'thread / deleted_at / edit_history / source_task_id / created_at / updated_at / edited_* all reset (author = real login ed)', 'author=ed role=executive_director & del=false & edited=false & ehist=0 & src=false & thread=0 & created=now & updated=now', note(N(3)))
    body += AS('pa')
    body += "insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_by_user_id, due_date, status, snooze_count, snooze_history, manager_approval_granted, approval_requested, escalation_notified, completed_at, completed_by, deleted_at, cancelled_reason, created_at, updated_at) values ('%s', %s, %s, 'LLC-0001', %s, %s, date '2027-01-15', 'completed', 4, '[{\"x\":1}]', true, true, true, now(), %s, now(), 'forged', '2001-01-01', '2001-01-02');\n" % (F(1), G('n_c1'), G('c1'), G('oth'), G('ed'), G('ed'))
    body += "reset role;\n"
    body += rec('D', 'forged status=completed, snooze_count=4, manager_approval_granted=true, flags, completed_*, deleted_at, created_at, assigned_by=ed', 'by=pa to=oth role=- status=open count=0 shist=0 mag=false appr=false esc=false completed=false del=false cancelled=false created=now updated=now', fu(F(1)))
    body += AS('pa')
    body += "insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('%s', %s, %s, %s, date '2027-01-15');\n" % (F(7), G('n_c1'), G('c1'), G('oth'))
    body += "insert into public.note_follow_up(id, note_id, resident_id, assigned_to_role, due_date) values ('%s', %s, %s, 'resident_services_coordinator', date '2027-01-15');\n" % (F(8), G('n_c1'), G('c1'))
    body += "reset role;\n"
    body += rec('E', 'follow-up assigned to ANOTHER active user works', 'by=pa to=oth role=- status=open', fu(F(7)))
    body += rec('E', 'follow-up assigned to a ROLE works', 'by=pa to=- role=resident_services_coordinator status=open', fu(F(8)))

elif case == 'S2':
    # F: the real approval-task sync, fired by someone who is NOT the requester
    body += AS('f_actor')
    body += "update public.task set title = coalesce(title,'') || ' ZZSYNC' where id = %s;\n" % G('f_task')
    body += "reset role;\n"
    body += ("select proof.rec('F', 'REAL resident_note_sync_approval_task fired by a login who is not the requester: note keeps the REQUESTER, source_task_id and a rebuilt thread', "
             "'author=requester & src=true & thread=' || current_setting('zz.f_thr') || ' ', "
             "(select proof.note(n.id) || ' (task requester ' || proof.who(current_setting('zz.f_req')::uuid) || ', caller ' || proof.who(current_setting('zz.f_actor')::uuid) || ', original thread ' || current_setting('zz.f_thr') || ')' from public.resident_note n where n.source_task_id = current_setting('zz.f_task')::uuid));\n")
    # G: the REAL note_duplicate_override_resident path
    body += "insert into public.resident(first_name, last_name, date_of_birth, resident_match_key) values ('ZZProof', 'NoteInsertDup', date '1900-01-05', 'zzproof-noteinsertdup-1');\n"
    body += AS('pa')
    body += "insert into public.resident(id, first_name, last_name, date_of_birth, resident_match_key, duplicate_override_reason) values ('00000000-0000-0000-0000-0000000000d9', 'ZZProof', 'NoteInsertDup', date '1900-01-05', 'zzproof-noteinsertdup-2', 'ZZ proof override reason');\n"
    body += "reset role;\n"
    body += rec('G', 'REAL note_duplicate_override_resident: still writes its administrative note, with its own author (the override_by it stamped) and NO role', 'author=pa role=- type=administrative & thread=0 & created=now',
                "(select proof.note(n.id) from public.resident_note n where n.resident_id = '00000000-0000-0000-0000-0000000000d9')")
    # H: no login
    body += AS(None)
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, deleted_at, created_at) values ('%s', %s, 'billing_general', 'service role', null, 'system', '[{\"x\":1}]', now(), '2001-01-01');\n" % (N(10), G('c1'))
    body += "insert into public.note_follow_up(id, note_id, resident_id, assigned_by_user_id, status, snooze_count, manager_approval_granted, completed_by) values ('%s', %s, %s, null, 'completed', 3, true, %s);\n" % (F(10), G('n_c1'), G('c1'), G('ed'))
    body += "reset role;\n"
    body += rec('H', 'service role, no login: null author, own role text, thread, deleted_at, created_at all kept', 'author=- role=system & del=true & thread=1 & created=2001-01-01', note(N(10)))
    body += rec('H', 'service role follow-up: status, snooze_count, manager_approval_granted, completed_by kept', 'by=- to=- role=- status=completed count=3 & mag=true & completed=true', fu(F(10)))
    body += "select set_config('request.jwt.claims', json_build_object('sub', current_setting('zz.ed'), 'role','service_role')::text, true), set_config('request.jwt.claim.sub', current_setting('zz.ed'), true);\nset local role service_role;\n"
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, created_at) values ('%s', %s, 'care', 'service role with a sub claim', %s, 'forged', '[{\"x\":1}]', '2001-01-01');\n" % (N(11), G('c1'), G('pa'))
    body += "reset role;\n"
    body += rec('H', 'service role WITH a login claim present: still unchanged (current_user is not authenticated)', 'author=pa role=forged & thread=1 & created=2001-01-01', note(N(11)))
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, thread, created_at) values ('%s', %s, 'care', 'owner', %s, '[{\"x\":1}]', '2001-01-01');\n" % (N(12), G('c1'), G('pa'))
    body += rec('H', 'owner / postgres (imports, migrations): unchanged', 'author=pa role=- & thread=1 & created=2001-01-01', note(N(12)))
    body += rec('H', 'existing legacy rows: notes with a null author are untouched (count unchanged by this batch)', 'legacy_null_author_at_least_26=true', "'legacy_null_author_at_least_26=' || ((select count(*) from public.resident_note where author_user_id is null and body not like 'ZZ%' and created_at <> now()) >= 26)::text")

elif case == 'S3':
    body += AS('pa')
    body += "insert into public.resident_note(id, resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('%s', %s, 'LLC-0001', 'billing_collections', 'tab note', %s, 'placement_agent', false, '[]', '[]');\n" % (N(20), G('c1'), G('pa'))
    body += "insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_to_role, assigned_by_user_id, due_date, status, snooze_count, snooze_history) values ('%s', '%s', %s, 'LLC-0001', %s, null, %s, date '2027-02-01', 'open', 0, '[]');\n" % (F(20), N(20), G('c1'), G('oth'), G('pa'))
    body += "insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_to_role, assigned_by_user_id, due_date, status, snooze_count, snooze_history) values ('%s', '%s', %s, 'LLC-0001', null, 'resident_services_coordinator', %s, date '2027-02-01', 'open', 0, '[]');\n" % (F(21), N(20), G('c1'), G('pa'))
    body += "insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_to_role, assigned_by_user_id, due_date, status, snooze_count, snooze_history) values ('%s', %s, %s, null, %s, null, %s, date '2027-02-01', 'open', 0, '[]');\n" % (F(22), G('n_c1'), G('c1'), G('pa'), G('pa'))
    body += "insert into public.resident_note(id, resident_id, note_type, body, pinned, attachments, thread) values ('%s', %s, 'care', '[Alert Added] x', false, '[]', '[]');\n" % (N(21), G('c1'))
    body += "reset role;\n" + AS('ed')
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('%s', %s, 'internal', 'quick note', %s, 'executive_director', false, '[]', '[]');\n" % (N(22), G('c1'), G('ed'))
    body += "reset role;\n" + AS('cg')
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('%s', %s, 'care', 'limited view', %s, 'caregiver', false, '[]', '[]');\n" % (N(23), G('c1'), G('cg'))
    body += "insert into public.care_note(id, resident_id, note_type, note_text, created_by) values ('44444444-0000-0000-0000-000000000001', %s, 'care', 'composer text', 'Typed Name');\n" % G('c1')
    body += "reset role;\n" + AS('ov')
    body += "insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('%s', %s, 'care', 'overseer view', %s, 'home_overseer', false, '[]', '[]');\n" % (N(24), G('c1'), G('ov'))
    body += "insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('%s', %s, %s, %s, date '2027-01-15');\n" % (F(31), G('n_c1'), G('c1'), G('ov'))
    body += "reset role;\n" + AS('acct')
    body += "insert into public.resident_note(id, resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('%s', %s, 'LLC-0001', 'billing_general', 'Invoice #1 voided. Reason: x.', %s, 'accounting_manager', false, '[]', '[]');\n" % (N(25), G('c1'), G('acct'))
    body += "reset role;\n" + AS('pa')
    # K: issued from inside another function by a signed-in login -> unchanged. A temp INVOKER function (runs as authenticated) and a DO block.
    body += "do $x$ begin insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, created_at) values ('%s', current_setting('zz.c1')::uuid, 'billing_general', 'ZZ via DO', current_setting('zz.ed')::uuid, 'forged_role', '[{\"x\":1}]', '2001-01-01'); end $x$;\n" % N(60)
    body += "reset role;\n"
    body += rec('I', 'ResidentNotesTab note', 'author=pa role=placement_agent type=billing_collections & thread=0 & created=now', note(N(20)))
    body += rec('I', 'ResidentNotesTab follow-up to ANOTHER user', 'by=pa to=oth role=- status=open count=0', fu(F(20)))
    body += rec('I', 'ResidentNotesTab follow-up to a ROLE', 'by=pa to=- role=resident_services_coordinator status=open', fu(F(21)))
    body += rec('I', 'standalone follow-up assigned to self on someone else''s note', 'by=pa to=pa role=- status=open', fu(F(22)))
    body += rec('I', 'ResidentAlertsTab.jsx:71 (sends NO author) now has a byline and a role', 'author=pa role=placement_agent type=care', note(N(21)))
    body += rec('I', 'ResidentDetail quick note', 'author=ed role=executive_director type=internal', note(N(22)))
    body += rec('I', 'LimitedResidentView care note (caregiver seat)', 'author=cg role=caregiver type=care', note(N(23)))
    body += rec('I', 'OverseerResidentView care note on her own resident', 'author=ov role=home_overseer type=care', note(N(24)))
    body += rec('I', 'CreditMemoDialog / InvoiceList auto-note', 'author=acct role=accounting_manager type=billing_general', note(N(25)))
    body += rec('I', 'care_note (CareNoteComposer) untouched: typed created_by kept', 'Typed Name', "(select 'created_by=' || created_by from public.care_note where id = '44444444-0000-0000-0000-000000000001')")
    body += rec('J', 'overseer follow-up on a note she can see works', 'by=ov to=ov role=- status=open', fu(F(31)))
    body += rec('K', 'insert issued from a DO block by a signed-in login passes through unchanged', 'author=ed role=forged_role & thread=1 & created=2001-01-01', note(N(60)))
    body += rec('M', 'two stamp triggers present, none on care_note; bridge callable by authenticated only; INSERT policies still true', 'rn=1 fu=1 cn=0 bridge_auth=true bridge_anon=false rn_auth=false actor_auth=false',
        "'rn=' || (select count(*) from pg_trigger where tgrelid='public.resident_note'::regclass and tgname='trg_resident_note_stamp_insert' and not tgisinternal) || ' fu=' || (select count(*) from pg_trigger where tgrelid='public.note_follow_up'::regclass and tgname='trg_note_follow_up_stamp_insert' and not tgisinternal) || ' cn=' || (select count(*) from pg_trigger where tgrelid='public.care_note'::regclass and not tgisinternal) || ' bridge_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.note_insert_author_role(text)'), 'execute'), false) || ' bridge_anon=' || coalesce(has_function_privilege('anon', to_regprocedure('public.note_insert_author_role(text)'), 'execute'), false) || ' rn_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.resident_note_stamp_insert()'), 'execute'), false) || ' actor_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.note_actor_role()'), 'execute'), false)")

# refusals: the LAST statement raises, and its error text IS the report (it also proves nothing persists)
elif case == 'R1':
    body += AS('cg') + "insert into public.resident_note(id, resident_id, note_type, body) values ('%s', %s, 'billing_general', 'caregiver billing');\n" % (N(4), G('c1'))
elif case == 'R2':
    body += AS('pa') + "insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('%s', %s, %s, %s, date '2027-01-15');\n" % (F(3), G('n_c1'), G('c1'), G('ina'))
elif case == 'R3':
    body += AS('pa') + "insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('%s', %s, %s, %s, date '2027-01-15');\n" % (F(2), G('n_c1'), G('c2'), G('pa'))
elif case == 'R4':
    body += AS('ov') + "insert into public.resident_note(id, resident_id, note_type, body) values ('%s', %s, 'care', 'uncovered');\n" % (N(30), G('c2'))
else:
    sys.exit('unknown case')

out = PRE + body
if case.startswith('S'):
    out += REPORT.replace('__AP__', 'true' if apply_ else 'false').replace('__CASE__', case)
print(out)

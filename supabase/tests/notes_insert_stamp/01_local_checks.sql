-- Checks for 20261212115000_notes_insert_stamp.sql on the local fixture. EVERY insert is a top-level statement (a proof function would add a call
-- frame and fake the "inside another function" case). One transaction, always ROLLBACK. A refusal is a savepoint that is rolled back, with the
-- error read from psql's LAST_ERROR_* variables. Output: one line per check "sec | label | expected | got | PASS/FAIL" and a TOTAL line.
\set ON_ERROR_STOP off
\set VERBOSITY terse
\pset format unaligned
\pset tuples_only on
begin;
\o /dev/null
create schema proof;
create table proof.res (n serial, sec text, lbl text, exp text, got text, ok boolean);
create table proof.names (id uuid primary key, nm text);
insert into proof.names values ('00000000-0000-0000-0000-00000000a001','ed'),('00000000-0000-0000-0000-00000000a002','pa'),('00000000-0000-0000-0000-00000000a003','cg'),
  ('00000000-0000-0000-0000-00000000a004','ov'),('00000000-0000-0000-0000-00000000a005','it'),('00000000-0000-0000-0000-00000000a006','acct'),
  ('00000000-0000-0000-0000-00000000a007','rl'),('00000000-0000-0000-0000-00000000a008','oth'),('00000000-0000-0000-0000-00000000a009','ina');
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
    || ' llc=' || coalesce(llc_id, '-') || ' att=' || jsonb_array_length(attachments) || ' body=' || coalesce(body, '-')
    from public.resident_note where id = p_id), 'NO-ROW') $$;
create function proof.fu(p_id uuid) returns text language sql stable as $$
  select coalesce((select 'by=' || proof.who(assigned_by_user_id) || ' to=' || proof.who(assigned_to_user_id) || ' role=' || coalesce(assigned_to_role, '-') || ' status=' || status
    || ' count=' || snooze_count || ' shist=' || jsonb_array_length(snooze_history) || ' mag=' || manager_approval_granted::text || ' appr=' || approval_requested::text
    || ' esc=' || escalation_notified::text || ' completed=' || (completed_at is not null or completed_by is not null)::text || ' del=' || (deleted_at is not null)::text
    || ' cancelled=' || (cancelled_reason is not null)::text || ' created=' || case when created_at = now() then 'now' else created_at::date::text end
    || ' updated=' || case when updated_at = now() then 'now' else updated_at::date::text end || ' llc=' || coalesce(llc_id, '-')
    from public.note_follow_up where id = p_id), 'NO-ROW') $$;
\set ed '00000000-0000-0000-0000-00000000a001'
\set pa '00000000-0000-0000-0000-00000000a002'
\set cg '00000000-0000-0000-0000-00000000a003'
\set ov '00000000-0000-0000-0000-00000000a004'
\set it '00000000-0000-0000-0000-00000000a005'
\set acct '00000000-0000-0000-0000-00000000a006'
\set rl '00000000-0000-0000-0000-00000000a007'
\set oth '00000000-0000-0000-0000-00000000a008'
\set ina '00000000-0000-0000-0000-00000000a009'
\set c1 '00000000-0000-0000-0000-0000000000c1'
\set c2 '00000000-0000-0000-0000-0000000000c2'
-- notes that exist before the probes (owner-written, so untouched by the trigger): one on each resident
insert into public.resident_note(id, resident_id, note_type, body, author_user_id) values
  ('11111111-0000-0000-0000-000000000040', :'c1', 'care', 'pre c1', :'ed'), ('11111111-0000-0000-0000-000000000050', :'c2', 'care', 'pre c2', :'ed');

-- ═══ A. forged author and role on a direct insert ═══
select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.resident_note(id, resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread)
  values ('11111111-0000-0000-0000-000000000001', :'c1', 'LLC-0001', 'care', 'hello', :'ed', 'executive_director', true, '[{"n":1}]', '[]');
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role)
  values ('11111111-0000-0000-0000-000000000002', :'c1', 'care', 'null author', null, null);
reset role;
select proof.rec('A', 'forged author=ed role=executive_director sent by a placement agent', 'author=pa role=placement_agent ', proof.note('11111111-0000-0000-0000-000000000001'));
select proof.rec('A', 'kept as sent: pinned, body, llc_id, attachments', 'pinned=true & body=hello & llc=LLC-0001 & att=1', proof.note('11111111-0000-0000-0000-000000000001'));
select proof.rec('A', 'author sent as null is stamped too', 'author=pa role=placement_agent ', proof.note('11111111-0000-0000-0000-000000000002'));

-- ═══ B. forged thread, deleted_at, edit_history, source_task_id, created_at (and edited_*, updated_at) ═══
select set_config('request.jwt.claim.sub', :'ed', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, deleted_at, edit_history, source_task_id, created_at, updated_at, edited_at, edited_by_user_id)
  values ('11111111-0000-0000-0000-000000000003', :'c1', 'internal', 'forged extras', :'pa', 'placement_agent',
          jsonb_build_array(jsonb_build_object('kind','reply','author_user_id', :'pa', 'body','fake')), now(), '[{"edited_by_user_id":"x"}]', gen_random_uuid(), '2001-01-01', '2001-01-02', '2001-01-03', :'pa');
reset role;
select proof.rec('B', 'thread / deleted_at / edit_history / source_task_id / created_at / updated_at / edited_* all reset',
  'author=ed role=executive_director & del=false & edited=false & ehist=0 & src=false & thread=0 & created=now & updated=now', proof.note('11111111-0000-0000-0000-000000000003'));

-- ═══ C. a note type the role may not use ═══
savepoint p;
select set_config('request.jwt.claim.sub', :'cg', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body) values ('11111111-0000-0000-0000-000000000004', :'c1', 'billing_general', 'caregiver billing');
\set err :ERROR
rollback to savepoint p;
select proof.rec('C', 'caregiver adds a billing_general note', '42501 & Your role (caregiver) cannot add billing_general notes.', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p;
select set_config('request.jwt.claim.sub', :'it', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body) values ('11111111-0000-0000-0000-000000000005', :'c1', 'care', 'it dept care');
\set err :ERROR
rollback to savepoint p;
select proof.rec('C', 'it_department adds a care note', '42501 & Your role (it_department) cannot add care notes.', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p;
select set_config('request.jwt.claim.sub', :'rl', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body) values ('11111111-0000-0000-0000-000000000006', :'c1', 'care', 'no role');
\set err :ERROR
rollback to savepoint p;
select proof.rec('C', 'a login with no functional role adds a care note', '42501 & has no role in the CRM', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
select set_config('request.jwt.claim.sub', :'cg', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body) values ('11111111-0000-0000-0000-000000000007', :'c1', 'care', 'caregiver care');
reset role;
select proof.rec('C', 'caregiver adds a care note (allowed)', 'author=cg role=caregiver type=care', proof.note('11111111-0000-0000-0000-000000000007'));

-- ═══ D. forged follow-up fields ═══
select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_by_user_id, due_date, status, snooze_count, snooze_history, manager_approval_granted,
    approval_requested, escalation_notified, completed_at, completed_by, deleted_at, cancelled_reason, created_at, updated_at)
  values ('22222222-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000040', :'c1', 'LLC-0001', :'oth', :'ed', date '2027-01-15', 'completed', 4, '[{"x":1}]', true,
    true, true, now(), :'ed', now(), 'forged', '2001-01-01', '2001-01-02');
reset role;
select proof.rec('D', 'status / snooze_count / manager_approval_granted / flags / completed_* / deleted_at / created_at reset, setter = login',
  'by=pa to=oth role=- status=open count=0 shist=0 mag=false appr=false esc=false completed=false del=false cancelled=false created=now updated=now llc=LLC-0001', proof.fu('22222222-0000-0000-0000-000000000001'));

-- ═══ E. follow-up rules ═══
savepoint p; select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000002', '11111111-0000-0000-0000-000000000040', :'c2', :'pa', date '2027-01-15');
\set err :ERROR
rollback to savepoint p;
select proof.rec('E', 'follow-up on a note of resident c1 sent with resident c2', '23514 & different resident', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p; select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000040', :'c1', :'ina', date '2027-01-15');
\set err :ERROR
rollback to savepoint p;
select proof.rec('E', 'assigned to an inactive user', '23514 & not an active user', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p; select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000004', gen_random_uuid(), :'c1', :'pa', date '2027-01-15');
\set err :ERROR
rollback to savepoint p;
select proof.rec('E', 'note_id that does not exist', '23514 & could not be found', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p; select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000005', null, :'c1', :'pa', date '2027-01-15');
\set err :ERROR
rollback to savepoint p;
select proof.rec('E', 'note_id null', '23514 & must be attached to a note', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p; select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, assigned_to_role, due_date) values ('22222222-0000-0000-0000-000000000006', '11111111-0000-0000-0000-000000000040', :'c1', :'oth', 'resident_services_coordinator', date '2027-01-15');
\set err :ERROR
rollback to savepoint p;
select proof.rec('E', 'user AND role together: the existing CHECK still refuses', '23514 & note_follow_up_single_assignee', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000007', '11111111-0000-0000-0000-000000000040', :'c1', :'oth', date '2027-01-15');
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_role, due_date) values ('22222222-0000-0000-0000-000000000008', '11111111-0000-0000-0000-000000000040', :'c1', 'resident_services_coordinator', date '2027-01-15');
reset role;
select proof.rec('E', 'assigned to ANOTHER active user works', 'by=pa to=oth role=- status=open', proof.fu('22222222-0000-0000-0000-000000000007'));
select proof.rec('E', 'assigned to a ROLE works', 'by=pa to=- role=resident_services_coordinator status=open', proof.fu('22222222-0000-0000-0000-000000000008'));

-- ═══ F. approval-task sync fired by someone who is NOT the requester ═══
insert into public.task(id, resident_id, task_type, assigned_by, assigned_to) values ('33333333-0000-0000-0000-000000000001', null, 'approval_request', :'pa', :'ed');
insert into public.task_comment(task_id, author_id, body) values ('33333333-0000-0000-0000-000000000001', :'acct', 'approver comment');
select set_config('request.jwt.claim.sub', :'acct', true); set local role authenticated;
update public.task set resident_id = :'c1' where id = '33333333-0000-0000-0000-000000000001';
reset role;
select proof.rec('F', 'sync fired by the approver: note keeps the REQUESTER, source_task_id and its thread', 'author=pa role=placement_agent type=billing_general & src=true & thread=1 & created=now',
  proof.note((select id from public.resident_note where resident_id = :'c1' and body = 'approval summary')));

-- ═══ G. the duplicate-override trigger path ═══
select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
insert into public.resident(id, first_name, last_name, llc_id, duplicate_override_reason, duplicate_override_matches, duplicate_override_by, duplicate_override_at)
  values ('00000000-0000-0000-0000-0000000000c9', 'Dup', 'Res', 'LLC-0009', 'proof override', '[{"m":1}]', :'ed', now());
reset role;
select proof.rec('G', 'override note keeps its own author (duplicate_override_by, not the caller) and no role', 'author=ed role=- type=administrative & thread=0',
  proof.note((select id from public.resident_note where resident_id = '00000000-0000-0000-0000-0000000000c9')));

-- ═══ H. no login: unchanged ═══
select set_config('request.jwt.claim.sub', '', true); set local role service_role;
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, deleted_at, created_at, source_task_id)
  values ('11111111-0000-0000-0000-000000000010', :'c1', 'billing_general', 'service role', null, 'system', '[{"x":1}]', now(), '2001-01-01', '33333333-0000-0000-0000-000000000001');
insert into public.note_follow_up(id, note_id, resident_id, assigned_by_user_id, status, snooze_count, manager_approval_granted, completed_by)
  values ('22222222-0000-0000-0000-000000000010', '11111111-0000-0000-0000-000000000040', :'c1', null, 'completed', 3, true, :'ed');
reset role;
select set_config('request.jwt.claim.sub', :'ed', true); set local role service_role;     -- service role with a sub claim present: still not 'authenticated'
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, created_at) values ('11111111-0000-0000-0000-000000000011', :'c1', 'care', 'service role sub', :'pa', 'forged', '[{"x":1}]', '2001-01-01');
reset role;
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, thread, created_at) values ('11111111-0000-0000-0000-000000000012', :'c1', 'care', 'owner', :'pa', '[{"x":1}]', '2001-01-01');
select proof.rec('H', 'service role, no login: null author, own role text, thread, deleted_at, created_at, source_task_id kept', 'author=- role=system & del=true & src=true & thread=1 & created=2001-01-01', proof.note('11111111-0000-0000-0000-000000000010'));
select proof.rec('H', 'service role follow-up: status, snooze_count, flags, completed_by kept', 'by=- to=- role=- status=completed count=3 & mag=true & completed=true', proof.fu('22222222-0000-0000-0000-000000000010'));
select proof.rec('H', 'service role WITH a login claim present: unchanged', 'author=pa role=forged & thread=1 & created=2001-01-01', proof.note('11111111-0000-0000-0000-000000000011'));
select proof.rec('H', 'owner (postgres) insert: unchanged', 'author=pa role=- & thread=1 & created=2001-01-01', proof.note('11111111-0000-0000-0000-000000000012'));

-- ═══ I. every browser insert shape from the inventory ═══
select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
-- ResidentNotesTab: note, then follow-up assigned to ANOTHER user, then to a ROLE, then the standalone one assigned to self
insert into public.resident_note(id, resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('11111111-0000-0000-0000-000000000020', :'c1', 'LLC-0001', 'billing_collections', 'tab note', :'pa', 'placement_agent', false, '[]', '[]');
insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_to_role, assigned_by_user_id, due_date, status, snooze_count, snooze_history) values ('22222222-0000-0000-0000-000000000020', '11111111-0000-0000-0000-000000000020', :'c1', 'LLC-0001', :'oth', null, :'pa', date '2027-02-01', 'open', 0, '[]');
insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_to_role, assigned_by_user_id, due_date, status, snooze_count, snooze_history) values ('22222222-0000-0000-0000-000000000021', '11111111-0000-0000-0000-000000000020', :'c1', 'LLC-0001', null, 'resident_services_coordinator', :'pa', date '2027-02-01', 'open', 0, '[]');
insert into public.note_follow_up(id, note_id, resident_id, llc_id, assigned_to_user_id, assigned_to_role, assigned_by_user_id, due_date, status, snooze_count, snooze_history) values ('22222222-0000-0000-0000-000000000022', '11111111-0000-0000-0000-000000000040', :'c1', null, :'pa', null, :'pa', date '2027-02-01', 'open', 0, '[]');
-- ResidentAlertsTab: no author at all
insert into public.resident_note(id, resident_id, note_type, body, pinned, attachments, thread) values ('11111111-0000-0000-0000-000000000021', :'c1', 'care', '[Alert Added] x', false, '[]', '[]');
-- ResidentDetail quick note (communication is mapped to internal before it is sent)
reset role;
select set_config('request.jwt.claim.sub', :'ed', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('11111111-0000-0000-0000-000000000022', :'c1', 'internal', 'quick note', :'ed', 'executive_director', false, '[]', '[]');
reset role;
select set_config('request.jwt.claim.sub', :'cg', true); set local role authenticated;    -- LimitedResidentView (care only)
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('11111111-0000-0000-0000-000000000023', :'c1', 'care', 'limited view', :'cg', 'caregiver', false, '[]', '[]');
insert into public.care_note(id, resident_id, note_type, note_text, created_by) values ('44444444-0000-0000-0000-000000000001', :'c1', 'care', 'composer text', 'Typed Name');   -- CareNoteComposer: care_note is NOT touched
reset role;
select set_config('request.jwt.claim.sub', :'ov', true); set local role authenticated;    -- OverseerResidentView (care, her own resident)
insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('11111111-0000-0000-0000-000000000024', :'c1', 'care', 'overseer view', :'ov', 'home_overseer', false, '[]', '[]');
reset role;
select set_config('request.jwt.claim.sub', :'acct', true); set local role authenticated;  -- CreditMemoDialog / InvoiceList auto-note
insert into public.resident_note(id, resident_id, llc_id, note_type, body, author_user_id, author_role, pinned, attachments, thread) values ('11111111-0000-0000-0000-000000000025', :'c1', 'LLC-0001', 'billing_general', 'Invoice #1 voided. Reason: x.', :'acct', 'accounting_manager', false, '[]', '[]');
reset role;
select proof.rec('I', 'ResidentNotesTab note', 'author=pa role=placement_agent type=billing_collections & llc=LLC-0001 & thread=0 & created=now', proof.note('11111111-0000-0000-0000-000000000020'));
select proof.rec('I', 'ResidentNotesTab follow-up to ANOTHER user', 'by=pa to=oth role=- status=open count=0 & llc=LLC-0001', proof.fu('22222222-0000-0000-0000-000000000020'));
select proof.rec('I', 'ResidentNotesTab follow-up to a ROLE', 'by=pa to=- role=resident_services_coordinator status=open', proof.fu('22222222-0000-0000-0000-000000000021'));
select proof.rec('I', 'standalone follow-up assigned to self on someone else''s note', 'by=pa to=pa role=- status=open', proof.fu('22222222-0000-0000-0000-000000000022'));
select proof.rec('I', 'ResidentAlertsTab:71 (no author sent) now has a byline', 'author=pa role=placement_agent type=care', proof.note('11111111-0000-0000-0000-000000000021'));
select proof.rec('I', 'ResidentDetail quick note', 'author=ed role=executive_director type=internal', proof.note('11111111-0000-0000-0000-000000000022'));
select proof.rec('I', 'LimitedResidentView care note', 'author=cg role=caregiver type=care', proof.note('11111111-0000-0000-0000-000000000023'));
select proof.rec('I', 'OverseerResidentView care note', 'author=ov role=home_overseer type=care', proof.note('11111111-0000-0000-0000-000000000024'));
select proof.rec('I', 'CreditMemoDialog / InvoiceList auto-note', 'author=acct role=accounting_manager type=billing_general & llc=LLC-0001', proof.note('11111111-0000-0000-0000-000000000025'));
select proof.rec('I', 'care_note (CareNoteComposer shape) is untouched: typed created_by kept', 'Typed Name', (select 'created_by=' || created_by from public.care_note where id = '44444444-0000-0000-0000-000000000001'));

-- ═══ J. overseer: the existing restrictive policies still decide ═══
savepoint p; select set_config('request.jwt.claim.sub', :'ov', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body) values ('11111111-0000-0000-0000-000000000030', :'c2', 'care', 'uncovered');
\set err :ERROR
rollback to savepoint p;
select proof.rec('J', 'overseer care note on a resident she does NOT cover (policy refuses)', '42501 & row-level security', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p; select set_config('request.jwt.claim.sub', :'ov', true); set local role authenticated;
insert into public.resident_note(id, resident_id, note_type, body) values ('11111111-0000-0000-0000-000000000031', :'c1', 'billing_general', 'overseer billing');
\set err :ERROR
rollback to savepoint p;
select proof.rec('J', 'overseer billing_general note on her own resident (refused)', '42501', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
savepoint p; select set_config('request.jwt.claim.sub', :'ov', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000030', '11111111-0000-0000-0000-000000000050', :'c2', :'ov', date '2027-01-15');
\set err :ERROR
rollback to savepoint p;
select proof.rec('J', 'overseer follow-up on a note of a resident she does not cover (she cannot see it)', '23514 & could not be found', case when :'err'='true' then :'LAST_ERROR_SQLSTATE' || ' ' || :'LAST_ERROR_MESSAGE' else 'OK (inserted)' end);
select set_config('request.jwt.claim.sub', :'ov', true); set local role authenticated;
insert into public.note_follow_up(id, note_id, resident_id, assigned_to_user_id, due_date) values ('22222222-0000-0000-0000-000000000031', '11111111-0000-0000-0000-000000000040', :'c1', :'ov', date '2027-01-15');
reset role;
select proof.rec('J', 'overseer follow-up on a note she can see works', 'by=ov to=ov role=- status=open', proof.fu('22222222-0000-0000-0000-000000000031'));

-- ═══ K. inserts issued from INSIDE another function by a signed-in login pass through unchanged ═══
select set_config('request.jwt.claim.sub', :'pa', true); set local role authenticated;
select public.zz_ins_invoker(:'c1', :'ed'); select public.zz_ins_sql(:'c1', :'ed'); select public.zz_ins_definer(:'c1', :'ed');
do $x$ begin insert into public.resident_note(id, resident_id, note_type, body, author_user_id, author_role, thread, created_at) values ('11111111-0000-0000-0000-000000000060', '00000000-0000-0000-0000-0000000000c1', 'billing_general', 'via DO', '00000000-0000-0000-0000-00000000a001', 'forged_role', '[{"x":1}]', '2001-01-01'); end $x$;
reset role;
select proof.rec('K', 'INVOKER function (runs as authenticated, one more frame)', 'author=ed role=forged_role & thread=1 & created=2001-01-01', proof.note((select id from public.resident_note where body = 'via invoker fn')));
select proof.rec('K', 'SQL function', 'author=ed role=forged_role & thread=1 & created=2001-01-01', proof.note((select id from public.resident_note where body = 'via sql fn')));
select proof.rec('K', 'DEFINER function (runs as its owner)', 'author=ed role=forged_role & thread=1 & created=2001-01-01', proof.note((select id from public.resident_note where body = 'via definer fn')));
select proof.rec('K', 'DO block', 'author=ed role=forged_role & thread=1 & created=2001-01-01', proof.note('11111111-0000-0000-0000-000000000060'));

-- ═══ M. metadata ═══
select proof.rec('M', 'exactly one stamp trigger on each of the two tables, none on care_note',
  'rn=1 fu=1 cn=0', 'rn=' || (select count(*) from pg_trigger where tgrelid = 'public.resident_note'::regclass and tgname = 'trg_resident_note_stamp_insert' and not tgisinternal)
  || ' fu=' || (select count(*) from pg_trigger where tgrelid = 'public.note_follow_up'::regclass and tgname = 'trg_note_follow_up_stamp_insert' and not tgisinternal)
  || ' cn=' || (select count(*) from pg_trigger where tgrelid = 'public.care_note'::regclass and not tgisinternal));
select proof.rec('M', 'trigger functions are SECURITY INVOKER; the bridge is SECURITY DEFINER with a fixed search_path',
  'rn_invoker=true fu_invoker=true bridge_definer=true bridge_path=true', 'rn_invoker=' || (select not prosecdef from pg_proc where oid = to_regprocedure('public.resident_note_stamp_insert()'))
  || ' fu_invoker=' || (select not prosecdef from pg_proc where oid = to_regprocedure('public.note_follow_up_stamp_insert()'))
  || ' bridge_definer=' || (select prosecdef from pg_proc where oid = to_regprocedure('public.note_insert_author_role(text)'))
  || ' bridge_path=' || (select coalesce(proconfig::text like '%search_path=public, pg_temp%', false) from pg_proc where oid = to_regprocedure('public.note_insert_author_role(text)')));
select proof.rec('M', 'bridge: authenticated yes; anon and PUBLIC no. Trigger functions: no client role. note_actor_role / note_type_allowed still not client-callable',
  'bridge_auth=true bridge_anon=false bridge_public=false rn_auth=false fu_auth=false rn_anon=false actor_auth=false allowed_auth=false',
  'bridge_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.note_insert_author_role(text)'), 'execute'), false)
  || ' bridge_anon=' || coalesce(has_function_privilege('anon', to_regprocedure('public.note_insert_author_role(text)'), 'execute'), false)
  || ' bridge_public=' || coalesce((select bool_or(a.grantee = 0) from pg_proc p, aclexplode(p.proacl) a where p.oid = to_regprocedure('public.note_insert_author_role(text)')), false)
  || ' rn_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.resident_note_stamp_insert()'), 'execute'), false)
  || ' fu_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.note_follow_up_stamp_insert()'), 'execute'), false)
  || ' rn_anon=' || coalesce(has_function_privilege('anon', to_regprocedure('public.resident_note_stamp_insert()'), 'execute'), false)
  || ' actor_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.note_actor_role()'), 'execute'), false)
  || ' allowed_auth=' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.note_type_allowed(text, text)'), 'execute'), false));
select proof.rec('M', 'INSERT policies unchanged (still true); no UPDATE grant for authenticated',
  'ins_policies=3 update_grant=false', 'ins_policies=' || (select count(*) from pg_policy where polrelid in ('public.resident_note'::regclass, 'public.note_follow_up'::regclass, 'public.care_note'::regclass) and polcmd = 'a' and polpermissive)
  || ' update_grant=' || has_table_privilege('authenticated', 'public.resident_note', 'update'));
\o
select sec || ' | ' || lbl || ' | expected: ' || exp || ' | got: ' || got || ' | ' || case when ok then 'PASS' else 'FAIL' end from proof.res order by n;
select 'TOTAL=' || count(*) || ' PASS=' || count(*) filter (where ok) || ' FAIL=' || count(*) filter (where not ok) from proof.res;
rollback;

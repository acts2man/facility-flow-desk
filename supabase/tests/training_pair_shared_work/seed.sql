-- L = trainer, G = trainee, O = the overseer L covers, S = stranger overseer, X = executive, C = caregiver
create table t(k text primary key, v uuid);
grant select on t to anon, authenticated;
insert into t values ('L','ee98cddc-9d87-403a-8aca-85ce4a9064f1'),('G','3fa5d505-63a7-4c2c-ae5f-c96203e64955'),('O','f199d425-f599-4d17-94d6-2a50f7bea652'),
 ('S','00000000-0000-0000-0000-0000000000a4'),('X','00000000-0000-0000-0000-0000000000a5'),('C','00000000-0000-0000-0000-0000000000a6'),
 ('cover','1e7073f0-4f62-4202-bdb6-82c546375beb'),('ocover','21b028df-2974-46e1-b002-8d56663f67a0');
create function id(text) returns uuid language sql stable as $$ select v from t where k = $1 $$;
insert into user_profile(id,email,first_name,last_name,role) select v, lower(k)||'@example.test', case k when 'L' then 'Lena' when 'G' then 'Gia' else k end, 'Test', case when k='X' then 'admin' else 'staff' end from t where length(k)=1;
insert into functional_assignment(user_email, assigned_role) select lower(k)||'@example.test', case k when 'X' then 'executive_director' when 'C' then 'caregiver' else 'home_overseer' end from t where length(k)=1;
insert into facility(name,home_number) select 'Home '||n, n::text from unnest(array[9,12,13,17,7,3]) n;
create function home(int) returns uuid language sql stable security definer as $$ select id from facility where home_number = $1::text $$;
insert into user_facility_access(user_id,user_email,facility_id) select id('L'),'l@example.test',home(n) from unnest(array[9,12,13,17]) n union all select id('O'),'o@example.test',home(7) union all select id('S'),'s@example.test',home(3);
insert into overseer_cover(id,covered_user_id,covering_user_id,starts_on,ends_on,note,created_by) values
 (id('cover'), id('L'), id('G'), overseer__today()-1, overseer__today()+28, 'Training pair', id('X')),
 (id('ocover'), id('O'), id('L'), overseer__today()-3, overseer__today()+88, null, id('X'));
insert into user_coverage(covered_user_id,covering_user_id,starts_on,ends_on) values (id('L'),id('G'),overseer__today()-1,overseer__today()+28),(id('O'),id('L'),overseer__today()-3,overseer__today()+88);
update overseer_cover c set user_coverage_id = u.id from user_coverage u where u.covered_user_id=c.covered_user_id and u.covering_user_id=c.covering_user_id;
insert into walkthrough_item(code,label,category,sort) values ('A1','Sink','maintenance',1),('A2','Floor','health_safety',2);
insert into scorecard_item(code,scorecard) values ('F1','facility'),('F2','facility');
insert into mar_check_item(code,sort,question_text) values ('M1',1,'ok?');
insert into resident(id,first_name,last_name) values ('00000000-0000-0000-0000-0000000000e1','R','One');
insert into room(id,facility_id,room_number) values ('00000000-0000-0000-0000-0000000000e2',home(9),'1'); insert into bed(id,room_id) values ('00000000-0000-0000-0000-0000000000e3','00000000-0000-0000-0000-0000000000e2');
insert into assignment(resident_id,bed_id,start_date) values ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000e3','2026-01-01');
update overseer_rule set value = jsonb_set(value,'{window_start_weekday}','1') where key = 'rhythm.mar_check';   -- so the proof runs on any weekday
insert into overseer_portal_settings values ('portal_open','true'),('portal_opens_on','2026-12-07'),('maintenance_proof_enabled','true') on conflict do nothing;
alter table task enable row level security; grant select, insert, update on task to authenticated;
create policy s on task for select to authenticated using (can_see_task(assigned_to,assigned_by,reviewer_id,requested_approver_id,escalated_to));
create policy u on task for update to authenticated using (can_see_task(assigned_to,assigned_by,reviewer_id,requested_approver_id,escalated_to)) with check (true);
create trigger trg_task_walkthrough_item_guard before insert or update or delete on task for each row execute function task_walkthrough_item_guard();
create trigger trg_task_mar_check_item_guard before insert or update or delete on task for each row execute function task_mar_check_item_guard();
create trigger trg_task_due_date_guard before update of due_date, original_due_date, assigned_to on task for each row execute function task_due_date_guard();
-- runs one statement as a signed-in person (or anon when k = 'anon'); returns its first value, '<n> rows', or 'ERR <state> <text>'
create function run(k text, q text) returns text language plpgsql as $$
declare r text; n int;
begin
  perform set_config('request.jwt.claim.sub', coalesce((select v::text from t where t.k = run.k), ''), true);
  execute 'set local role ' || case when k = 'anon' then 'anon' else 'authenticated' end;
  begin
    if q ~* '^\s*update|^\s*insert' then execute q; get diagnostics n = row_count; r := n || ' rows'; else execute q into r; end if;
  exception when others then r := 'ERR ' || sqlstate || ' ' || sqlerrm; end;
  execute 'reset role'; perform set_config('request.jwt.claim.sub', '', true); return r;
end $$;
create function chk(name text, got text, want text) returns text language sql as $$
  select case when coalesce(got,'<null>') ~ want then 'PASS ' || name else 'FAIL ' || name || ' :: got ' || coalesce(got,'<null>') || ' :: want ' || want end $$;
create function tk(title text) returns uuid language sql stable security definer as $$ select id from task where task.title = tk.title $$;
create function mon() returns date language sql stable as $$ select overseer__week_start(overseer__today()) $$;
insert into task(title,task_type,assigned_to,assigned_by,reviewer_id,facility_id) values
 ('L9','walkthrough_item',id('L'),id('L'),id('L'),home(9)), ('L9mar','mar_check_item',id('L'),id('L'),id('L'),home(9)), ('L9fix','walkthrough_item',id('L'),id('L'),id('L'),home(9)),
 ('G9','walkthrough_item',id('G'),id('G'),id('G'),home(9)), ('G9mar','mar_check_item',id('G'),id('G'),id('G'),home(9)), ('G9fix','walkthrough_item',id('G'),id('G'),id('G'),home(9)),
 ('O7','walkthrough_item',id('O'),id('O'),id('O'),home(7)), ('L7','walkthrough_item',id('L'),id('L'),id('L'),home(7)), ('L9plain','task',id('L'),id('X'),id('L'),home(9));
-- two repairs (proof photos needed)
insert into walkthrough(id,facility_id,overseer_id,client_key,walkthrough_date,week_start,status) values
 ('00000000-0000-0000-0000-0000000000f1',home(9),id('L'),gen_random_uuid(),mon()-7,mon()-7,'submitted'),('00000000-0000-0000-0000-0000000000f2',home(9),id('G'),gen_random_uuid(),mon()-7,mon()-7,'submitted');
insert into walkthrough_answer(walkthrough_id,item_id,status,task_id) select '00000000-0000-0000-0000-0000000000f1', id, 'not_met', tk('L9fix') from walkthrough_item where code='A1';
insert into walkthrough_answer(walkthrough_id,item_id,status,task_id) select '00000000-0000-0000-0000-0000000000f2', id, 'not_met', tk('G9fix') from walkthrough_item where code='A1';

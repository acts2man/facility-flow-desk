select chk('the switch is on for the one window', (select string_agg(id::text,',') from overseer_cover where shared_work), '^1e7073f0-4f62-4202-bdb6-82c546375beb$');
select chk('applying twice gives the trainer one reverse row', (select count(*)::text from user_coverage where covered_user_id=id('G') and covering_user_id=id('L')), '^1$');
select chk('the other cover window is untouched', (select shared_work::text||coalesce(reverse_user_coverage_id::text,'') from overseer_cover where id=id('ocover')), '^false$');
select chk('no reverse row for the covered overseer', (select count(*)::text from user_coverage where covering_user_id=id('O')), '^0$');

-- tasks
create function f(t text) returns text language sql as $$ select 'update task set status=''approved'' where id=tk(''' || t || ''')' $$;
select chk('trainee still cannot move the due date (walkthrough task)', run('G','update task set due_date=due_date+5 where id=tk(''L9'')'), 'ERR 42501 The owner');
select chk('trainee cannot hand the task to herself', run('G','update task set assigned_to=id(''G'') where id=tk(''L9'')'), 'ERR 42501');
select chk('trainee cannot move a plain task''s due date', run('G','update task set due_date=due_date+5 where id=tk(''L9plain'')'), 'ERR 42501 You cannot change the due date');
select chk('trainee cannot hand off a plain task', run('G','update task set assigned_to=id(''G'') where id=tk(''L9plain'')'), 'ERR 42501 You cannot hand');
select chk('trainee cannot cancel it', run('G','update task set status=''cancelled'' where id=tk(''L9'')'), 'ERR 42501 Only leadership');
select chk('trainee finishes the trainer''s task', run('G',f('L9')), '^1 rows');
select chk('trainee finishes the trainer''s MAR task', run('G',f('L9mar')), '^1 rows');
select chk('trainee finishes the trainer''s plain task', run('G',f('L9plain')), '^1 rows');
select chk('trainer finishes the trainee''s task', run('L',f('G9')), '^1 rows');
select chk('trainer finishes the trainee''s MAR task', run('L',f('G9mar')), '^1 rows');
select chk('a trainer task at a home outside the pair is refused', run('G',f('L7')), 'ERR 42501 You can see');
select chk('the trainer''s other cover pair works as before (refused)', run('L',f('O7')), 'ERR 42501 You can see');
select chk('a stranger sees nothing', run('S',f('L9fix')), '^0 rows');
select chk('a repair still needs proof photos', run('G',f('L9fix')), 'ERR 42501 Add proof');
insert into storage.objects(name,bucket_id,owner_id) select tk('L9fix')||'/00000000-0000-4000-8000-000000000001.jpg','walkthrough-photos',id('G')::text union all select tk('G9fix')||'/00000000-0000-4000-8000-000000000002.jpg','walkthrough-photos',id('L')::text;
select chk('trainee adds proof to the trainer''s repair', run('G','select maintenance_proof_add(tk(''L9fix''), tk(''L9fix'')||''/00000000-0000-4000-8000-000000000001.jpg'')'), '"ok": true');
select chk('trainee submits it', run('G','select maintenance_proof_submit(tk(''L9fix''))'), '"ok": true');
select chk('the record names the trainee, not the trainer', (select string_agg(actor_id::text,',') from task_event where task_id=tk('L9fix')), '^3fa5d505');
select chk('trainer adds proof to the trainee''s repair', run('L','select maintenance_proof_add(tk(''G9fix''), tk(''G9fix'')||''/00000000-0000-4000-8000-000000000002.jpg'')'), '"ok": true');
select chk('trainer submits it', run('L','select maintenance_proof_submit(tk(''G9fix''))'), '"ok": true');
select chk('stranger cannot read the proof', run('S','select maintenance_proof_status(tk(''G9fix''))'), 'ERR 42501');

-- walkthrough: trainee starts, trainer steps in, trainee takes it back
select chk('trainee starts home 9', run('G','select walkthrough_start(home(9), overseer__today(), gen_random_uuid())'), '"ok": true');
create view w9 as select * from walkthrough where facility_id=home(9) and week_start=mon() and status<>'cancelled';
grant select on w9 to authenticated;
create function ans(i text, s text, n text) returns text language sql security definer as $$ select format('select walkthrough_save_answers(%L, jsonb_build_array(jsonb_build_object(''item_id'',%L,''status'',%L,''note'',%L)))', (select id from w9 order by created_at limit 1), (select id from walkthrough_item where code=i), s, n) $$;
select chk('trainee answers', run('G',ans('A1','met','by trainee')), '"ok": true');
select chk('trainer watches it', run('L','select walkthrough_training_view(id(''G''))'), 'by trainee');
select chk('trainee watches the trainer', run('G','select walkthrough_training_view(id(''L''))'), '"ok": true');
select chk('stranger cannot watch', run('S','select walkthrough_training_view(id(''G''))'), 'ERR 42501');
select chk('trainer does not see the covered overseer that way', run('L','select walkthrough_training_view(id(''O''))'), 'ERR 42501');
select chk('trainer cannot save while it is the trainee''s', run('L',ans('A2','met','x')), 'ERR 42501');
select chk('trainer sees it in the list', run('L','select overseer_pair_forms()'), 'walkthrough.*Gia|Gia.*walkthrough');
select chk('the trainee''s own list does not show her own', run('G','select jsonb_array_length(overseer_pair_forms()->''forms'')::text'), '^0$');
select chk('stranger''s list is empty', run('S','select jsonb_array_length(overseer_pair_forms()->''forms'')::text'), '^0$');
select chk('caregiver refused', run('C','select overseer_pair_forms()'), 'ERR 42501');
select chk('anon refused (list)', run('anon','select overseer_pair_forms()'), 'ERR 42501');
create function take(k text, i uuid) returns text language sql as $$ select format('select overseer_form_take_over(%L,%L)', k, i) $$;
select chk('anon refused (take over)', run('anon',take('walkthrough',(select id from w9))), 'ERR 42501');
select chk('stranger cannot take it', run('S',take('walkthrough',(select id from w9))), 'ERR 42501');
select chk('wrong kind refused', run('L',take('scorecard',(select id from w9))), 'ERR 42501');
select chk('trainer opens the page by accident (empty draft)', run('L','select walkthrough_start(home(9), overseer__today(), gen_random_uuid())'), '"ok": true');
select chk('trainer takes it over', run('L',take('walkthrough',(select id from w9 where overseer_id=id('G')))), '"ok": true');
select chk('the empty draft was set aside, one walkthrough left', (select count(*)||' '||max(overseer_id::text) from w9), '^1 ee98');
select chk('the handoff kept who answered what', (select answers->0->>'note' from overseer_form_handoff), 'by trainee');
select chk('trainee''s late save is refused, nothing overwritten', run('G',ans('A1','not_met','stale')), 'ERR 42501');
select chk('trainer adds her answer', run('L',ans('A2','met','by trainer')), '"ok": true');
select chk('both answers are there', (select string_agg(note,',' order by note) from walkthrough_answer where walkthrough_id=(select id from w9)), '^by trainee,by trainer$');
select chk('trainee cannot start a second one', run('G','select walkthrough_start(home(9), overseer__today(), gen_random_uuid())'), 'ERR P0001 Lena took this one over');
select chk('last handoff: owner sees it', run('L','select overseer_form_last_handoff('''||(select id from w9)||''')'), '^20');
select chk('last handoff: the other does not', run('G','select overseer_form_last_handoff('''||(select id from w9)||''')'), '<null>');
select chk('trainee takes it back', run('G',take('walkthrough',(select id from w9))), '"ok": true');
select chk('pressing it again is harmless', run('G',take('walkthrough',(select id from w9))), 'already_yours');
update walkthrough set arrival_at=now()-interval '1 hour', departure_at=now() where id=(select id from w9);
select chk('trainee submits the shared walkthrough', run('G','select walkthrough_submit('''||(select id from w9)||''')'), '"ok": true');
select chk('a finished one cannot be taken', run('L',take('walkthrough',(select id from w9))), 'not_draft');
-- a started one of her own is never thrown away
select chk('trainee starts home 12', run('G','select walkthrough_start(home(12), overseer__today(), gen_random_uuid())'), '"ok": true');
select chk('trainer starts home 12 too', run('L','select walkthrough_start(home(12), overseer__today(), gen_random_uuid())'), '"ok": true');
update walkthrough set arrival_at=now() where facility_id=home(12) and overseer_id=id('L');
select chk('trainer''s own started walkthrough blocks the take-over', run('L',take('walkthrough',(select id from walkthrough where facility_id=home(12) and overseer_id=id('G')))), 'have_own');
-- trainer's draft at the home she covers stays hers
select chk('trainer starts the covered home 7', run('L','select walkthrough_start(home(7), overseer__today(), gen_random_uuid())'), '"ok": true');
select chk('trainee cannot take a form at home 7', run('G',take('walkthrough',(select id from walkthrough where facility_id=home(7)))), 'ERR 42501');
select chk('the trainee already watched the trainer at every home; that has not changed', run('G','select (walkthrough_training_view(id(''L''))::text like ''%''||home(7)||''%'')::text'), '^true$');
-- old week, practice
insert into walkthrough(facility_id,overseer_id,client_key,walkthrough_date,week_start) values (home(13),id('G'),gen_random_uuid(),mon()-7,mon()-7);
insert into walkthrough(facility_id,is_practice,overseer_id,client_key,walkthrough_date,week_start) values (null,true,id('G'),gen_random_uuid(),mon(),mon());
select chk('last week''s walkthrough cannot be taken', run('L',take('walkthrough',(select id from walkthrough where facility_id=home(13)))), 'old_week');
select chk('a practice walkthrough cannot be taken', run('L',take('walkthrough',(select id from walkthrough where is_practice))), 'ERR 42501');

-- MAR check, the other direction
select chk('trainer starts a MAR check', run('L','select mar_check_start(home(9), mon(), gen_random_uuid())'), '"ok": true');
update mar_check_resident set status='met', note='by trainer' where mar_check_id=(select id from mar_check);
select chk('trainee takes it over', run('G',take('mar_check',(select id from mar_check))), '"ok": true');
select chk('trainer cannot save it any more', run('L','select mar_check_save('''||(select id from mar_check)||''',''[]'')'), 'ERR 42501');
select chk('trainee can', run('G','select mar_check_save('''||(select id from mar_check)||''',''[]'')'), '"ok": true');
select chk('trainer cannot start a second', run('L','select mar_check_start(home(9), mon(), gen_random_uuid())'), 'ERR P0001 Gia took this one over');
select chk('the trainer''s answer is still there', (select note from mar_check_resident), 'by trainer');

-- scorecard
select chk('trainee starts a scorecard', run('G','select scorecard_start(home(9),''facility'',mon(),gen_random_uuid())'), '"ok": true');
select chk('trainee rates', run('G','select scorecard_save('''||(select id from scorecard)||''',''[{"item_code":"F1","status":"met","rating":9}]'')'), '"ok": true');
select chk('trainer takes it over', run('L',take('scorecard',(select id from scorecard))), '"ok": true');
select chk('trainer rates the rest', run('L','select scorecard_save('''||(select id from scorecard)||''',''[{"item_code":"F2","status":"met","rating":8}]'')'), '"ok": true');
select chk('trainee''s save is refused', run('G','select scorecard_save('''||(select id from scorecard)||''',''[{"item_code":"F1","rating":1}]'')'), 'ERR 42501');
select chk('both ratings are there', (select string_agg(rating::text,',' order by item_code) from scorecard_answer where rating is not null), '^9,8$');

-- one responsible overseer per home: what hands out duties has not changed
select chk('duty homes: trainee has none', (select count(*)::text from overseer__duty_homes(id('G'))), '^0$');
select chk('duty homes: trainer has her four', (select count(*)::text from overseer__duty_homes(id('L'))), '^4$');

-- who may look at the record, and the switch
select chk('handoff record: no reading', run('L','select count(*) from overseer_form_handoff'), 'ERR 42501');
select chk('handoff record: no writing', run('L','insert into overseer_form_handoff(kind) values (''walkthrough'')'), 'ERR 42501');
create function sh(w text, o boolean, d boolean) returns text language sql as $$ select format('select overseer_cover_set_shared(id(%L),%L,%L)', w, o, d) $$;
select chk('trainer cannot turn it off', run('L',sh('cover',false,false)), 'ERR 42501 Only an executive');
select chk('anon cannot', run('anon',sh('cover',false,false)), 'ERR 42501');
select chk('a vacation cover can never share', run('X',sh('ocover',true,false)), 'Only a training pair');
select chk('dry run', run('X',sh('cover',false,true)), 'dry_run": true');
select chk('dry run changed nothing', (select shared_work::text from overseer_cover where id=id('cover')), 'true');
select chk('an executive turns it off', run('X',sh('cover',false,false)), '"ok": true');
update task set status='pending' where title in ('L9','G9');
select chk('off: trainee refused again', run('G',f('L9')), 'ERR 42501');
select chk('off: trainer no longer sees the trainee''s task', run('L',f('G9')), '^0 rows');
select chk('off: nothing to take over', run('L','select jsonb_array_length(overseer_pair_forms()->''forms'')::text'), '^0$');
select chk('off: the trainee still has her own walkthrough', run('G','select walkthrough_start(home(12), overseer__today(), gen_random_uuid())'), '"ok": true');
select chk('on again', run('X',sh('cover',true,false)), '"ok": true');
select chk('on: works again', run('L',f('G9')), '^1 rows');
-- the window runs out
update overseer_cover set starts_on=overseer__today()-9, ends_on=overseer__today()-1 where id=id('cover');
select chk('window over: trainee refused', run('G',f('L9')), 'ERR 42501');
select chk('window over: no take-over', run('L',take('scorecard',(select id from scorecard))), 'already_yours');
select chk('window over: trainee cannot take it', run('G',take('scorecard',(select id from scorecard))), 'ERR 42501');
update overseer_cover set ends_on=overseer__today()+9 where id=id('cover');
select chk('an executive ends the window', run('X','select overseer_cover_end(id(''cover''),false)'), '"ok": true');
select chk('ended: both task rows ended', (select count(*)::text from user_coverage where ends_on>=overseer__today() and id(('G')) in (covered_user_id,covering_user_id)), '^0$');
select chk('ended: trainee has nothing left', run('G',f('L9')), '^0 rows');
select chk('the other cover window never moved', (select count(*)::text from user_coverage where covered_user_id=id('O') and ends_on=overseer__today()+88), '^1$');
insert into walkthrough(facility_id,overseer_id,client_key,walkthrough_date,week_start) values (home(17),id('L'),gen_random_uuid(),overseer__today(),mon());
select chk('ended: a new walkthrough cannot be taken', run('G',take('walkthrough',(select id from walkthrough where facility_id=home(17)))), 'ERR 42501');
select chk('ended: nobody can share an ended window again', run('X',sh('cover',false,false)), 'already ended');

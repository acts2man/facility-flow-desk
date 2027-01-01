-- the two in-place edits already on live (20261212191000, 20261215070000, 20261215234000)
do $$ begin
  execute replace(pg_get_functiondef('overseer_today(uuid)'::regprocedure), 'f.id in (select public.overseer__my_homes())', 'f.id in (select public.overseer__work_homes())');
  execute replace(pg_get_functiondef('overseer_tuesday_ranking()'::regprocedure), 'overseer__my_homes()', 'overseer__current_homes()');
end $$;
alter function overseer_tuesday_ranking() set search_path = public, pg_temp;
revoke all on function overseer_today(uuid), overseer_tuesday_ranking() from public; grant execute on function overseer_today(uuid), overseer_tuesday_ranking() to authenticated, service_role;  -- as on live
select chk('overseer_today starts as live''s body', (select md5(prosrc) from pg_proc where proname='overseer_today'), '^90005702c961497a1c7c265d6929d422$');
select chk('overseer_tuesday_ranking starts as live''s body', (select md5(prosrc) from pg_proc where proname='overseer_tuesday_ranking'), '^812c397130cd2cc35df282aad663cd79$');
-- one home's status on a person's Today list; where a home sits in the ranking
create function tod(k text, h int) returns text language sql as $$ select run(k, format('select h->''walkthrough''->>''status'' from jsonb_array_elements(overseer_today()->''homes'') h where h->>''home_number''=%L', h::text)) $$;
create function rk(k text, h int) returns text language sql as $$ select run(k, format('select case when exists (select 1 from jsonb_array_elements(r->''tuesday''->''needed'') e where e->>''home_number''=%1$L) then ''needed'' when exists (select 1 from jsonb_array_elements((r->''tuesday''->''priority'')||(r->''wednesday'')) e where e->>''home_number''=%1$L) then ''ranked'' else ''absent'' end from (select overseer_tuesday_ranking() r) q', h::text)) $$;
-- this week: G submitted 9, L submitted 12 (and has nothing at 9), G drafted 13, G submitted 17 while L has an empty draft there;
-- O submitted 7 (L covers it, not shared)
insert into walkthrough(id,facility_id,overseer_id,client_key,walkthrough_date,week_start,status,submitted_at) values
 ('00000000-0000-0000-0000-000000000b09',home(9),id('G'),gen_random_uuid(),mon(),mon(),'submitted',now()),
 (gen_random_uuid(),home(12),id('L'),gen_random_uuid(),mon(),mon(),'submitted',now()),
 (gen_random_uuid(),home(13),id('G'),gen_random_uuid(),mon(),mon(),'draft',null),
 (gen_random_uuid(),home(17),id('G'),gen_random_uuid(),mon(),mon(),'submitted',now()),
 ('00000000-0000-0000-0000-000000000b17',home(17),id('L'),gen_random_uuid(),mon(),mon(),'draft',null),
 (gen_random_uuid(),home(7),id('O'),gen_random_uuid(),mon(),mon(),'submitted',now());
insert into walkthrough_answer(walkthrough_id,item_id,status) select '00000000-0000-0000-0000-000000000b09', id, 'not_met' from walkthrough_item where code='A1';

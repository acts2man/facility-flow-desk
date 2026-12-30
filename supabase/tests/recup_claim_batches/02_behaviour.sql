-- Behaviour checks. Every check prints a row | PASS | or | FAIL |; the summary is the FAIL count.
create temp table r (n serial, name text, ok boolean);
grant all on r to authenticated; grant usage on sequence r_n_seq to authenticated;
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns void language sql as $$ insert into r (name, ok) values (p_name, coalesce(p_ok, false)) $$;
-- people and stays (dates relative to today, Pacific)
do $$ declare t date := (now() at time zone 'America/Los_Angeles')::date; begin
  insert into public.lead values ('10000000-0000-0000-0000-000000000001','Pat','Sample','1958-03-04','female','90000001A',null),
                                 ('10000000-0000-0000-0000-000000000002','Lee','Nodx','1960-01-01','male','90000002B',null),
                                 ('10000000-0000-0000-0000-000000000003','Kim','Noid','1961-01-01','female',null,null),
                                 ('10000000-0000-0000-0000-000000000004','Ann','Otherpayer','1950-01-01','female','90000004D',null);
  insert into public.recup_track values ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001', t - 20, t - 2),
                                        ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002', t - 5, null),
                                        ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003', t - 5, null),
                                        ('20000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000004', t - 5, null);
  -- Pat: approved t-20..t-11 with number, pending t-10..t-1
  insert into public.recup_authorization (track_id,status,start_date,end_date,auth_number) values
    ('20000000-0000-0000-0000-000000000001','approved', t-20, t-11, 'A-1'),
    ('20000000-0000-0000-0000-000000000001','pending', t-10, t-1, null),
    ('20000000-0000-0000-0000-000000000002','approved', t-5, t+30, 'A-2'),
    ('20000000-0000-0000-0000-000000000003','approved', t-5, t+30, ''),
    ('20000000-0000-0000-0000-000000000004','approved', t-5, t+30, 'A-4');
end $$;
grant select, insert, update, delete on public.lead, public.recup_track, public.recup_authorization to authenticated;

set role authenticated;
-- a caregiver is refused
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
do $$ begin perform public.recup_claim_preview(current_date - 30, current_date); perform pg_temp.chk('caregiver refused', false);
exception when insufficient_privilege then perform pg_temp.chk('caregiver refused preview', true); end $$;
do $$ begin perform 1 from public.recup_claim_batch; perform pg_temp.chk('no direct table read', false);
exception when insufficient_privilege then perform pg_temp.chk('no direct read of recup_claim_batch', true); end $$;
-- accountant
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.chk('switch ships off: create refused', (public.recup_claim_batch_create(current_date - 30, current_date, false)->>'ok') = 'false');
do $$ begin perform public.recup_claim_setting_save('enabled', 'true'); perform pg_temp.chk('accountant cannot change settings', false);
exception when insufficient_privilege then perform pg_temp.chk('accountant cannot change settings', true); end $$;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select public.recup_claim_setting_save('enabled', 'true');
do $$ begin perform public.recup_claim_setting_save('usage', 'P'); perform pg_temp.chk('P refused while settings missing', false);
exception when others then perform pg_temp.chk('P refused while settings missing', sqlerrm like 'Fill in every required setting%'); end $$;
do $$ begin perform public.recup_claim_setting_save('billing_npi', '123'); perform pg_temp.chk('bad NPI refused', false);
exception when others then perform pg_temp.chk('bad NPI refused', true); end $$;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.recup_claim_member_save('20000000-0000-0000-0000-000000000001', array['z59.01', 'I10']);
select public.recup_claim_member_save('20000000-0000-0000-0000-000000000003', array['R69']);
do $$ begin perform public.recup_claim_member_save('20000000-0000-0000-0000-000000000001', array['hello']); perform pg_temp.chk('bad dx refused', false);
exception when others then perform pg_temp.chk('bad dx refused', true); end $$;

do $$ declare p jsonb := public.recup_claim_preview(current_date - 30, current_date); m jsonb; begin
  select x into m from jsonb_array_elements(p->'members') x where x->>'name' = 'Pat Sample';
  perform pg_temp.chk('Pat: 10 approved days ready', (m->>'ready_days')::int = 10);
  perform pg_temp.chk('Pat: pending days blocked', exists (select 1 from jsonb_array_elements(m->'blocked') b where b->>'reason' = 'Authorization still pending'));
  perform pg_temp.chk('Pat: discharge day not billed', exists (select 1 from jsonb_array_elements(m->'blocked') b where b->>'reason' = 'Discharge day (not billed)'));
  perform pg_temp.chk('Pat: days after discharge not listed', (m->>'ready_days')::int + jsonb_array_length(m->'blocked') = 19);
  select x into m from jsonb_array_elements(p->'members') x where x->>'name' = 'Lee Nodx';
  perform pg_temp.chk('Lee: no diagnosis blocks every day', (m->>'ready_days')::int = 0 and (m->'blocked'->0->>'reason') = 'Diagnosis code missing');
  perform pg_temp.chk('Lee: future days not listed', jsonb_array_length(m->'blocked') = 6);
  select x into m from jsonb_array_elements(p->'members') x where x->>'name' = 'Kim Noid';
  perform pg_temp.chk('lead whose payer is no longer Recup is not billed', not exists (select 1 from jsonb_array_elements(p->'members') x where x->>'name' like 'Ann%'));
  perform pg_temp.chk('Kim: blank auth number blocks', (m->'blocked'->0->>'reason') = 'Authorization number missing');
end $$;

do $$ declare d jsonb := public.recup_claim_batch_create(current_date - 30, current_date, true); begin
  perform pg_temp.chk('dry run: 10 lines, 2133.70', (d->>'line_count')::int = 10 and (d->>'total_amount')::numeric = 2133.70);
end $$;
reset role;
select pg_temp.chk('dry run wrote nothing', not exists (select 1 from public.recup_claim_batch));
select pg_temp.chk('preview logged', exists (select 1 from public.recup_claim_access_log where action = 'preview'));
set role authenticated;
create temp table bid (id uuid); grant all on bid to authenticated;
insert into bid select (public.recup_claim_batch_create(current_date - 30, current_date, false)->>'batch_id')::uuid;
select pg_temp.chk('second batch of same days refused: nothing left', (public.recup_claim_batch_create(current_date - 30, current_date, false)->>'ok') = 'false');
do $$ declare p jsonb := public.recup_claim_preview(current_date - 30, current_date); m jsonb; begin
  select x into m from jsonb_array_elements(p->'members') x where x->>'name' = 'Pat Sample';
  perform pg_temp.chk('days now show already on batch', (m->>'ready_days')::int = 0
    and exists (select 1 from jsonb_array_elements(m->'blocked') b where b->>'reason' like 'Already on batch #%'));
end $$;
select pg_temp.chk('export refused before review', (public.recup_claim_batch_export((select id from bid))->>'ok') = 'false');
select pg_temp.chk('builder cannot review own batch', (public.recup_claim_batch_review((select id from bid))->>'ok') = 'false');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000d';
select pg_temp.chk('office manager reviews', (public.recup_claim_batch_review((select id from bid))->>'ok') = 'true');
select public.recup_claim_member_save('20000000-0000-0000-0000-000000000001', array['R69']);
do $$ declare e1 jsonb := public.recup_claim_batch_export((select id from bid)); e2 jsonb := public.recup_claim_batch_export((select id from bid)); begin
  perform pg_temp.chk('file uses the codes the reviewer saw, not a later edit', e1->'claims'->0->'diagnosis_codes' = '["Z5901","I10"]'::jsonb);
  perform pg_temp.chk('export does not mark downloaded by itself', e1->'batch'->>'status' = 'reviewed');
  perform pg_temp.chk('re-download keeps the file time', (e1->'batch'->>'file_created_at') = (e2->'batch'->>'file_created_at'));
  perform pg_temp.chk('export gives 1 claim, 10 lines, TEST', jsonb_array_length(e1->'claims') = 1
    and jsonb_array_length(e1->'claims'->0->'lines') = 10 and e1->'batch'->>'usage' = 'T');
  perform pg_temp.chk('re-download keeps the control number', (e1->'batch'->>'interchange_control') = (e2->'batch'->>'interchange_control'));
  perform pg_temp.chk('member id in export', e1->'claims'->0->>'member_id' = '90000001A');
end $$;
select pg_temp.chk('marked downloaded after the check', (public.recup_claim_batch_mark_downloaded((select id from bid))->>'ok') = 'true');
select pg_temp.chk('accountant cannot void a downloaded file', (public.recup_claim_batch_void((select id from bid), 'Availity rejected the test file')->>'ok') = 'false');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.chk('exec must say it was rejected', (public.recup_claim_batch_void((select id from bid), 'changed my mind about it')->>'ok') = 'false');
select pg_temp.chk('batch detail opens', (public.recup_claim_batch_get((select id from bid))->>'ok') = 'true');
select pg_temp.chk('void needs a reason', (public.recup_claim_batch_void((select id from bid), 'short')->>'ok') = 'false');
select pg_temp.chk('void works', (public.recup_claim_batch_void((select id from bid), 'Availity rejected the test file')->>'ok') = 'true');
select pg_temp.chk('void frees the days', (public.recup_claim_batch_create(current_date - 30, current_date, true)->>'line_count')::int = 10);
reset role;
do $$ begin update public.recup_claim_access_log set action = 'view'; perform pg_temp.chk('log append-only', false);
exception when insufficient_privilege then perform pg_temp.chk('log append-only (even for owner)', true); end $$;
select pg_temp.chk('every step logged', (select count(distinct action) from public.recup_claim_access_log) = 6);
do $$ begin insert into public.recup_claim_line (batch_id, track_id, authorization_id, auth_number, service_date, amount)
  select (select id from bid), track_id, authorization_id, auth_number, service_date, amount from public.recup_claim_line limit 1;
  update public.recup_claim_line set status = 'active' where batch_id = (select id from bid);
  perform pg_temp.chk('same day twice impossible', false);
exception when unique_violation then perform pg_temp.chk('same day on two live lines impossible', true); end $$;
select pg_temp.chk('anon has no execute', not has_function_privilege('anon', 'public.recup_claim_preview(date,date)', 'execute'));
select pg_temp.chk('authenticated cannot call internal day rule', not has_function_privilege('authenticated', 'public.recup_claim_days(date,date)', 'execute'));
select n, name, case when ok then 'PASS' else 'FAIL' end as result from r order by n;
select count(*) filter (where not ok) as failures from r;

\set ON_ERROR_STOP 1
insert into resident(first_name,last_name) values ('Maria','Lopez'),('Jo','Ann'),('Ann','O''Neil'),('Bob','Lopez');
insert into user_profile values ('00000000-0000-0000-0000-000000000001', true), ('00000000-0000-0000-0000-000000000002', false);
-- redaction
select ai_developer_redact_resident_names('Maria Lopez, maria  LOPEZ''s room; Mariano Lopez; Maria-Lopez; Ann O''Neil and Bob Lopez.') as r;
do $$ begin
 assert ai_developer_redact_resident_names('Maria Lopez went') = 'M.L. went', 'basic';
 assert ai_developer_redact_resident_names('call maria,lopez now') = 'call M.L. now', 'comma';
 assert ai_developer_redact_resident_names('Mariano Lopez') = 'Mariano Lopez', 'prefix not matched';
 assert ai_developer_redact_resident_names('Ann O''Neil') = 'A.O.', 'apostrophe';
 assert ai_developer_redact_resident_names(null) = '', 'null';
 assert ai_developer_redact_resident_names('maria  LOPEZ''s room') = 'M.L.''s room', 'possessive';
 assert ai_developer_redact_resident_names('Maria Lopezs') = 'Maria Lopezs', 'longer word';
end $$;
-- block lifting is in migration; seed before? test separately below via helper rows
-- sweep
insert into support_ticket(id,ticket_number,status,reporter_id) values
 ('10000000-0000-0000-0000-000000000001','T1','open','00000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002','T2','open','00000000-0000-0000-0000-000000000002'),
 ('10000000-0000-0000-0000-000000000003','T3','open','00000000-0000-0000-0000-000000000001');
insert into ai_developer_thread(id,ticket_id) values
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001'),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002'),
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003');
insert into ai_developer_assessment(thread_id,revision,questions,updated_at) values
 ('20000000-0000-0000-0000-000000000001',1,array['q?'],now()-interval '1 hour'),
 ('20000000-0000-0000-0000-000000000002',1,array['q?'],now()-interval '1 hour'),
 ('20000000-0000-0000-0000-000000000003',1,array['q?'],now()-interval '1 minute');
select ai_dev_ask_reporters_sweep(true);
select ai_dev_ask_reporters_sweep(false) as first_run;
select ai_dev_ask_reporters_sweep(false) as second_run;
do $$ begin
 assert (select count(*) from ticket_message where ticket_id='10000000-0000-0000-0000-000000000001' and metadata ? 'ai_developer_question')=1, 'asked once';
 assert (select count(*) from ticket_message where ticket_id='10000000-0000-0000-0000-000000000002' and metadata ? 'ai_developer_reporter_gone')=1, 'gone note once';
 assert (select count(*) from ticket_message where ticket_id='10000000-0000-0000-0000-000000000003')=0, 'fresh assessment waits';
end $$;
-- second round: new revision after reporter answered earlier
update ai_developer_thread set awaiting_reporter_since=null where id='20000000-0000-0000-0000-000000000001';
insert into ticket_message(ticket_id,author_kind,kind,body,is_internal,created_at) values ('10000000-0000-0000-0000-000000000001','user','message','answer',false, now()-interval '50 minutes');
insert into ai_developer_assessment(thread_id,revision,questions,updated_at) values ('20000000-0000-0000-0000-000000000001',2,array['q2?'],now()-interval '20 minutes');
select ai_dev_ask_reporters_sweep(false) as round2;
do $$ begin assert (select count(*) from ticket_message where ticket_id='10000000-0000-0000-0000-000000000001' and metadata ? 'ai_developer_question')=2, 'second round asked'; end $$;
-- merge closes ticket once
insert into ai_developer_github_link(thread_id,pr_number,pr_merged) values ('20000000-0000-0000-0000-000000000003',77,false);
update ai_developer_github_link set pr_merged=true where pr_number=77;
update ai_developer_github_link set pr_merged=true where pr_number=77;
do $$ begin
 assert (select status from support_ticket where ticket_number='T3')='resolved', 'closed';
 assert (select count(*) from ticket_message where ticket_id='10000000-0000-0000-0000-000000000003' and metadata ? 'ai_developer_outcome')=1, 'one outcome';
end $$;
-- anon cannot run
set role anon;
do $$ begin begin perform ai_dev_ask_reporters_sweep(true); raise exception 'anon ran'; exception when insufficient_privilege then null; end; end $$;
reset role;
select 'ALL PASS';

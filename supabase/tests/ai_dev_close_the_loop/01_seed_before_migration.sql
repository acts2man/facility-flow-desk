insert into support_ticket(id,ticket_number,status) values ('30000000-0000-0000-0000-000000000001','B1','open'),('30000000-0000-0000-0000-000000000002','B2','open'),('30000000-0000-0000-0000-000000000004','M1','open');
insert into ai_developer_thread(id,ticket_id,assess_blocked_at,assess_blocked_reason) values
 ('40000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',now(),'the ticket text still contains 1 item(s) that look personal or financial after redaction (resident_name)'),
 ('40000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000002',now(),'the ticket text still contains 2 item(s) that look personal or financial after redaction (email, resident_name)'),
 ('40000000-0000-0000-0000-000000000004','30000000-0000-0000-0000-000000000004',null,null);
insert into ai_developer_github_link(thread_id,pr_number,pr_merged) values ('40000000-0000-0000-0000-000000000004',55,true);

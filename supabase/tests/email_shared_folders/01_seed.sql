insert into public.communication_thread (id, inbox_type, department_key, subject) values
 ('00000000-0000-0000-0000-0000000000a1','team','billing','Invoice one'),
 ('00000000-0000-0000-0000-0000000000a2','team','billing','Other topic'),
 ('00000000-0000-0000-0000-0000000000a3','team','billing','Subdomain mail'),
 ('00000000-0000-0000-0000-0000000000b1','team','placement','Placement mail');
insert into public.communication_message (thread_id, from_email, direction, subject) values
 ('00000000-0000-0000-0000-0000000000a1','Jane <jane@mastercareplan.com>','inbound','Invoice one'),
 ('00000000-0000-0000-0000-0000000000a2','bob@example.com','inbound','Other topic'),
 ('00000000-0000-0000-0000-0000000000a3','x@mail.mastercareplan.com','inbound','Subdomain mail'),
 ('00000000-0000-0000-0000-0000000000b1','z@mastercareplan.com','inbound','Placement mail');

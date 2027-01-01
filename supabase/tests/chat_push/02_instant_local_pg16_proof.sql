-- Local PG16 proof for the instant chat push (stubs net.http_post and vault). Run after 01 setup objects exist.
create schema if not exists net; create schema if not exists vault;
create table if not exists http_calls(url text, body jsonb);
create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as $$ insert into http_calls values (url, body) returning 1::bigint $$;
create view vault.decrypted_secrets as select 'timesheet_cron_token'::text as name, '<tok>'::text as decrypted_secret;
\i supabase/migrations/20270104120100_chat_push_instant.sql
delete from task_push_queue; update communication_thread set notes='{"participant_ids":["00000000-0000-0000-0000-00000000000a","00000000-0000-0000-0000-00000000000b"]}';
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','internal','a@x.com');
do $$ begin
 if (select count(*) from http_calls) <> 1 then raise exception 'FAIL expected 1 instant call'; end if;
 if (select body->>'action' from http_calls) <> 'send_tasks' or (select body->>'cron_token' from http_calls) <> 'tok' then raise exception 'FAIL body'; end if;
 raise notice 'PASS queued row -> one send_tasks call with the token';
end $$;
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','internal','a@x.com');
do $$ begin if (select count(*) from http_calls) <> 1 then raise exception 'FAIL no call when nothing new queued'; end if; raise notice 'PASS nothing queued -> no call'; end $$;

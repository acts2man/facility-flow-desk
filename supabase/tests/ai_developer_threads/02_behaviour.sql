\set ON_ERROR_STOP 1
create or replace function pg_temp.expect_error(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.expect_error(text, text, text) to anon, authenticated;
create or replace function pg_temp.check(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.check(boolean, text) to anon, authenticated;
\set tok '''SESSIONtokenABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk0123456789'''
\set badtok '''ZZZZtokenABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk0123456789'''
\set tkt 11111111-1111-1111-1111-111111111111

-- access: staff and inactive admins cannot open a thread; the other admin cannot see the owner's thread
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.expect_error(format('select public.ai_developer_open_ticket_thread(%L)', :'tkt'), '42501', 'staff cannot open a thread');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000d';
select pg_temp.expect_error(format('select public.ai_developer_open_ticket_thread(%L)', :'tkt'), '42501', 'inactive admin cannot open a thread');
select pg_temp.expect_error('insert into public.ai_developer_thread (title) values (''direct insert'')', '%permission denied%', 'no direct thread insert');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_open_ticket_thread(:'tkt') as tid \gset
select pg_temp.check(public.ai_developer_open_ticket_thread(:'tkt') = :'tid'::uuid, 'opening twice returns the same thread (one per ticket)');
select pg_temp.check((select protected_review and module_id = 'billing_invoicing' and classification = 'missing_feature' from public.ai_developer_thread where id = :'tid'), 'triage module/classification/protected carried from the ticket');
select pg_temp.expect_error('update public.ai_developer_thread set protected_review = false', '%permission denied%', 'browser cannot write thread columns');
select pg_temp.expect_error('insert into public.ai_developer_message (thread_id, author_kind, body) values (gen_random_uuid(), ''owner'', ''x'')', '%permission denied%', 'browser cannot write messages directly');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.check((select count(*) from public.ai_developer_thread) = 0, 'another admin cannot read the owner thread');
select pg_temp.expect_error(format('select public.ai_developer_open_ticket_thread(%L)', :'tkt'), '42501', 'another admin cannot take over the ticket thread');
select pg_temp.expect_error(format('select public.ai_developer_post_message(%L, ''hi'')', :'tid'), 'P0002', 'another admin cannot post');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';

-- chat persists
select public.ai_developer_post_message(:'tid', 'Which PNI screen is she in?');
select pg_temp.check((select count(*) from public.ai_developer_message where thread_id = :'tid' and author_kind = 'owner') = 1, 'owner message persisted');
select pg_temp.expect_error(format('select public.ai_developer_post_message(%L, repeat(''x'', 8001))', :'tid'), '23514', 'message length capped');

-- owner context is raw, authorised
select pg_temp.check((public.ai_developer_thread_context(:'tid')->'ticket'->>'description') like '%123-45-6789%', 'owner context is unredacted');

-- session credential
select pg_temp.expect_error(format('select public.ai_developer_register_session(%L)', 'nothex'), '22023', 'bad session hash refused');
select public.ai_developer_register_session(encode(sha256(convert_to(:tok, 'UTF8')), 'hex'), 'test');
select pg_temp.expect_error('select * from public.ai_developer_session_credential', '%permission denied%', 'credential table unreadable');
reset role; set role anon;
select pg_temp.expect_error(format('select * from public.ai_dev_session_threads(%s)', :'badtok'), '42501', 'wrong session token refused');
select pg_temp.expect_error('select * from public.ai_developer_thread', '%permission denied%', 'anon cannot read threads');
select pg_temp.check((select count(*) from public.ai_dev_session_threads(:tok)) = 1 and (select waiting_for_reply from public.ai_dev_session_threads(:tok)), 'session sees the thread waiting for a reply');
-- session context is redacted
select public.ai_dev_session_thread(:tok, :'tid') as sj \gset
select pg_temp.check(:'sj'::jsonb->'context'->'ticket'->>'description' !~ '123-45-6789|916-555-0142|jane@example.com|123456789012', 'session context masks SSN/phone/email/long numbers');
select pg_temp.check(:'sj'::jsonb->'context'->'ticket'->>'description' like '%[ssn]%' and :'sj'::jsonb->'context'->'ticket'->>'description' like '%[email]%', 'redaction placeholders present');
select pg_temp.check(:'sj'::jsonb->'context'->'messages'->0->>'body' like '%[phone]%', 'ticket messages redacted');
-- implementation needs an approved plan
select pg_temp.expect_error(format('select public.ai_dev_session_start(%s, %L)', :'tok', :'tid'), 'P0001', 'cannot start without an approved plan');
select pg_temp.expect_error(format('select public.ai_dev_session_post(%s, %L, ''approve'', ''x'')', :'tok', :'tid'), '22023', 'session cannot post an unknown kind');
select public.ai_dev_session_post(:tok, :'tid', 'question', 'Do you mean the PNI deposit dialog or the payment form?');
reset role; select pg_temp.check((select engineering_status from public.ai_developer_thread where id = :'tid') = 'needs_clarification', 'a question moves the thread to needs_clarification');
set role anon;
select public.ai_dev_session_post(:tok, :'tid', 'plan', 'PLAN v1: add the checkbox to the PNI form') as pid \gset
reset role; select pg_temp.check((select engineering_status from public.ai_developer_thread where id = :'tid') = 'plan_proposed', 'a plan moves the thread to plan_proposed');

-- approval is hash-bound, latest-plan-only, and needs protected acknowledgement
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select encode(sha256(convert_to('PLAN v1: add the checkbox to the PNI form', 'UTF8')), 'hex') as h1 \gset
select pg_temp.expect_error(format('select public.ai_developer_thread_approve_plan(%L, %s, %L, true)', :'tid', :'pid', repeat('0', 64)), 'P0001', 'wrong plan hash refused');
select pg_temp.expect_error(format('select public.ai_developer_thread_approve_plan(%L, %s, %L)', :'tid', :'pid', :'h1'), 'P0001', 'protected thread needs acknowledgement');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.expect_error(format('select public.ai_developer_thread_approve_plan(%L, %s, %L, true)', :'tid', :'pid', :'h1'), 'P0002', 'another admin cannot approve');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_thread_approve_plan(:'tid', :'pid', :'h1', true);
reset role; select pg_temp.check((select engineering_status = 'plan_approved' and approved_plan_sha256 = :'h1' from public.ai_developer_thread where id = :'tid'), 'plan approved and bound to hash');
-- a revised plan invalidates the approval
set role anon;
select public.ai_dev_session_post(:tok, :'tid', 'plan', 'PLAN v2: also change the envelope pickup') as pid2 \gset
reset role; select pg_temp.check((select engineering_status = 'plan_proposed' and approved_plan_sha256 is null from public.ai_developer_thread where id = :'tid'), 'a revised plan clears the approval');
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect_error(format('select public.ai_developer_thread_approve_plan(%L, %s, %L, true)', :'tid', :'pid', :'h1'), 'P0001', 'old plan cannot be approved once superseded');
select encode(sha256(convert_to('PLAN v2: also change the envelope pickup', 'UTF8')), 'hex') as h2 \gset
select public.ai_developer_thread_approve_plan(:'tid', :'pid2', :'h2', true);
-- implementation, PR recording
set role anon;
select pg_temp.expect_error(format('select public.ai_dev_session_set_pr(%s, %L, %L)', :'tok', :'tid', 'https://evil.example/pull/1'), '22023', 'foreign PR url refused');
select pg_temp.expect_error(format('select public.ai_dev_session_set_pr(%s, %L, %L)', :'tok', :'tid', 'https://github.com/acts2man/facility-flow-desk/pull/1'), 'P0001', 'PR cannot be recorded before implementation started');
select public.ai_dev_session_start(:tok, :'tid');
select public.ai_dev_session_set_pr(:tok, :'tid', 'https://github.com/acts2man/facility-flow-desk/pull/1234');
reset role; select pg_temp.check((select engineering_status = 'pr_open' and draft_pr_url like '%/pull/1234' from public.ai_developer_thread where id = :'tid'), 'PR recorded, thread pr_open');

-- protected flag is sticky even through the owner function
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_thread_set_triage(:'tid', 'bug', 'dashboard', false, '[]');
reset role; select pg_temp.check((select protected_review from public.ai_developer_thread where id = :'tid'), 'protected_review cannot be cleared');
-- closed threads take no messages; revoked token stops working
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_thread_close(:'tid');
select pg_temp.expect_error(format('select public.ai_developer_post_message(%L, ''late'')', :'tid'), 'P0001', 'closed thread refuses messages');
select public.ai_developer_revoke_session();
reset role; set role anon;
select pg_temp.expect_error(format('select * from public.ai_dev_session_threads(%s)', :'tok'), '42501', 'revoked session token refused');
-- the Codespace worker's functions are unchanged and do not accept the session token
select pg_temp.expect_error(format('select public.ai_dev_worker_claim(%s, null)', :'tok'), '42501', 'session token is not a worker token');

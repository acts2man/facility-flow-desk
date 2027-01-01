-- Remove one test group chat started from the test login on 2027-01-01 (owner request: delete it for everyone).
-- Exact id only. It does nothing if anyone other than the test login has written in the chat.
set local lock_timeout = '3s';

do $$
declare
  v_thread uuid := '596442cc-99f9-4116-b1c8-ac6b4c948bd0';
  v_tester uuid := '9951dc70-566d-4dca-af54-24f110540de3';
  v_mail text;
begin
  select lower(email) into v_mail from public.user_profile where id = v_tester;
  if v_mail is null
     or not exists (select 1 from public.communication_thread t
                     where t.id = v_thread and t.source_channel = 'internal' and t.assigned_to::text = v_tester::text) then
    raise notice 'test chat not found, nothing removed';
    return;
  end if;
  if exists (select 1 from public.communication_message m
              where m.thread_id = v_thread::text and lower(coalesce(m.from_email, '')) <> v_mail)
     or exists (select 1 from public.chat_attachment a where a.thread_id = v_thread::text) then
    raise notice 'someone else wrote in the chat or it has files, nothing removed';
    return;
  end if;

  -- chat_audit is append-only and stays: it keeps the record that these were removed.
  insert into public.chat_audit (action, thread_id, message_id, old_text, detail)
  select 'delete', v_thread::text, m.id, m.body_text, jsonb_build_object('reason', 'test chat removed for everyone')
    from public.communication_message m where m.thread_id = v_thread::text;

  delete from public.chat_message_mention where thread_id = v_thread::text;
  delete from public.chat_message_state where thread_id = v_thread::text;
  delete from public.chat_read_state where thread_id = v_thread::text;
  delete from public.communication_message where thread_id = v_thread::text;
  delete from public.communication_thread where id = v_thread;
end $$;

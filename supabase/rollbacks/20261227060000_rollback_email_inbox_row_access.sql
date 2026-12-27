-- Restores the 20261223000500 state: one policy per table, any active role-holder reads and writes.
do $$ declare t text; p text; begin
  foreach t in array array['communication_thread','communication_message','communication_attachment'] loop
    for p in select policyname from pg_policies where schemaname='public' and tablename=t loop
      execute format('drop policy %I on public.%I', p, t);
    end loop;
    execute format('create policy authenticated_all on public.%I for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()))', t);
  end loop;
end $$;
drop trigger if exists comm_thread_stamp_created_by on public.communication_thread;
drop function if exists public.comm_thread_stamp_created_by();
drop function if exists public.communication_thread_reassign(uuid, text);
drop function if exists public.email_message_id_visible(text, jsonb);
drop function if exists public.email_thread_id_visible(text, jsonb);
drop function if exists public.email_thread_visible(text, text, text, text, text, text, jsonb);
drop function if exists public.email_notes_participant(text, text, text);
drop function if exists public.email_my_scope();

-- Internal Chat phone alerts, instant. Before this a chat notification waited for calendar-push's 5-minute sweep. Now the
-- trigger asks calendar-push (pg_net, runs after the message commits) to send the waiting chat notifications right away,
-- so a phone buzzes in seconds. The 5-minute sweep stays as the backup.
-- The call carries only the scheduler token (read from Vault at run time, same as the cron jobs) and action 'send_tasks'.
-- It sends nothing by itself: the queue rows (same generic sentence, active people only) are unchanged. Any failure is a
-- WARNING and never stops a message saving. WHO CAN READ/WRITE: function internal (PUBLIC, anon, authenticated revoked).
set local lock_timeout = '3s';

create or replace function public.chat_push_on_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_notes text; v_creator text; v_ids text[]; v_id text; v_user uuid; v_email text; v_queued int := 0;
  v_body constant text := 'You have a new chat message. Open the CRM.';
begin
  if new.direction is distinct from 'internal' then return new; end if;
  begin
    select t.notes, t.assigned_to::text into v_notes, v_creator
      from public.communication_thread t
     where t.id::text = new.thread_id::text and t.source_channel = 'internal';
    if not found then return new; end if;
    begin
      v_ids := array(select jsonb_array_elements_text(coalesce(v_notes::jsonb -> 'participant_ids', '[]'::jsonb)));
    exception when others then
      v_ids := '{}';
    end;
    if v_creator is not null then v_ids := v_ids || v_creator; end if;
    for v_id in select distinct x from unnest(v_ids) x where x is not null and btrim(x) <> '' loop
      v_user := null;
      select up.id, lower(btrim(up.email)) into v_user, v_email from public.user_profile up
       where up.is_active is true and (up.id::text = v_id or lower(btrim(up.email)) = lower(btrim(v_id)))
       order by up.id limit 1;
      continue when v_user is null;
      continue when v_email = lower(btrim(coalesce(new.from_email, '')));
      continue when jsonb_array_length(public.push_devices_of(v_user)) = 0;
      if exists (select 1 from public.task_push_queue q
                  where q.user_id = v_user and q.body = v_body and q.claimed_at is null
                    and q.created_at > now() - interval '6 hours') then
        continue;
      end if;
      insert into public.task_push_queue (user_id, body, url) values (v_user, v_body, '/communications');
      v_queued := v_queued + 1;
    end loop;
    if v_queued > 0 then
      perform net.http_post(
        url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/calendar-push',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := jsonb_build_object('action', 'send_tasks', 'cron_token',
          trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))));
    end if;
  exception when others then
    raise warning 'chat_push_on_message: %', sqlerrm;
  end;
  return new;
end
$$;
revoke all on function public.chat_push_on_message() from public, anon, authenticated;

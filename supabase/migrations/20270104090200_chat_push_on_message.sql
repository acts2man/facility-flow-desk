-- Phone notifications for Internal Chat, step 2 of 2 (owner request 2027-01-01: build Internal Chat out like Teams).
--
-- Before this, sending an internal chat message only wrote a communication_message row: nobody was told. Now an AFTER
-- INSERT trigger on communication_message (direction 'internal') queues ONE general phone notification per other
-- participant: "You have a new chat message. Open the CRM." It carries no name, no resident, no message text (it shows on
-- a locked screen, and chats may name residents). calendar-push (every 5 minutes) sends what is queued.
--
-- WHO GETS ONE: a participant of that thread (participant_ids in thread.notes, or the creator) whose login is ACTIVE
-- and who turned phone notifications on (no phone, no row). Never the sender. An inactive or access-off login gets
-- nothing, ever. The same sentence still waiting is not queued twice, so ten messages in a minute are one buzz.
--
-- It can never stop a message from sending: any failure inside is a WARNING only.
-- WHO CAN READ OR WRITE: the function is internal (PUBLIC, anon and authenticated revoked); it writes only
-- task_push_queue, which is service-role only. No other table is touched.
set local lock_timeout = '3s';

create or replace function public.chat_push_on_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_notes text; v_creator text; v_ids text[]; v_id text; v_user uuid; v_email text;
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
    end loop;
  exception when others then
    raise warning 'chat_push_on_message: %', sqlerrm;
  end;
  return new;
end
$$;
revoke all on function public.chat_push_on_message() from public, anon, authenticated;

drop trigger if exists trg_chat_push_on_message on public.communication_message;
create trigger trg_chat_push_on_message
  after insert on public.communication_message
  for each row when (new.direction = 'internal')
  execute function public.chat_push_on_message();

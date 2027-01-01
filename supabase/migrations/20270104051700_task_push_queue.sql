-- Phone notifications for tasks (owner request 2026-12-31).
--
-- When crm-send-messages has sent a task email it also queues the same sentence here for the person's own phones, and
-- calendar-push (every 5 minutes, already scheduled) sends what is queued. Only people who turned notifications on get
-- one: no phone, no row. The sentence says how many tasks and "Open the CRM." and nothing else; a CHECK refuses
-- anything that is not that shape, because it shows on a locked screen.
--
-- WHO CAN READ OR WRITE: nobody signed in, and not anon. Row security is on with no policy and no grant; the three
-- functions are for the service role (the two edge functions) only. No existing object is changed.

create table if not exists public.task_push_queue (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.user_profile(id) on delete cascade,
  body       text not null,
  url        text not null,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  devices    integer,
  delivered  integer,
  constraint task_push_queue_body_private check (char_length(body) <= 200 and body ~ '^[A-Z][A-Za-z0-9 ,]+\. Open the CRM\.$'),
  constraint task_push_queue_url_tasks check (url ~ '^/tasks(\?task=[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$')
);
create index if not exists task_push_queue_waiting_idx on public.task_push_queue (created_at) where claimed_at is null;
create index if not exists task_push_queue_user_idx on public.task_push_queue (user_id);
alter table public.task_push_queue enable row level security;
revoke all on public.task_push_queue from public, anon, authenticated;
grant all on public.task_push_queue to service_role;
comment on table public.task_push_queue is
  'Task phone notifications waiting to go out (calendar-push sends them). One general sentence, never a name or a task title. Service role only.';

-- Queue one sentence for the login with this email, if it is active and has a phone on. The same sentence still waiting
-- is not queued twice (five comments in a minute are one notification, which then opens the Tasks page).
create or replace function public.task_push_enqueue(p_email text, p_body text, p_url text default '/tasks') returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid; v_waiting uuid; v_url text := coalesce(p_url, '/tasks');
begin
  select up.id into v_user from public.user_profile up
   where lower(btrim(up.email)) = lower(btrim(p_email)) and up.is_active is true
   order by up.id limit 1;
  if v_user is null or jsonb_array_length(public.push_devices_of(v_user)) = 0 then return 0; end if;
  select q.id into v_waiting from public.task_push_queue q
   where q.user_id = v_user and q.body = p_body and q.claimed_at is null and q.created_at > now() - interval '6 hours'
   order by q.created_at limit 1 for update skip locked;
  if v_waiting is not null then
    update public.task_push_queue set url = '/tasks' where id = v_waiting and url <> v_url;
    return 0;
  end if;
  insert into public.task_push_queue (user_id, body, url) values (v_user, p_body, v_url);
  return 1;
end
$$;
revoke all on function public.task_push_enqueue(text, text, text) from public, anon, authenticated;
grant execute on function public.task_push_enqueue(text, text, text) to service_role;

-- Claim what is waiting. Each row is handed out once, ever, so two runs at the same moment cannot both send it. A row
-- older than 6 hours is never sent. Rows are kept 30 days to see what went out.
create or replace function public.task_push_take(p_limit integer default 50)
returns table (id uuid, user_id uuid, body text, url text, devices jsonb)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.task_push_queue q where q.created_at < now() - interval '30 days';
  return query
  with picked as (
    select q.id from public.task_push_queue q
     where q.claimed_at is null and q.created_at > now() - interval '6 hours'
     order by q.created_at limit least(greatest(coalesce(p_limit, 50), 0), 200) for update skip locked
  ), claimed as (
    update public.task_push_queue q set claimed_at = now() from picked p where q.id = p.id
    returning q.id, q.user_id, q.body, q.url
  )
  select c.id, c.user_id, c.body, c.url, public.push_devices_of(c.user_id) from claimed c;
end
$$;
revoke all on function public.task_push_take(integer) from public, anon, authenticated;
grant execute on function public.task_push_take(integer) to service_role;

-- How it went. Phone health (gone / failing) is kept by calendar_push_record, as for the calendar.
create or replace function public.task_push_record(p_id uuid, p_devices integer, p_delivered integer) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.task_push_queue set devices = p_devices, delivered = p_delivered where id = p_id
$$;
revoke all on function public.task_push_record(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.task_push_record(uuid, integer, integer) to service_role;

notify pgrst, 'reload schema';

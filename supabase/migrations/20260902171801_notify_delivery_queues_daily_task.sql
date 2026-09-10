-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
insert into app_config (key, value)
values ('delivery_queue_task_assignees','bookkeeping.department02@gmail.com')
on conflict (key) do nothing;

create or replace function notify_delivery_queues(
  p_work_date date default null, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_portal int; v_portal_amt numeric; v_manual int; v_manual_amt numeric;
  v_oldest date; v_total int;
  v_title text; v_desc text; v_assignee uuid; v_created int := 0; v_emails text[];
  r record;
begin
  select string_to_array(coalesce(nullif(trim(value),''),'bookkeeping.department02@gmail.com'), ',')
    into v_emails from app_config where key='delivery_queue_task_assignees';
  if v_emails is null then v_emails := array['bookkeeping.department02@gmail.com']; end if;

  select count(*) filter (where delivery_status='portal_required'),
         coalesce(sum(balance) filter (where delivery_status='portal_required'),0),
         count(*) filter (where delivery_status='manual_delivery_required'),
         coalesce(sum(balance) filter (where delivery_status='manual_delivery_required'),0),
         min(date), count(*)
    into v_portal, v_portal_amt, v_manual, v_manual_amt, v_oldest, v_total
  from v_delivery_queue;

  if v_total = 0 then
    return jsonb_build_object('work_date', v_date, 'items', 0,
      'note','both queues are clear; no task created');
  end if;

  v_title := 'Invoice delivery queue - '||to_char(v_date,'Mon DD')
          || ' ('||v_total||' invoice'||case when v_total=1 then '' else 's' end||')';

  v_desc := 'Invoices that cannot be emailed and are waiting on a person.'||E'\n\n';

  if v_portal > 0 then
    v_desc := v_desc||'PORTAL UPLOAD: '||v_portal||' invoice'||case when v_portal=1 then '' else 's' end
           ||', $'||to_char(v_portal_amt,'FM999,999,990.00')||E'\n';
    -- Name the payer. "6 portal uploads" is a number; "Alta 2, ASC 2, CalAIM 2"
    -- is a morning's work someone can actually pick up.
    for r in select payer, count(*) n, sum(balance) amt from v_delivery_queue
             where delivery_status='portal_required' group by 1 order by 3 desc
    loop
      v_desc := v_desc||'  - '||r.payer||': '||r.n||' ($'||to_char(r.amt,'FM999,999,990.00')||')'||E'\n';
    end loop;
  end if;

  if v_manual > 0 then
    v_desc := v_desc||E'\n'||'HAND DELIVERY: '||v_manual||' invoice'||case when v_manual=1 then '' else 's' end
           ||', $'||to_char(v_manual_amt,'FM999,999,990.00')||E'\n';
    for r in select payer, resident, balance from v_delivery_queue
             where delivery_status='manual_delivery_required' order by balance desc limit 10
    loop
      v_desc := v_desc||'  - '||coalesce(r.resident,'(no resident)')||' - $'
             ||to_char(r.balance,'FM999,999,990.00')||E'\n';
    end loop;
  end if;

  if v_oldest is not null then
    v_desc := v_desc||E'\n'||'Oldest has been waiting since '||to_char(v_oldest,'Mon DD, YYYY')||'.';
  end if;
  v_desc := v_desc||E'\n\n'||'Billing > Portal Queue and Billing > Manual Delivery Queue.';

  for v_assignee in
    select up.id from user_profile up
    where lower(up.email) = any (select lower(trim(e)) from unnest(v_emails) e)
  loop
    -- One task per person per day. The title carries the date and the count, so
    -- a re-run on the same day with the same count is a no-op and a changed
    -- count is a new, honest task rather than a silently stale one.
    if not exists (select 1 from task where assigned_to=v_assignee and title=v_title
                   and coalesce(status,'') <> 'cancelled') then
      if not p_dry_run then
        insert into task (title, description, acceptance_criteria, due_date, assigned_to,
                          priority, source, task_type, status)
        values (v_title, v_desc,
                'Every invoice in the portal queue is uploaded to that payer''s portal, and every hand-delivery invoice is delivered and marked delivered.',
                v_date, v_assignee,
                case when v_oldest is not null and v_oldest < v_date - 14 then 'high' else 'normal' end,
                'auto','billing_delivery','pending');
      end if;
      v_created := v_created + 1;
    end if;
  end loop;

  return jsonb_build_object('work_date',v_date,'items',v_total,
    'portal',v_portal,'manual',v_manual,'oldest',v_oldest,
    'tasks_created',v_created,'dry_run',p_dry_run,'title',v_title);
end $$;

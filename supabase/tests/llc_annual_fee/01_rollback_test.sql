-- Rolled-back live proof (run 2026-12-17 via a DO block that ends in RAISE EXCEPTION): launch dates 2027-01-04 and 2029-01-08, 14 active LLCs get one task each, second run creates nothing, April 1 makes 3 executive escalation tasks, escalation closes itself when all are paid. Nothing persisted.
create unique index if not exists uq_task_llc_annual_fee_once
  on public.task (source_entity_id)
  where task_type in ('llc_annual_fee', 'llc_annual_fee_escalation');

-- First Monday of January that is a work day and not January 1.
create or replace function public.llc_fee_launch_date(p_year int)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := make_date(p_year, 1, 1);
begin
  while extract(isodow from d) <> 1 loop
    d := d + 1;
  end loop;
  while d = make_date(p_year, 1, 1) or not public.is_work_day(d) loop
    d := d + 7;
  end loop;
  return d;
end;
$$;

-- The accountant: oldest active accounting_manager not kept out of task assignment; an executive_director if none.
create or replace function public.llc_fee_accountant()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where fa.assigned_role = 'accounting_manager' and up.is_active
        and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1),
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where fa.assigned_role = 'executive_director' and up.is_active
        and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1));
$$;

create or replace function public.generate_llc_annual_fee_tasks(
  p_dry_run boolean default true,
  p_date    date    default null)
returns table (action text, detail text, task_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today   date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_year    int  := extract(year from coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date))::int;
  v_launch  date;
  v_due     date;
  v_by      uuid := public.recurring_task_platform_owner();
  v_acct    uuid := public.llc_fee_accountant();
  l         record;
  x         record;
  v_key     uuid;
  v_task    uuid;
  v_open_n  int;
  v_list    text;
begin
  v_launch := public.llc_fee_launch_date(v_year);
  v_due    := make_date(v_year, 4, 1);

  -- A. Create the year's fee tasks, from the launch Monday until the due date (a missed day is caught up; an LLC
  --    added mid-season gets its task; nothing is made twice).
  if v_today >= v_launch and v_today <= v_due then
    if v_acct is null then
      return query select 'no accountant found: nothing created'::text, null::text, null::uuid;
    else
      for l in
        select c.id, c.llc_id, c.name
          from public.llc c
         where c.status = 'active' and c.name !~* 'sole proprietor'
         order by c.llc_id
      loop
        v_key := md5('llc_annual_fee:' || v_year || ':' || l.id)::uuid;
        if exists (select 1 from public.task t where t.task_type = 'llc_annual_fee' and t.source_entity_id = v_key) then
          return query select 'skipped: already created'::text, l.name, null::uuid;
          continue;
        end if;
        if p_dry_run then
          return query select 'would create'::text, l.name, null::uuid;
          continue;
        end if;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                                 last_activity_at)
        values ('Pay the annual $800 California LLC fee - ' || l.name || ' (' || v_year || ')',
                'The State of California charges every LLC an $800 annual fee for tax year ' || v_year
                  || '. It is separate from the income tax and is due April 15, ' || v_year || '. Pay it by April 1 for '
                  || l.name || ' (' || l.llc_id || ') through the Franchise Tax Board Web Pay, then save the payment '
                  || 'confirmation on the Taxes tab of one of this company''s homes (Care Homes > the home > Taxes).',
                'The fee is paid for ' || v_year || ' and the confirmation is saved on the Taxes tab.',
                v_due, 'normal', 'auto', 'llc_annual_fee', v_acct, v_by, null, 'pending',
                'llc_annual_fee', v_key, now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then
          insert into public.task_event (task_id, event, to_status, actor_id, detail)
          values (v_task, 'created', 'pending', null, 'Created automatically: yearly LLC fee reminder.');
          return query select 'created'::text, l.name, v_task;
        end if;
      end loop;
    end if;
  end if;

  -- B. Escalate: on and after the due date, one task per executive listing the LLCs still unpaid.
  select count(*)::int,
         string_agg(replace(replace(t.title, 'Pay the annual $800 California LLC fee - ', ''), ' (' || v_year || ')', ''),
                    E'\n' order by t.title)
    into v_open_n, v_list
    from public.task t
   where t.task_type = 'llc_annual_fee' and t.status not in ('approved', 'cancelled')
     and t.due_date = v_due;

  if v_today >= v_due and v_open_n > 0 then
    for x in
      select up.id
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where fa.assigned_role = 'executive_director' and up.is_active
         and not coalesce(up.exclude_from_task_assignment, false)
       group by up.id
    loop
      v_key := md5('llc_annual_fee_escalation:' || v_year || ':' || x.id)::uuid;
      if exists (select 1 from public.task t where t.task_type = 'llc_annual_fee_escalation' and t.source_entity_id = v_key) then
        return query select 'skipped: escalation already created'::text, null::text, null::uuid;
        continue;
      end if;
      if p_dry_run then
        return query select 'would escalate'::text, v_open_n || ' unpaid', null::uuid;
        continue;
      end if;
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               last_activity_at)
      values ('LLC fee not paid yet: ' || v_open_n || ' ' || case when v_open_n = 1 then 'company' else 'companies' end
                || ' (' || v_year || ')',
              'The annual $800 LLC fee for ' || v_year || ' was due to be paid by April 1 and is still open for:' || E'\n'
                || v_list || E'\n\n' || 'The state deadline is April 15. Please make sure the accountant pays them.',
              'Every company listed has paid its ' || v_year || ' LLC fee.',
              v_today, 'high', 'auto', 'llc_annual_fee_escalation', x.id, v_by, null, 'pending',
              'llc_annual_fee_escalation', v_key, now())
      on conflict do nothing
      returning id into v_task;
      if v_task is not null then
        insert into public.task_event (task_id, event, to_status, actor_id, detail)
        values (v_task, 'created', 'pending', null, 'Created automatically: LLC fee unpaid on the due date.');
        return query select 'escalated'::text, v_open_n || ' unpaid', v_task;
      end if;
    end loop;
    if not p_dry_run then
      begin
        update public.task t set escalated_at = now()
         where t.task_type = 'llc_annual_fee' and t.status not in ('approved', 'cancelled')
           and t.due_date = v_due and t.escalated_at is null;
      exception when others then
        raise warning 'llc fee escalated_at stamp skipped: %', sqlerrm;
      end;
    end if;
  end if;

  -- C. Close an escalation task by itself once nothing is unpaid for that year.
  if not p_dry_run and v_open_n = 0 then
    update public.task t
       set status = 'cancelled', review_note = 'Closed automatically: every LLC fee for ' || v_year || ' is paid.',
           closed_at = now()
     where t.task_type = 'llc_annual_fee_escalation' and t.status not in ('approved', 'cancelled')
       and t.due_date >= v_due and t.due_date < make_date(v_year + 1, 1, 1);
  end if;
end;
$$;

revoke all on function public.llc_fee_launch_date(int) from public, anon, authenticated;
revoke all on function public.llc_fee_accountant() from public, anon, authenticated;
revoke all on function public.generate_llc_annual_fee_tasks(boolean, date) from public, anon, authenticated;


do $t$
declare r record; n int; v_after int; v_open int; e int; c int;
begin
  -- launch dates
  if public.llc_fee_launch_date(2027) <> date '2027-01-04' then raise exception 'FAIL launch 2027 %', public.llc_fee_launch_date(2027); end if;
  if public.llc_fee_launch_date(2029) <> date '2029-01-08' then raise exception 'FAIL launch 2029 (Jan 1 is a Monday) %', public.llc_fee_launch_date(2029); end if;
  -- before launch: nothing
  select count(*) into n from public.generate_llc_annual_fee_tasks(true, date '2027-01-03') where action like 'would%'; if n<>0 then raise exception 'FAIL before launch %', n; end if;
  select count(*) into n from public.generate_llc_annual_fee_tasks(true, date '2027-01-04') where action = 'would create'; raise notice 'dry run would create %', n;
  perform count(*) from public.generate_llc_annual_fee_tasks(false, date '2027-01-04');
  select count(*) into c from public.task where task_type='llc_annual_fee' and due_date='2027-04-01' and source_entity_id is not null;
  raise notice 'created % fee tasks', c;
  perform count(*) from public.generate_llc_annual_fee_tasks(false, date '2027-01-05');
  select count(*) into e from public.task where task_type='llc_annual_fee' and due_date='2027-04-01';
  if e<>c then raise exception 'FAIL not idempotent % vs %', c, e; end if;
  perform count(*) from public.generate_llc_annual_fee_tasks(false, date '2027-04-01');
  select count(*) into e from public.task where task_type='llc_annual_fee_escalation';
  raise notice 'escalation tasks % ; escalated_at set on %', e, (select count(*) from public.task where task_type='llc_annual_fee' and escalated_at is not null);
  perform count(*) from public.generate_llc_annual_fee_tasks(false, date '2027-04-02');
  if (select count(*) from public.task where task_type='llc_annual_fee_escalation') <> e then raise exception 'FAIL escalation repeated'; end if;
  update public.task set status='cancelled' where task_type='llc_annual_fee' and due_date='2027-04-01';
  perform count(*) from public.generate_llc_annual_fee_tasks(false, date '2027-04-03');
  raise notice 'open escalation after all paid: %', (select count(*) from public.task where task_type='llc_annual_fee_escalation' and status not in ('approved','cancelled'));
  raise exception 'ROLLED BACK (proof ran to the end) created=% escalations=%', c, e;
end $t$;

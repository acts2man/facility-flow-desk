-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function notify_collections_worklist(
  p_work_date date default null,
  p_dry_run   boolean default true
)
returns jsonb language plpgsql security definer as $$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_overdue int; v_overdue_amt numeric;
  v_due_now int; v_due_now_amt numeric;
  v_manual  int; v_manual_amt numeric;
  v_mc      int; v_mc_amt numeric;
  v_remit   int; v_remit_amt numeric;
  v_total   int;
  v_desc text; v_title text;
  v_assignee uuid; v_created int := 0;
begin
  select count(*) filter (where section='overdue'),   coalesce(sum(amount) filter (where section='overdue'),0),
         count(*) filter (where section='due_now'),   coalesce(sum(amount) filter (where section='due_now'),0),
         count(*) filter (where reason='pre_due_manual'), coalesce(sum(amount) filter (where reason='pre_due_manual'),0),
         count(*) filter (where section='mastercare'),coalesce(sum(amount) filter (where section='mastercare'),0),
         count(*) filter (where section='remittance'),coalesce(sum(amount) filter (where section='remittance'),0),
         count(*)
    into v_overdue, v_overdue_amt, v_due_now, v_due_now_amt, v_manual, v_manual_amt,
         v_mc, v_mc_amt, v_remit, v_remit_amt, v_total
  from collections_worklist_item
  where work_date = v_date and status = 'open';

  if v_total = 0 then
    return jsonb_build_object('work_date', v_date, 'items', 0,
                              'note','nothing open today; no task created');
  end if;

  v_title := 'Collections worklist - '||to_char(v_date,'Mon DD')||' ('||v_total||' item'||case when v_total=1 then '' else 's' end||')';

  v_desc := 'Today''s collections queue.'||E'\n\n';
  if v_overdue > 0 then v_desc := v_desc||'Overdue: '||v_overdue||' cases, $'||to_char(v_overdue_amt,'FM999,999,990.00')||E'\n'; end if;
  if v_due_now > 0 then v_desc := v_desc||'Due now (inside grace): '||v_due_now||' cases, $'||to_char(v_due_now_amt,'FM999,999,990.00')||E'\n'; end if;
  if v_manual  > 0 then v_desc := v_desc||'Hand-delivered reminders: '||v_manual||', $'||to_char(v_manual_amt,'FM999,999,990.00')||E'\n'; end if;
  if v_mc      > 0 then v_desc := v_desc||'MasterCare (Friday batch): '||v_mc||' cases, $'||to_char(v_mc_amt,'FM999,999,990.00')||E'\n'; end if;
  if v_remit   > 0 then v_desc := v_desc||'Unmatched remittance lines: $'||to_char(v_remit_amt,'FM999,999,990.00')||E'\n'; end if;
  v_desc := v_desc||E'\nOpen Billing > Collections to work the list. Emailed pre-due reminders send automatically and are not on this list.';

  for v_assignee in
    select up.id from user_profile up
    join functional_assignment fa on fa.user_email = up.email
    where normalize_role(fa.assigned_role) = 'accounting_manager'
       or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                  where normalize_role(ar) = 'accounting_manager')
  loop
    -- One task per person per day. The unique guard is the title + assignee,
    -- so a re-run of the sweep never stacks duplicates on the Tasks page.
    if not exists (
      select 1 from task
      where assigned_to = v_assignee and title = v_title
        and coalesce(status,'') not in ('cancelled')
    ) then
      if not p_dry_run then
        insert into task (title, description, acceptance_criteria, due_date,
                          assigned_to, priority, source, task_type, status)
        values (v_title, v_desc,
                'Every item on today''s collections list is marked done, or set to a follow-up date with a reason.',
                v_date, v_assignee, case when v_overdue > 0 then 'high' else 'medium' end,
                'auto', 'collections', 'open');
      end if;
      v_created := v_created + 1;
    end if;
  end loop;

  return jsonb_build_object('work_date', v_date, 'items', v_total,
    'overdue', v_overdue, 'due_now', v_due_now, 'mastercare', v_mc,
    'tasks_created', v_created, 'dry_run', p_dry_run, 'title', v_title);
end $$;

-- ONE-STEP UNDO for supabase/migrations/20261125190000_rls_close_batch_b1_pay_period_tables.sql (Batch B1).
-- NOT in supabase/migrations on purpose, so a merge can never apply it. Run by hand only, in one transaction, and only on the
-- owner's say-so. It removes the policies, turns row security back off, gives signed-in logins back the three table
-- privileges that were taken away, and drops the two gate functions. No row is touched: row security never deletes data.

begin;

drop policy if exists pay_period_select_period_reader        on public.pay_period;
drop policy if exists pay_period_update_workforce_seat       on public.pay_period;
drop policy if exists pay_cycle_setting_select_workforce_seat on public.pay_cycle_setting;
drop policy if exists pay_cycle_setting_update_payroll_tier  on public.pay_cycle_setting;
drop policy if exists schedule_name_map_select_workforce_seat on public.schedule_name_map;
drop policy if exists schedule_name_map_insert_workforce_seat on public.schedule_name_map;
drop policy if exists schedule_name_map_update_workforce_seat on public.schedule_name_map;
drop policy if exists timesheet_recap_select_workforce_seat  on public.timesheet_recap;

alter table public.pay_cycle_setting disable row level security;
alter table public.pay_period        disable row level security;
alter table public.schedule_name_map disable row level security;
alter table public.timesheet_recap   disable row level security;

grant truncate, references, trigger
  on public.pay_cycle_setting, public.pay_period, public.schedule_name_map, public.timesheet_recap to authenticated;

drop function if exists public.can_read_pay_period_dates();
drop function if exists public.can_use_workforce_pay_tables();

do $check$
begin
  if exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace
              and c.relname in ('pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap') and c.relrowsecurity) then
    raise exception 'rollback self-check: row security is still on';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public'
              and tablename in ('pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap')) then
    raise exception 'rollback self-check: a policy is still present';
  end if;
end
$check$;

commit;

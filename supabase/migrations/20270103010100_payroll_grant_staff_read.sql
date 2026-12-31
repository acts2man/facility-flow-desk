-- Full Payroll grant (20270103010000): the granted login reads staff rows (pay rate included) like the payroll tier.
-- SELECT only; staff writes stay on the staff_editor view. One busy-table change per file.
set local lock_timeout = '3s';

create policy staff_select_payroll_grant on public.staff
  for select to authenticated using ((select public.payroll_full_grant_holder()));

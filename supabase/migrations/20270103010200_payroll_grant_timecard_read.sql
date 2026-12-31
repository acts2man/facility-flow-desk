-- Full Payroll grant (20270103010000): the granted login reads time cards like the payroll tier (Payout Preview).
-- SELECT only. One busy-table change per file.
set local lock_timeout = '3s';

create policy timecard_select_payroll_grant on public.timecard
  for select to authenticated using ((select public.payroll_full_grant_holder()));

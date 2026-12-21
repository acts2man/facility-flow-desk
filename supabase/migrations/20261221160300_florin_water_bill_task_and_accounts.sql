-- Florin County Water District: monthly "pay the water bill" task + the two accounts on the care-home pages.
--
-- Owner request (2026-12-21): the water bills for #15 Abounding Peace Elderly Care (7124 Hayward Drive) and
-- #30 Loving Legacy Senior Care (8216 Cotton Ball Way) have no autopay and must be paid by hand; pay early
-- every month so they are never late (bills are dated the 1st, due the 20th).
--
-- 1. One recurring task (existing recurring_task_template mechanism): accounting_manager role, backups on,
--    shared (first to finish clears it for all), created on the 5th (next work day if it is not one),
--    due 5 work days later (about the 12th). Covers both accounts. Not paused; the generator only acts on
--    today (Pacific), so the first copy appears Tue 2027-01-05. Writes task rows only.
-- 2. Two facility_utility_account rows (Operations > Utilities tab) with provider, account number, customer ID,
--    portal, payment method manual, no autopay, due day. NO login and NO password here: the repository is
--    public. Enter the login and password in the Utilities tab (the password goes in through the PIN-locked
--    credential field).
-- Money: nothing is paid or billed by this file.

insert into public.recurring_task_template
  (title, instructions, recipient_kind, recipient_role, include_backups, mode, cadence, month_day,
   non_work_day_rule, create_work_days_before, due_work_days, due_rule, task_department, priority,
   is_paused, start_date, created_by)
select 'Pay the Florin County Water District bills (both homes)',
       'Pay BOTH water accounts by hand on the Florin County Water District portal (fcwd.authoritypay.com); neither has autopay. '
       || '#15 Abounding Peace, 7124 Hayward Drive: account 158905-0 (customer ID 3235). '
       || '#30 Loving Legacy, 8216 Cotton Ball Way: account 194102-1 (customer ID 18042). '
       || 'Bills are dated the 1st and are due the 20th, so pay early to avoid a late fee. '
       || 'Check each balance for credits or adjustments before paying. Login and password: Operations > Utilities tab of each home.',
       'role', 'accounting_manager', true, 'shared', 'monthly_day', 5,
       'next', 0, 5, 'work_days', 'accounting', 'normal',
       false, date '2027-01-05', public.recurring_task_platform_owner()
 where not exists (
   select 1 from public.recurring_task_template x
    where x.title = 'Pay the Florin County Water District bills (both homes)');

insert into public.facility_utility_account
  (facility_id, utility_type, provider, account_number, portal_url, autopay, payment_method, due_day, status, notes)
select f.id, 'water', 'Florin County Water District', v.acct, 'https://fcwd.authoritypay.com', false, 'manual',
       '20th', 'active', v.note
  from (values
    ('edb9aad7-684d-4a6a-bbda-0fe854d9a463'::uuid, '158905-0',
     'Customer ID 3235. No autopay: pay by hand each month (recurring accounting task, created the 5th). Bills dated the 1st, due the 20th.'),
    ('a07a6cff-9439-43a0-a963-086afda53c75'::uuid, '194102-1',
     'Customer ID 18042. No autopay: pay by hand each month (recurring accounting task, created the 5th). Bills dated the 1st, due the 20th.')
  ) as v(fid, acct, note)
  join public.facility f on f.id = v.fid
 where not exists (
   select 1 from public.facility_utility_account a
    where a.facility_id = f.id and a.utility_type = 'water' and a.account_number = v.acct);

# Test overseer login: exact steps, statements and removal (NOT RUN: waiting for approval)

Test home: **#5 Abounding Peace III Elderly Care** (`df1ccc79-5604-445d-b804-bdac3b56adc7`). It has 5 active residents and no pilot overseer.

## Steps for Troy (plain)
1. Supabase dashboard > Authentication > Users > "Add user" > "Create new user".
2. Email: an inbox you control (for example a plus address of your own). Password: one you choose. Tick "Auto Confirm User". Do not send the password to anyone, and do not paste it in chat.
3. Tell Claude the email. Claude shows you the statements below filled in, you say yes, Claude runs them.

## Statements (run only after your yes; <EMAIL> and <UID> filled in from the new user)
```sql
-- 1. the CRM profile row is created by the sign-up trigger; activate it (admin-only fields, run as the database owner)
update public.user_profile set is_active = true, approval_status = 'approved', first_name = 'Test', last_name = 'Overseer'
 where email = '<EMAIL>';
-- 2. the role
insert into public.functional_assignment (user_email, assigned_role) values ('<EMAIL>', 'home_overseer');
-- 3. the one home
insert into public.user_facility_access (user_id, user_email, facility_id) values ('<UID>', '<EMAIL>', 'df1ccc79-5604-445d-b804-bdac3b56adc7');
-- 4. optional, Practice Home
insert into public.overseer_practice_access (user_id) values ('<UID>');
```
That is 1 changed row and 3 new rows in the live database, plus the sign-in user you create in the dashboard. It writes nothing else.

## Removal
```sql
delete from public.overseer_practice_access where user_id = '<UID>';
delete from public.user_facility_access where user_id = '<UID>';
delete from public.functional_assignment where lower(user_email) = lower('<EMAIL>');
delete from public.walkthrough where overseer_id = '<UID>';      -- only drafts exist before Dec 7; their answers go with them
update public.user_profile set is_active = false where email = '<EMAIL>';
```
Then Authentication > Users > the test user > Delete user. Anything the test login saves on a REAL resident (a note, a contact) is a real row and stays unless removed by hand; the MAR audit is append-only by design. So use it to look, not to save.

## What it would see
Home pages for #5 only. Resident pages say "Resident pages open soon" until the setting `resident_pages_open` is turned on. Then it lists the five residents of #5 (A. M., D. C., F. F., R. S., T. P.) and nobody else.

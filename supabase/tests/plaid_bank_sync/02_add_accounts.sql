-- Behaviour checks for 20261224201500_plaid_add_accounts.sql. Runs after 01_checks.sql: login 3333... is importing
-- with one account (2233, from 2026-12-25). Each check prints PASS or FAIL.
create or replace function pg_temp.ok(c boolean, label text) returns void language plpgsql as
$$ begin raise notice '%', case when coalesce(c,false) then 'PASS ' else 'FAIL ' end || label; end $$;

select pg_temp.ok(not has_function_privilege('authenticated','public.plaid_add_accounts(uuid,jsonb,boolean)','execute'), 'signed-in login cannot add accounts directly');
select pg_temp.ok(not has_function_privilege('anon','public.plaid_add_accounts(uuid,jsonb,boolean)','execute'), 'anon cannot add accounts');

create temp table before_rows as select plaid_account_id, bank_account_id, sync_from from public.plaid_item_account;
set role service_role;
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-y","bank_account_id":"44444444-4444-4444-4444-444444444444","sync_from":"2026-12-22"}]'::jsonb)->>'ok')::boolean,
  'an account already on the login is refused');
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-new","bank_account_id":"11111111-1111-1111-1111-111111111111","sync_from":"2026-12-26"}]'::jsonb)->>'ok')::boolean,
  'a CRM account already fed by this login is refused');
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-a","bank_account_id":"44444444-4444-4444-4444-444444444444","sync_from":"2026-12-22"},
    {"plaid_account_id":"acc-b","bank_account_id":"44444444-4444-4444-4444-444444444444","sync_from":"2026-12-22"}]'::jsonb)->>'ok')::boolean,
  'two bank accounts into one CRM account are refused');
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333', '[]'::jsonb)->>'ok')::boolean, 'an empty list is refused');
select pg_temp.ok((public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-new","bank_account_id":"44444444-4444-4444-4444-444444444444","sync_from":"2026-12-22"}]'::jsonb, true)->>'ok')::boolean
  and (select count(*) from public.plaid_item_account) = 1, 'a dry run checks and inserts nothing');
select pg_temp.ok((public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-new","bank_account_id":"44444444-4444-4444-4444-444444444444","mask":"3557","sync_from":"2026-12-22"}]'::jsonb)->>'added')::int = 1,
  'a new account is added');
reset role;
select pg_temp.ok((select count(*) from public.plaid_item_account) = 2, 'the login now has two accounts');
select pg_temp.ok(not exists (select * from before_rows except select plaid_account_id, bank_account_id, sync_from from public.plaid_item_account),
  'the account already importing is untouched');
select pg_temp.ok((select plaid_connected from public.bank_account where id = '44444444-4444-4444-4444-444444444444'), 'the new CRM account is marked connected');
update public.plaid_item set sync_enabled = false;
set role service_role;
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-z","bank_account_id":"22222222-2222-2222-2222-222222222222","sync_from":"2026-12-22"}]'::jsonb)->>'ok')::boolean,
  'a login that is not importing must use Choose accounts');
reset role;

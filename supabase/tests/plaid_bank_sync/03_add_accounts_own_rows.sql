-- Behaviour checks for 20261225081500_plaid_add_accounts_own_rows.sql (runs after 02_add_accounts.sql).
-- The live case of 2026-12-23: Add accounts read a new account's history (rows written) and then the save refused,
-- so the rows exist with no link. A retry must save, must not add the rows twice, and a real old feed must still block.
create or replace function pg_temp.ok(c boolean, label text) returns void language plpgsql as
$$ begin raise notice '%', case when coalesce(c,false) then 'PASS ' else 'FAIL ' end || label; end $$;

update public.plaid_item set sync_enabled = true where id = '33333333-3333-3333-3333-333333333333';
insert into public.bank_account (id, llc_id, bank_name, last_four) values
  ('55555555-5555-5555-5555-555555555555','LLC-0006','Wells Fargo','9090'),
  ('66666666-6666-6666-6666-666666666666','LLC-0010','Wells Fargo','9419');
-- left over from the failed save: two rows on 9090 dated the start date, no link
insert into public.bank_transaction (bank_account_id, llc_id, transaction_date, amount, direction, description, source, plaid_transaction_id, import_batch_id)
values ('55555555-5555-5555-5555-555555555555','LLC-0006','2026-12-22',169.91,'debit','COMCAST','plaid','wf-1','plaid-2026-12-23'),
       ('55555555-5555-5555-5555-555555555555','LLC-0006','2026-12-22',9.02,'debit','WAL-MART','plaid','wf-2','plaid-2026-12-23');
-- an OLD feed (a disconnected login, other Plaid ids) on 9419
insert into public.bank_transaction (bank_account_id, llc_id, transaction_date, amount, direction, description, source, plaid_transaction_id)
values ('66666666-6666-6666-6666-666666666666','LLC-0010','2026-12-20',50,'debit','OLD FEED','plaid','old-1');

set role service_role;
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"wf-9090","bank_account_id":"55555555-5555-5555-5555-555555555555","sync_from":"2026-12-22"}]'::jsonb, true)->>'ok')::boolean,
  'without own_ids the leftover rows still read as an earlier feed (old behaviour kept)');
select pg_temp.ok((public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"wf-9090","bank_account_id":"55555555-5555-5555-5555-555555555555","sync_from":"2026-12-22","own_ids":["wf-1","wf-2","wf-3"]}]'::jsonb, true)->>'ok')::boolean,
  'dry run: rows this add read are not an old feed');
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"wf-9090","bank_account_id":"55555555-5555-5555-5555-555555555555","sync_from":"2026-12-22","own_ids":["wf-1"]}]'::jsonb, true)->>'ok')::boolean,
  'a row on the account with an id this add did not read still blocks');
select pg_temp.ok(not (public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"wf-9419","bank_account_id":"66666666-6666-6666-6666-666666666666","sync_from":"2026-12-19","own_ids":["new-1"]}]'::jsonb, true)->>'ok')::boolean,
  'a real old feed overlapping the start date is still refused');
select pg_temp.ok((public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"wf-9419","bank_account_id":"66666666-6666-6666-6666-666666666666","sync_from":"2026-12-21","own_ids":["new-1"]}]'::jsonb, true)->>'ok')::boolean,
  'a start date after the old feed passes');
select pg_temp.ok((public.plaid_add_accounts('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"wf-9090","bank_account_id":"55555555-5555-5555-5555-555555555555","sync_from":"2026-12-22","own_ids":["wf-1","wf-2"]}]'::jsonb, false)->>'added')::int = 1,
  'the real save after the history read links the account');
select pg_temp.ok(public.plaid_ingest_transactions(
  '[{"plaid_transaction_id":"wf-1","bank_account_id":"55555555-5555-5555-5555-555555555555","date":"2026-12-22","amount":169.91,"description":"COMCAST"},
    {"plaid_transaction_id":"wf-2","bank_account_id":"55555555-5555-5555-5555-555555555555","date":"2026-12-22","amount":9.02,"description":"WAL-MART"}]'::jsonb,
  '[]'::jsonb, '[]'::jsonb, '{"55555555-5555-5555-5555-555555555555":"2026-12-22"}'::jsonb, false)->>'inserted' = '0',
  'reading the same rows again adds nothing');
reset role;
select pg_temp.ok((select count(*) from public.bank_transaction where bank_account_id = '55555555-5555-5555-5555-555555555555') = 2, 'still exactly two rows on 9090');
select pg_temp.ok((select plaid_connected from public.bank_account where id = '55555555-5555-5555-5555-555555555555'), '9090 is marked connected');

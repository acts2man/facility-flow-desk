-- Behaviour checks for 20261224141700_plaid_bank_sync.sql on the throwaway cluster. Each check prints PASS or FAIL.
create or replace function pg_temp.ok(c boolean, label text) returns void language plpgsql as
$$ begin raise notice '%', case when coalesce(c,false) then 'PASS ' else 'FAIL ' end || label; end $$;

-- helper to act as a signed-in login
create or replace function pg_temp.as_user(uid text) returns void language plpgsql as
$$ begin perform set_config('request.jwt.claim.sub', uid, false); end $$;

-- ── grants ──
select pg_temp.ok(not has_function_privilege('anon','public.plaid_credentials_status()','execute'), 'anon cannot read key status');
select pg_temp.ok(not has_function_privilege('anon','public.plaid_set_credentials(text,text,text)','execute'), 'anon cannot save keys');
select pg_temp.ok(not has_function_privilege('authenticated','public.plaid_get_credentials(text)','execute'), 'signed-in login cannot read keys');
select pg_temp.ok(not has_function_privilege('authenticated','public.plaid_ingest_transactions(jsonb,jsonb,jsonb,jsonb,boolean)','execute'), 'signed-in login cannot write Plaid rows');
select pg_temp.ok(not has_function_privilege('authenticated','public.plaid_save_sync_state(uuid,text,text,text,jsonb)','execute'), 'signed-in login cannot change sync state');
select pg_temp.ok(has_function_privilege('service_role','public.plaid_ingest_transactions(jsonb,jsonb,jsonb,jsonb,boolean)','execute'), 'service role can write Plaid rows');
select pg_temp.ok(not has_table_privilege('authenticated','public.plaid_item','select'), 'signed-in login cannot read plaid_item');

-- ── keys: only an admin saves; nobody reads a value back ──
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
do $$ begin perform public.plaid_set_credentials('sandbox','abcdefghij1234','secretsecret1234');
  perform pg_temp.ok(false,'staff saved keys'); exception when insufficient_privilege then perform pg_temp.ok(true,'staff refused saving keys'); end $$;
do $$ begin perform public.plaid_credentials_status();
  perform pg_temp.ok(false,'staff read key status'); exception when insufficient_privilege then perform pg_temp.ok(true,'staff refused key status'); end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.ok((public.plaid_set_credentials('sandbox','abcdefghij1234','secretsecret1234')->>'sandbox')::boolean, 'admin saves sandbox key');
do $$ begin perform public.plaid_set_credentials('sandbox','bad id!','x');
  perform pg_temp.ok(false,'junk key accepted'); exception when invalid_parameter_value then perform pg_temp.ok(true,'junk key refused'); end $$;
select pg_temp.ok(not (public.plaid_credentials_status() ? 'secret'), 'status carries no secret value');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.ok((public.plaid_credentials_status()->>'can_manage')::boolean = false, 'finance seat sees status, cannot manage');
select pg_temp.ok(jsonb_typeof(public.plaid_connection_overview()) = 'array', 'finance seat reads overview');
reset role;
select pg_temp.ok((public.plaid_get_credentials('sandbox')->>'secret') = 'secretsecret1234', 'service path reads the stored key');

-- ── ingest ──
set role service_role;
-- dry run: nothing written
select pg_temp.ok((r->>'matched_existing')::int = 2 and (r->>'inserted')::int = 2 and (r->>'before_start_date')::int = 1
   and (r->>'pending_skipped')::int = 1 and (r->>'not_mapped')::int = 1,
   'dry run counts: 2 matched, 2 new, 1 before start, 1 pending, 1 unmapped')
from (select public.plaid_ingest_transactions($j$[
  {"plaid_transaction_id":"p1","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p2","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p3","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123 CARD 1234"},
  {"plaid_transaction_id":"p4","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":-90.5,"description":"ZELLE FROM X"},
  {"plaid_transaction_id":"p5","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-15","amount":10,"description":"BEFORE START"},
  {"plaid_transaction_id":"p6","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":11,"description":"PENDING","pending":true},
  {"plaid_transaction_id":"p7","bank_account_id":"22222222-2222-2222-2222-222222222222","date":"2026-12-23","amount":12,"description":"NOT MAPPED"}
]$j$::jsonb, '[]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, true) r) x;
select pg_temp.ok((select count(*) from public.bank_transaction where source = 'plaid') = 0, 'dry run wrote nothing');

-- real run
select public.plaid_ingest_transactions($j$[
  {"plaid_transaction_id":"p1","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p2","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p3","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123 CARD 1234"},
  {"plaid_transaction_id":"p4","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":-90.5,"description":"ZELLE FROM X"},
  {"plaid_transaction_id":"p4","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":-90.5,"description":"ZELLE FROM X"}
]$j$::jsonb, '[]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false);
select pg_temp.ok((select count(*) from public.bank_transaction where transaction_date = '2026-12-22' and amount = 25) = 3,
  'two identical manual charges claimed, third same-day charge added (3 rows, not 5)');
select pg_temp.ok((select count(*) from public.bank_transaction where category_id is not null and source = 'plaid' and notes = 'coded by Desiree' and status = 'coded') = 1,
  'claimed manual row keeps its coding, notes and status');
select pg_temp.ok((select card_last_four from public.bank_transaction where plaid_transaction_id = 'p3') = '1234', 'card last 4 parsed on a new row');
select pg_temp.ok((select direction || amount::text from public.bank_transaction where plaid_transaction_id = 'p4') = 'credit90.5', 'Plaid negative = money in, stored as credit 90.5');
select pg_temp.ok((select count(*) from public.bank_transaction where plaid_transaction_id = 'p4') = 1, 'same Plaid id twice in one batch = one row');
select pg_temp.ok((select import_batch_id like 'plaid-%' and status = 'pending_coding' and statement_month = '2026-12' from public.bank_transaction where plaid_transaction_id = 'p4'), 'new row: plaid batch id, pending_coding, statement month');
select pg_temp.ok((select count(*) from public.bank_transaction where description = 'MOBILE DEPOSIT' and source = 'csv') = 1, 'unrelated manual row untouched');
-- re-run is a no-op
select pg_temp.ok((r->>'already_in_crm')::int = 4 and (r->>'inserted')::int = 0, 're-running the same sync adds nothing')
from (select public.plaid_ingest_transactions($j$[
  {"plaid_transaction_id":"p1","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p2","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p3","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"},
  {"plaid_transaction_id":"p4","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":-90.5,"description":"ZELLE FROM X"}
]$j$::jsonb, '[]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false) r) x;
-- removed: flagged once, never deleted
select public.plaid_ingest_transactions('[]'::jsonb, '["p4"]'::jsonb, '[]'::jsonb, '{}'::jsonb, false);
select public.plaid_ingest_transactions('[]'::jsonb, '["p4"]'::jsonb, '[]'::jsonb, '{}'::jsonb, false);
select pg_temp.ok((select count(*) from public.bank_transaction where plaid_transaction_id = 'p4' and notes like '%bank removed%'
   and notes not like '%bank removed%bank removed%') = 1, 'removed transaction kept with one note');
-- re-sent under a new id: the old row moves, no second row
select public.plaid_ingest_transactions('[{"plaid_transaction_id":"p4b","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":-90.5,"description":"ZELLE FROM X"}]'::jsonb,
  '[]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false);
select pg_temp.ok((select count(*) from public.bank_transaction where transaction_date = '2026-12-23' and amount = 90.5) = 1
  and exists (select 1 from public.bank_transaction where plaid_transaction_id = 'p4b' and notes like '%re-sent%'),
  'removed then re-sent under a new id moves the old row (no second row)');
-- a removed row someone already coded is never taken over by a new transaction with the same amount
select public.plaid_ingest_transactions('[{"plaid_transaction_id":"p5","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":40,"description":"CODED THEN REMOVED"}]'::jsonb,
  '[]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false);
select public.plaid_ingest_transactions('[]'::jsonb, '["p5"]'::jsonb, '[]'::jsonb, '{}'::jsonb, false);
reset role;
update public.bank_transaction set status = 'coded' where plaid_transaction_id = 'p5';
set role service_role;
select pg_temp.ok((select (r->>'inserted')::int = 1 and (r->>'resent_moved')::int = 0 from (select public.plaid_ingest_transactions(
  '[{"plaid_transaction_id":"p5b","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-23","amount":40,"description":"NEW SAME AMOUNT"}]'::jsonb,
  '[]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false) r) x)
  and exists (select 1 from public.bank_transaction where plaid_transaction_id = 'p5' and status = 'coded'),
  'a coded removed row keeps its id; the new transaction is its own row');
-- a removal and a re-send in the same batch: the preview says the same as the real run
select pg_temp.ok((select (r->>'resent_moved')::int = 1 and (r->>'inserted')::int = 0 from (select public.plaid_ingest_transactions(
  '[{"plaid_transaction_id":"p3b","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":25,"description":"SAFEWAY #123"}]'::jsonb,
  '["p3"]'::jsonb, '[]'::jsonb, '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, true) r) x),
  'dry run of remove + re-send in one batch reports a move, not a new row');
-- modified: a changed amount gets one note, coding untouched
select public.plaid_ingest_transactions('[]'::jsonb, '[]'::jsonb,
  '[{"plaid_transaction_id":"p1","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":26,"description":"SAFEWAY"}]'::jsonb,
  '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false);
select public.plaid_ingest_transactions('[]'::jsonb, '[]'::jsonb,
  '[{"plaid_transaction_id":"p1","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-22","amount":26,"description":"SAFEWAY"}]'::jsonb,
  '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false);
select pg_temp.ok((select amount = 25 and (length(notes) - length(replace(notes, 'bank changed', ''))) / length('bank changed') = 1
  from public.bank_transaction where plaid_transaction_id = 'p1'), 'bank-changed row keeps its amount and gets one note');
-- modified: a pending row that posts under the same id is added
select public.plaid_ingest_transactions('[{"plaid_transaction_id":"p9","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-24","amount":7,"description":"POSTED LATER"}]'::jsonb,
  '[]'::jsonb, '[{"plaid_transaction_id":"p9","bank_account_id":"11111111-1111-1111-1111-111111111111","date":"2026-12-24","amount":7,"description":"POSTED LATER"}]'::jsonb,
  '{"11111111-1111-1111-1111-111111111111":"2026-12-22"}'::jsonb, false);
select pg_temp.ok((select count(*) from public.bank_transaction where plaid_transaction_id = 'p9') = 1, 'pending row posted under the same id is added once');
reset role;

-- ── manual import over the feed is refused, earlier days still import ──
insert into public.plaid_item (id, plaid_item_id, institution_name, environment) values ('33333333-3333-3333-3333-333333333333','item-x','Wells Fargo','production');
insert into public.plaid_item_account (plaid_item_uuid, plaid_account_id, bank_account_id, mask, sync_from)
  values ('33333333-3333-3333-3333-333333333333','acc-x','11111111-1111-1111-1111-111111111111','2233','2026-12-22'),
         ('33333333-3333-3333-3333-333333333333','acc-x2','22222222-2222-2222-2222-222222222222','3809','2026-12-22');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
do $$ begin insert into public.bank_transaction (bank_account_id, transaction_date, amount, direction, description)
  values ('22222222-2222-2222-2222-222222222222','2026-12-23',6,'debit','MAPPED NOT STARTED');
  perform pg_temp.ok(true,'csv row still imports while the login is mapped but not started');
  exception when others then perform pg_temp.ok(false,'mapped-not-started refused: ' || sqlerrm); end $$;
reset role;
update public.plaid_item set sync_enabled = true where id = '33333333-3333-3333-3333-333333333333';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
do $$ begin insert into public.bank_transaction (bank_account_id, transaction_date, amount, direction, description)
  values ('11111111-1111-1111-1111-111111111111','2026-12-23',5,'debit','LATE CSV');
  perform pg_temp.ok(false,'csv row over the feed accepted');
  exception when check_violation then perform pg_temp.ok(true,'csv row dated on/after the feed start refused'); end $$;
do $$ begin insert into public.bank_transaction (bank_account_id, transaction_date, amount, direction, description)
  values ('11111111-1111-1111-1111-111111111111','2026-12-21',5,'debit','EARLY CSV');
  perform pg_temp.ok(true,'csv row before the feed start still imports');
  exception when others then perform pg_temp.ok(false,'csv row before the feed start refused: ' || sqlerrm); end $$;
do $$ begin insert into public.bank_transaction (bank_account_id, transaction_date, amount, direction, description)
  values ('44444444-4444-4444-4444-444444444444','2026-12-23',5,'debit','OTHER ACCOUNT');
  perform pg_temp.ok(true,'csv row on an account not on the feed still imports');
  exception when others then perform pg_temp.ok(false,'other account refused'); end $$;
do $$ begin update public.bank_transaction set source = 'csv' where plaid_transaction_id = 'p4b';
  perform pg_temp.ok(false,'browser changed source'); exception when insufficient_privilege or check_violation then perform pg_temp.ok(true,'browser still cannot change Plaid columns'); end $$;
reset role;

-- after a disconnect the block still holds (feed rows exist), and a new mapping cannot start on a covered day
delete from public.plaid_item where id = '33333333-3333-3333-3333-333333333333';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
do $$ begin insert into public.bank_transaction (bank_account_id, transaction_date, amount, direction, description)
  values ('11111111-1111-1111-1111-111111111111','2026-12-23',5,'debit','AFTER DISCONNECT');
  perform pg_temp.ok(false,'csv over old feed days accepted after disconnect');
  exception when check_violation then perform pg_temp.ok(true,'csv over old feed days still refused after disconnect'); end $$;
do $$ begin update public.bank_transaction set transaction_date = '2026-12-23' where description = 'EARLY CSV';
  perform pg_temp.ok(false,'moving a csv row into feed days accepted');
  exception when check_violation then perform pg_temp.ok(true,'moving a csv row into feed days refused'); end $$;
do $$ begin insert into public.bank_transaction (bank_account_id, transaction_date, amount, direction, description)
  values ('11111111-1111-1111-1111-111111111111','2026-12-28',5,'debit','BACK TO DOWNLOADS');
  perform pg_temp.ok(true,'after a disconnect, csv rows after the last feed day import again');
  exception when others then perform pg_temp.ok(false,'csv after last feed day refused: ' || sqlerrm); end $$;
do $$ begin update public.bank_transaction set description = 'EDITED', transaction_date = transaction_date where description = 'BACK TO DOWNLOADS';
  perform pg_temp.ok(true,'an edit that does not move a csv row is never refused');
  exception when others then perform pg_temp.ok(false,'unchanged-date edit refused: ' || sqlerrm); end $$;
reset role;
insert into public.plaid_item (id, plaid_item_id, institution_name, environment) values ('33333333-3333-3333-3333-333333333333','item-y','Wells Fargo','production');
set role service_role;
select pg_temp.ok(not (public.plaid_save_mapping('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-y","bank_account_id":"11111111-1111-1111-1111-111111111111","sync_from":"2026-12-23"}]'::jsonb)->>'ok')::boolean,
  'reconnected login cannot start on a day the old feed already covered');
select pg_temp.ok((public.plaid_save_mapping('33333333-3333-3333-3333-333333333333',
  '[{"plaid_account_id":"acc-y","bank_account_id":"11111111-1111-1111-1111-111111111111","mask":"2233","sync_from":"2026-12-25"}]'::jsonb)->>'ok')::boolean, 'mapping after the covered days saves');
select pg_temp.ok((select count(*) from public.plaid_item_account) = 1, 'saving again replaces the mapping (one row)');
reset role;
update public.plaid_item set sync_enabled = true;
-- sync state
set role service_role;
select public.plaid_save_sync_state('33333333-3333-3333-3333-333333333333','cur-1','active',null,'{"inserted":1}'::jsonb);
select public.plaid_save_sync_state('33333333-3333-3333-3333-333333333333',null,'login_required','ITEM_LOGIN_REQUIRED',null);
select pg_temp.ok((select sync_cursor = 'cur-1' and status = 'login_required' and last_synced_at is not null from public.plaid_item), 'failed sync keeps the old cursor');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.ok((public.plaid_connection_overview()->0->'accounts'->0->>'last_four') = '2233' and position('token' in public.plaid_connection_overview()::text) = 0,
  'overview lists the mapped account and no token');
reset role;

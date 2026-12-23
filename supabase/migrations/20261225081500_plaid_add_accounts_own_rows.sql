-- Plaid "Add accounts": the save step was refused by the rows its own history read had just written.
--
-- What happened (2026-12-23): Add accounts checks, then reads the new accounts' history (rows are written), then saves
-- the links. The save re-ran the "feed already wrote this account through X" check, saw those fresh rows dated on the
-- start date, and refused. The rows stayed (14 of them); the links did not save. A retry hit the same refusal.
--
-- Fix: each new row may carry own_ids, the Plaid transaction ids the edge function read for that account in this add.
-- Rows with those ids are left out of that check. Rows written by any other read (an old, disconnected login) have
-- other ids and are still refused. Same signature, same grants; plaid-bank passes own_ids from a read it makes before
-- the dry-run check, so a retry after a failed save also passes.
create or replace function public.plaid_add_accounts(p_item uuid, p_rows jsonb, p_dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_row  jsonb;
  v_last date;
  v_acct uuid;
  v_from date;
  n      int := 0;
begin
  perform 1 from plaid_item where id = p_item for update;
  if not exists (select 1 from plaid_item where id = p_item and environment = 'production' and sync_enabled) then
    return jsonb_build_object('ok', false, 'error', 'Accounts can be added only to a production login that is already importing.');
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Pick at least one new account to import.');
  end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_acct := (v_row->>'bank_account_id')::uuid;
    v_from := (v_row->>'sync_from')::date;
    if v_from is null then
      return jsonb_build_object('ok', false, 'error', 'Every new account needs a start date.');
    end if;
    if not exists (select 1 from bank_account where id = v_acct and active) then
      return jsonb_build_object('ok', false, 'error', 'An account choice is not an active CRM bank account.');
    end if;
    if exists (select 1 from plaid_item_account a where a.plaid_item_uuid = p_item
                and (a.bank_account_id = v_acct or a.plaid_account_id = v_row->>'plaid_account_id')) then
      return jsonb_build_object('ok', false, 'error', 'One of those accounts is already on this login.');
    end if;
    if exists (select 1 from plaid_item_account a where a.bank_account_id = v_acct and a.plaid_item_uuid <> p_item) then
      return jsonb_build_object('ok', false, 'error', 'One of those CRM accounts is already fed by another bank login.');
    end if;
    -- Rows this same add already read in (their Plaid ids are in own_ids) are not an old feed: a save after the history
    -- read, or a retry after a save that failed, must not be refused by its own rows. Any other feed row still counts.
    select max(t.transaction_date) into v_last
      from bank_transaction t
     where t.bank_account_id = v_acct and t.source = 'plaid'
       and not coalesce(jsonb_typeof(v_row->'own_ids') = 'array' and (v_row->'own_ids') ? t.plaid_transaction_id, false);
    if v_last is not null and v_from <= v_last then
      return jsonb_build_object('ok', false, 'error',
        'The feed already brought in this account through ' || to_char(v_last, 'Mon DD, YYYY')
        || '. Pick a start date after that.');
    end if;
  end loop;
  if (select count(distinct v->>'bank_account_id') from jsonb_array_elements(p_rows) v) <> jsonb_array_length(p_rows)
     or (select count(distinct v->>'plaid_account_id') from jsonb_array_elements(p_rows) v) <> jsonb_array_length(p_rows) then
    return jsonb_build_object('ok', false, 'error', 'Two bank accounts point at the same CRM account.');
  end if;
  if p_dry_run then
    return jsonb_build_object('ok', true, 'added', 0, 'dry_run', true);
  end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    insert into plaid_item_account (plaid_item_uuid, plaid_account_id, bank_account_id, mask, plaid_name, sync_from)
    values (p_item, v_row->>'plaid_account_id', (v_row->>'bank_account_id')::uuid, nullif(v_row->>'mask', ''),
            nullif(v_row->>'plaid_name', ''), (v_row->>'sync_from')::date);
    update bank_account set plaid_connected = true where id = (v_row->>'bank_account_id')::uuid;
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'added', n);
end
$fn$;

revoke all on function public.plaid_add_accounts(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.plaid_add_accounts(uuid, jsonb, boolean) to service_role;

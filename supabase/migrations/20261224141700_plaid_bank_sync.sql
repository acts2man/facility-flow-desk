-- Plaid live bank feeds, step 2: the database half of the sync.
--
-- Builds on 20261120161205_plaid_live_feed_prep.sql (plaid_item, plaid_item_account, Vault token store,
-- bank_transaction.plaid_transaction_id / source / pending) and 20261120163628 (browser cannot set those columns).
-- The edge function plaid-bank (supabase/functions/plaid-bank) is the only caller of the service-role functions here.
--
-- What it adds:
--   1. plaid_item.environment, plaid_item.last_sync_summary, plaid_item_account.sync_from (both tables are empty on
--      live, 0 rows read 2026-12-23, so NOT NULL columns need no backfill).
--   2. Plaid keys in Vault, set from the CRM (no dashboard): plaid_set_credentials() for a platform admin
--      (is_exec()), plaid_credentials_status() (yes/no only, never a value), plaid_get_credentials() service role only.
--   3. plaid_ingest_transactions(rows, dry_run): the ONE writer of Plaid rows into bank_transaction.
--      - only posted rows (pending rows are never written);
--      - a row dated before its account's sync_from is skipped (manual imports cover those days);
--      - a Plaid id already in bank_transaction is skipped (re-running a sync is safe; unique index too);
--      - otherwise an UNCLAIMED manual (csv) row on the same account, date, amount and direction is CLAIMED: it gets
--        the Plaid id and source 'plaid', and its coding, vendor, notes and status are left exactly as they were.
--        One Plaid row claims at most one csv row, so two identical same-day charges stay two rows;
--      - otherwise a new row is inserted, status pending_coding, import_batch_id 'plaid-<Pacific date>'.
--      - a transaction the bank later removes is NEVER deleted here: the row gets a note so a person checks it.
--   4. plaid_save_sync_state(): stores the cursor / status / summary after a sync (service role only).
--   5. plaid_connection_overview(): what the Bank Connections page shows (no token, no key), finance seats only.
--   6. Cron job plaid-bank-sync-daily (6:17 AM Pacific in winter, 14:17 UTC): asks plaid-bank to sync every
--      production login once a day. With no login connected it does nothing.
--
-- Who can read / write (secure by default):
--   * No new table. plaid_item / plaid_item_account stay RLS-on with no policy and no client grant.
--   * plaid_set_credentials: active platform admin only (is_exec(): today the four executive seats). Writes Vault only.
--   * plaid_credentials_status / plaid_connection_overview: active platform admin, or can_use_billing_money_tables()
--     (the seats that already read bank_transaction). Returns yes/no flags, names, dates and counts. No secret.
--   * plaid_get_credentials, plaid_ingest_transactions, plaid_save_sync_state: service_role only (PUBLIC, anon and
--     authenticated revoked).
-- Proof: bash scripts/verify-plaid-bank-sync-sql.sh (throwaway PostgreSQL, real anon / authenticated / service_role).

-- ── 1. columns ──────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.plaid_item
  add column if not exists environment text not null default 'production',
  add column if not exists last_sync_summary jsonb,
  add column if not exists sync_enabled boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'plaid_item_environment_check') then
    alter table public.plaid_item
      add constraint plaid_item_environment_check check (environment in ('sandbox', 'production'));
  end if;
end
$$;

alter table public.plaid_item_account
  add column if not exists sync_from date not null default ((now() at time zone 'America/Los_Angeles')::date);

comment on column public.plaid_item.environment is
  'sandbox or production: which Plaid host and key this login uses. The daily sync only reads production logins.';
comment on column public.plaid_item.sync_enabled is
  'False until a person has looked at the first preview and pressed Start importing. The daily sync skips it until then.';
comment on column public.plaid_item_account.sync_from is
  'First bank date the Plaid feed writes for this account. Earlier days come from the manual imports.';

-- ── 2. keys in Vault ────────────────────────────────────────────────────────────────────────────────────────────
-- Secret names: plaid_client_id, plaid_secret_sandbox, plaid_secret_production.
create or replace function public.plaid_set_credentials(p_environment text, p_client_id text, p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_name text;
  v_id   uuid;
begin
  if not public.is_exec() then
    raise exception 'Only an administrator can save the Plaid keys' using errcode = '42501';
  end if;
  if p_environment not in ('sandbox', 'production') then
    raise exception 'environment must be sandbox or production' using errcode = '22023';
  end if;
  if p_client_id is not null and btrim(p_client_id) <> '' then
    if btrim(p_client_id) !~ '^[A-Za-z0-9]{10,64}$' then
      raise exception 'That does not look like a Plaid client id' using errcode = '22023';
    end if;
    select id into v_id from vault.secrets where name = 'plaid_client_id';
    if v_id is null then
      perform vault.create_secret(btrim(p_client_id), 'plaid_client_id', 'Plaid client id (service role reads it)');
    else
      perform vault.update_secret(v_id, btrim(p_client_id));
    end if;
  end if;
  if p_secret is not null and btrim(p_secret) <> '' then
    if btrim(p_secret) !~ '^[A-Za-z0-9]{10,64}$' then
      raise exception 'That does not look like a Plaid secret' using errcode = '22023';
    end if;
    v_name := 'plaid_secret_' || p_environment;
    v_id := null;
    select id into v_id from vault.secrets where name = v_name;
    if v_id is null then
      perform vault.create_secret(btrim(p_secret), v_name, 'Plaid ' || p_environment || ' secret (service role reads it)');
    else
      perform vault.update_secret(v_id, btrim(p_secret));
    end if;
  end if;
  return public.plaid_credentials_status();
end
$fn$;

create or replace function public.plaid_credentials_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not (public.is_exec() or public.can_use_billing_money_tables()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'client_id',  exists (select 1 from vault.secrets where name = 'plaid_client_id'),
    'sandbox',    exists (select 1 from vault.secrets where name = 'plaid_secret_sandbox'),
    'production', exists (select 1 from vault.secrets where name = 'plaid_secret_production'),
    'can_manage', public.is_exec()
  );
end
$fn$;

create or replace function public.plaid_get_credentials(p_environment text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'client_id', (select decrypted_secret from vault.decrypted_secrets where name = 'plaid_client_id'),
    'secret',    (select decrypted_secret from vault.decrypted_secrets where name = 'plaid_secret_' || p_environment)
  );
$fn$;

-- ── 3. the one writer of Plaid rows ─────────────────────────────────────────────────────────────────────────────
-- p_rows: [{ plaid_transaction_id, bank_account_id, date, amount (Plaid sign: positive = money out), pending,
--            description, merchant_name, check_number }]
-- p_removed: [plaid_transaction_id, ...]
-- p_modified: rows in the p_rows shape that the bank CHANGED after sending them. A changed row already in the CRM gets a
--   note (its coding is never touched); the caller also passes posted modified rows in p_rows so one not yet in the CRM
--   (a pending row that posted under the same id) is added the normal way.
-- p_sync_from: { "<bank_account_id>": "YYYY-MM-DD", ... } (the mapping's sync_from; a missing account = skipped)
create or replace function public.plaid_ingest_transactions(
  p_rows jsonb, p_removed jsonb, p_modified jsonb, p_sync_from jsonb, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_row      jsonb;
  v_pid      text;
  v_acct     uuid;
  v_llc      text;
  v_date     date;
  v_from     date;
  v_amt      numeric;
  v_dir      text;
  v_desc     text;
  v_card     text;
  v_claim    uuid;
  v_batch    text := 'plaid-' || to_char((now() at time zone 'America/Los_Angeles')::date, 'YYYY-MM-DD');
  v_today    text := to_char((now() at time zone 'America/Los_Angeles')::date, 'YYYY-MM-DD');
  n_inserted int := 0; n_claimed int := 0; n_already int := 0; n_before int := 0; n_pending int := 0;
  n_unmapped int := 0; n_bad int := 0; n_removed int := 0; n_changed int := 0; n_resent int := 0;
  v_note     text;
  v_old      record;
  v_claimed  jsonb := '[]'::jsonb;
  v_new      jsonb := '[]'::jsonb;
  v_claimed_ids uuid[] := '{}';
  v_removed_ids text[] := '{}';
  v_sample_resent jsonb := '[]'::jsonb;
  v_seen     text[] := '{}';
begin
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' or jsonb_typeof(coalesce(p_removed, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_modified, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_sync_from, '{}'::jsonb)) <> 'object' then
    raise exception 'p_rows, p_removed and p_modified must be arrays, p_sync_from an object' using errcode = '22023';
  end if;

  -- The bank removed a posted transaction: never delete, leave a note once. Done first, so a transaction removed and
  -- re-sent under a new id in the same batch is recognised below.
  for v_pid in select jsonb_array_elements_text(coalesce(p_removed, '[]'::jsonb)) loop
    v_removed_ids := v_removed_ids || v_pid;
    if exists (select 1 from bank_transaction where plaid_transaction_id = v_pid
                and coalesce(notes, '') not like '%[Plaid: bank removed this transaction%') then
      n_removed := n_removed + 1;
      if not p_dry_run then
        update bank_transaction
           set notes = btrim(coalesce(notes, '') || ' [Plaid: bank removed this transaction on ' || v_today
                             || '. Check it before coding.]')
         where plaid_transaction_id = v_pid;
      end if;
    end if;
  end loop;

  -- The bank changed a transaction already in the CRM: leave a note once per change, never overwrite it.
  for v_row in select * from jsonb_array_elements(coalesce(p_modified, '[]'::jsonb)) loop
    v_pid := nullif(btrim(v_row->>'plaid_transaction_id'), '');
    v_date := nullif(v_row->>'date', '')::date;
    v_amt  := nullif(v_row->>'amount', '')::numeric;
    if v_pid is null or v_date is null or v_amt is null or coalesce((v_row->>'pending')::boolean, false) then continue; end if;
    v_dir := case when v_amt > 0 then 'debit' else 'credit' end;
    select id, transaction_date, amount, direction, notes into v_old from bank_transaction where plaid_transaction_id = v_pid;
    if not found then continue; end if;
    if v_old.transaction_date = v_date and abs(v_old.amount - abs(v_amt)) < 0.005 and v_old.direction = v_dir then continue; end if;
    v_note := '[Plaid: bank changed this transaction to ' || to_char(v_date, 'YYYY-MM-DD') || ' ' || v_dir || ' '
              || to_char(abs(v_amt), 'FM999999990.00') || '. Check it.]';
    if position(v_note in coalesce(v_old.notes, '')) > 0 then continue; end if;
    n_changed := n_changed + 1;
    if not p_dry_run then
      update bank_transaction set notes = btrim(coalesce(notes, '') || ' ' || v_note) where id = v_old.id;
    end if;
  end loop;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_pid  := nullif(btrim(v_row->>'plaid_transaction_id'), '');
    v_acct := nullif(v_row->>'bank_account_id', '')::uuid;
    v_date := nullif(v_row->>'date', '')::date;
    v_amt  := nullif(v_row->>'amount', '')::numeric;
    v_desc := nullif(btrim(coalesce(v_row->>'description', '')), '');

    if coalesce((v_row->>'pending')::boolean, false) then n_pending := n_pending + 1; continue; end if;
    if v_pid is null or v_acct is null or v_date is null or v_amt is null or v_desc is null or v_amt = 0 then
      n_bad := n_bad + 1; continue;
    end if;
    v_from := nullif(p_sync_from->>(v_acct::text), '')::date;
    if v_from is null then n_unmapped := n_unmapped + 1; continue; end if;
    if v_date < v_from then n_before := n_before + 1; continue; end if;
    if v_pid = any (v_seen) or exists (select 1 from bank_transaction where plaid_transaction_id = v_pid) then
      n_already := n_already + 1; continue;
    end if;
    v_seen := v_seen || v_pid;

    v_dir := case when v_amt > 0 then 'debit' else 'credit' end;
    v_amt := abs(v_amt);

    -- Re-sent: the bank removed a feed row and sent it again under a new id. Move the old row to the new id.
    select bt.id into v_claim
      from bank_transaction bt
     where bt.bank_account_id = v_acct and bt.transaction_date = v_date and abs(bt.amount - v_amt) < 0.005
       and bt.direction = v_dir and bt.source = 'plaid' and bt.status = 'pending_coding'
       and (bt.plaid_transaction_id = any (v_removed_ids)
            or coalesce(bt.notes, '') like '%[Plaid: bank removed this transaction%')
       and coalesce(bt.notes, '') not like '%[Plaid: bank re-sent this transaction%'
       and not (bt.id = any (v_claimed_ids))
     order by bt.created_at, bt.id
     limit 1
     for update;
    if v_claim is not null then
      v_claimed_ids := v_claimed_ids || v_claim;
      n_resent := n_resent + 1;
      if jsonb_array_length(v_sample_resent) < 25 then
        v_sample_resent := v_sample_resent || jsonb_build_object('bank_transaction_id', v_claim, 'date', v_date,
                                                                 'amount', v_amt, 'direction', v_dir);
      end if;
      if not p_dry_run then
        update bank_transaction
           set plaid_transaction_id = v_pid,
               notes = btrim(coalesce(notes, '') || ' [Plaid: bank re-sent this transaction on ' || v_today || '.]')
         where id = v_claim;
      end if;
      continue;
    end if;

    -- Claim one unclaimed manual row with the same account, date, amount and direction.
    select bt.id into v_claim
      from bank_transaction bt
     where bt.bank_account_id = v_acct
       and bt.transaction_date = v_date
       and abs(bt.amount - v_amt) < 0.005
       and bt.direction = v_dir
       and bt.plaid_transaction_id is null
       and bt.source = 'csv'
       and not (bt.id = any (v_claimed_ids))
     order by bt.import_seq, bt.created_at, bt.id
     limit 1
     for update;

    if v_claim is not null then
      v_claimed_ids := v_claimed_ids || v_claim;
      n_claimed := n_claimed + 1;
      if jsonb_array_length(v_claimed) < 25 then
        v_claimed := v_claimed || jsonb_build_object('bank_transaction_id', v_claim, 'date', v_date, 'amount', v_amt,
                                                     'direction', v_dir, 'description', left(v_desc, 120));
      end if;
      if not p_dry_run then
        update bank_transaction
           set plaid_transaction_id = v_pid, source = 'plaid'
         where id = v_claim;
      end if;
      continue;
    end if;

    select llc_id into v_llc from bank_account where id = v_acct;
    if not found then n_unmapped := n_unmapped + 1; continue; end if;
    v_card := coalesce(nullif(v_row->>'card_last_four', ''), substring(v_desc from 'CARD\s+(\d{4})'));

    n_inserted := n_inserted + 1;
    if jsonb_array_length(v_new) < 25 then
      v_new := v_new || jsonb_build_object('date', v_date, 'amount', v_amt, 'direction', v_dir,
                                           'description', left(v_desc, 120));
    end if;
    if not p_dry_run then
      insert into bank_transaction (
        bank_account_id, llc_id, transaction_date, amount, direction, description, vendor_name, check_number,
        card_last_four, statement_month, status, import_batch_id, import_seq, plaid_transaction_id, source, pending)
      values (
        v_acct, v_llc, v_date, v_amt, v_dir, left(v_desc, 1000), nullif(left(v_row->>'merchant_name', 200), ''),
        nullif(left(v_row->>'check_number', 40), ''), v_card, to_char(v_date, 'YYYY-MM'), 'pending_coding',
        v_batch, 0, v_pid, 'plaid', false);
    end if;
  end loop;

  return jsonb_build_object(
    'dry_run', p_dry_run, 'import_batch_id', v_batch,
    'inserted', n_inserted, 'matched_existing', n_claimed, 'already_in_crm', n_already,
    'before_start_date', n_before, 'pending_skipped', n_pending, 'not_mapped', n_unmapped,
    'unreadable', n_bad, 'removed_flagged', n_removed, 'changed_flagged', n_changed, 'resent_moved', n_resent,
    'sample_new', v_new, 'sample_matched', v_claimed, 'sample_resent', v_sample_resent);
end
$fn$;

-- ── 3b. saving which CRM account each bank account feeds (atomic) ─────────────────────────────────────────────
-- p_rows: [{ plaid_account_id, bank_account_id, mask, plaid_name, sync_from }]. Replaces the login's mapping in one
-- transaction. Refused while the login is importing, and refused for a start date on or before the last day the feed
-- already wrote for that account (a reconnected login gets new Plaid ids, so those days would come in twice).
create or replace function public.plaid_save_mapping(p_item uuid, p_rows jsonb)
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
  if not exists (select 1 from plaid_item where id = p_item and environment = 'production' and not sync_enabled) then
    return jsonb_build_object('ok', false, 'error', 'This login is not a production login waiting to start.');
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Pick at least one account to import.');
  end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_acct := (v_row->>'bank_account_id')::uuid;
    v_from := (v_row->>'sync_from')::date;
    if not exists (select 1 from bank_account where id = v_acct and active) then
      return jsonb_build_object('ok', false, 'error', 'An account choice is not an active CRM bank account.');
    end if;
    select max(transaction_date) into v_last from bank_transaction where bank_account_id = v_acct and source = 'plaid';
    if v_last is not null and v_from <= v_last then
      return jsonb_build_object('ok', false, 'error',
        'The feed already brought in this account through ' || to_char(v_last, 'Mon DD, YYYY')
        || '. Pick a start date after that.');
    end if;
    if exists (select 1 from plaid_item_account a where a.bank_account_id = v_acct and a.plaid_item_uuid <> p_item) then
      return jsonb_build_object('ok', false, 'error', 'One of those CRM accounts is already fed by another bank login.');
    end if;
  end loop;
  delete from plaid_item_account where plaid_item_uuid = p_item;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    insert into plaid_item_account (plaid_item_uuid, plaid_account_id, bank_account_id, mask, plaid_name, sync_from)
    values (p_item, v_row->>'plaid_account_id', (v_row->>'bank_account_id')::uuid, nullif(v_row->>'mask', ''),
            nullif(v_row->>'plaid_name', ''), (v_row->>'sync_from')::date);
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'saved', n);
end
$fn$;

-- ── 4. sync state ───────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.plaid_save_sync_state(
  p_item uuid, p_cursor text, p_status text, p_error_code text, p_summary jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if p_status not in ('active', 'login_required', 'error') then
    raise exception 'bad status' using errcode = '22023';
  end if;
  update plaid_item
     set sync_cursor       = coalesce(p_cursor, sync_cursor),
         status            = p_status,
         error_code        = p_error_code,
         last_sync_summary = p_summary,
         last_synced_at    = case when p_status = 'active' then now() else last_synced_at end
   where id = p_item;
end
$fn$;

-- ── 5. what the page shows ──────────────────────────────────────────────────────────────────────────────────────
create or replace function public.plaid_connection_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not (public.is_exec() or public.can_use_billing_money_tables()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'institution_name', i.institution_name, 'environment', i.environment, 'status', i.status,
      'error_code', i.error_code, 'sync_enabled', i.sync_enabled, 'last_synced_at', i.last_synced_at, 'last_sync_summary', i.last_sync_summary,
      'created_at', i.created_at,
      'accounts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'bank_account_id', a.bank_account_id, 'mask', a.mask, 'plaid_name', a.plaid_name, 'sync_from', a.sync_from,
          'llc_id', b.llc_id, 'bank_name', b.bank_name, 'last_four', b.last_four,
          'plaid_rows', (select count(*) from bank_transaction t where t.bank_account_id = a.bank_account_id
                           and t.source = 'plaid'))
          order by b.llc_id)
          from plaid_item_account a join bank_account b on b.id = a.bank_account_id
         where a.plaid_item_uuid = i.id), '[]'::jsonb))
      order by i.created_at)
      from plaid_item i), '[]'::jsonb);
end
$fn$;

-- ── 5b. no manual import over the live feed ─────────────────────────────────────────────────────────────────────
-- Plaid's wording of a transaction differs from the bank's download file, so a manual (csv) row for a day the feed
-- already covers would be a second copy that no description check can catch. Once an account is on a PRODUCTION
-- login that is importing (sync_enabled), a manual row dated on or after its start (or its first feed day) is refused.
-- After a disconnect only the days the feed already wrote (first to last feed day) are refused, so bank downloads
-- can take over again for later days. Earlier days always import. An edit that does not move a row is never refused.
create or replace function public.bank_transaction_block_csv_over_plaid()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_from date;
  v_first date;
  v_last date;
begin
  if new.source is distinct from 'csv' or new.bank_account_id is null then
    return new;
  end if;
  -- An edit that does not move the row (same date, account and source) is never refused.
  if tg_op = 'UPDATE' and new.transaction_date is not distinct from old.transaction_date
     and new.bank_account_id is not distinct from old.bank_account_id and new.source is not distinct from old.source then
    return new;
  end if;
  select a.sync_from into v_from
    from plaid_item_account a join plaid_item i on i.id = a.plaid_item_uuid
   where a.bank_account_id = new.bank_account_id and i.environment = 'production' and i.sync_enabled;
  select min(t.transaction_date), max(t.transaction_date) into v_first, v_last
    from bank_transaction t where t.bank_account_id = new.bank_account_id and t.source = 'plaid';
  if v_from is not null then
    -- A login is importing this account: everything from its first feed day on comes from the feed.
    v_from := least(v_from, v_first);
    if new.transaction_date >= v_from then
      raise exception 'This bank account gets its transactions from the live bank feed starting %. Import only rows dated before %.',
        to_char(v_from, 'Mon DD, YYYY'), to_char(v_from, 'Mon DD, YYYY')
        using errcode = '23514';
    end if;
  elsif v_first is not null and new.transaction_date between v_first and v_last then
    -- The feed was disconnected: only the days it already wrote are refused; later days import again.
    raise exception 'The live bank feed already wrote this account''s transactions from % to %. Import only rows outside those days.',
      to_char(v_first, 'Mon DD, YYYY'), to_char(v_last, 'Mon DD, YYYY')
      using errcode = '23514';
  end if;
  return new;
end
$fn$;

create or replace trigger trg_bank_transaction_block_csv_over_plaid
  before insert or update of transaction_date, bank_account_id, source on public.bank_transaction
  for each row execute function public.bank_transaction_block_csv_over_plaid();
revoke all on function public.bank_transaction_block_csv_over_plaid() from public, anon, authenticated;

-- ── grants ──────────────────────────────────────────────────────────────────────────────────────────────────────
revoke all on function public.plaid_set_credentials(text, text, text)          from public, anon;
revoke all on function public.plaid_credentials_status()                        from public, anon;
revoke all on function public.plaid_connection_overview()                       from public, anon;
revoke all on function public.plaid_get_credentials(text)                       from public, anon, authenticated;
revoke all on function public.plaid_ingest_transactions(jsonb, jsonb, jsonb, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.plaid_save_sync_state(uuid, text, text, text, jsonb)    from public, anon, authenticated;
revoke all on function public.plaid_save_mapping(uuid, jsonb)                         from public, anon, authenticated;

grant execute on function public.plaid_set_credentials(text, text, text)   to authenticated, service_role;
grant execute on function public.plaid_credentials_status()                 to authenticated, service_role;
grant execute on function public.plaid_connection_overview()                to authenticated, service_role;
grant execute on function public.plaid_get_credentials(text)                to service_role;
grant execute on function public.plaid_ingest_transactions(jsonb, jsonb, jsonb, jsonb, boolean) to service_role;
grant execute on function public.plaid_save_sync_state(uuid, text, text, text, jsonb)    to service_role;
grant execute on function public.plaid_save_mapping(uuid, jsonb)                         to service_role;

-- ── 6. daily sync ───────────────────────────────────────────────────────────────────────────────────────────────
-- The token is read from Vault at run time and never written here. The Authorization header only gets the request
-- past the gateway's verify_jwt; plaid-bank accepts the scheduled run only on body.cron_token = its CRON_TOKEN.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'plaid-bank-sync-daily') then
      perform cron.unschedule('plaid-bank-sync-daily');
    end if;
    perform cron.schedule('plaid-bank-sync-daily', '17 14 * * *', $cmd$
  select net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/plaid-bank',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='service_role_key')),
    body := jsonb_build_object('action', 'sync_all',
                               'cron_token', (select decrypted_secret from vault.decrypted_secrets where name='timesheet_cron_token')),
    timeout_milliseconds := 120000);
$cmd$);
  end if;
end
$$;

notify pgrst, 'reload schema';

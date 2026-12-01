-- Plaid live bank feeds: DATABASE PREPARATION ONLY.
-- Nothing here connects a bank or calls Plaid. It adds:
--   1. plaid_item           one row per bank login (Plaid "Item")
--   2. plaid_item_account   maps each Plaid account to one bank_account
--   3. Encrypted token storage in Supabase Vault (never a column in a table)
--   4. bank_transaction.plaid_transaction_id / source / pending (+ unique index)
--   5. Lock-down: RLS on, no policies, no client grants; service_role only.
-- Existing bank_account / bank_transaction rows are NOT modified: the new
-- bank_transaction columns use constant defaults (source 'csv', pending false),
-- which Postgres applies without rewriting or updating any row.
-- Duplicate matching against CSV rows is NOT built here; see
-- docs/PLAID_DUPLICATE_MATCHING.md.

-- ── 1. plaid_item ────────────────────────────────────────────────────────────
create table public.plaid_item (
  id                    uuid primary key default gen_random_uuid(),
  plaid_item_id         text not null unique,          -- Plaid's own item_id
  institution_id        text,                          -- Plaid ins_xxx
  institution_name      text not null,
  status                text not null default 'active'
                          check (status in ('active', 'login_required', 'error')),
  error_code            text,                          -- last Plaid error, if any
  -- id of the Vault secret that holds the access token. The token itself is
  -- never stored in this table.
  access_token_secret_id uuid,
  sync_cursor           text,                          -- /transactions/sync cursor
  last_synced_at        timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- ── 2. plaid_item_account ────────────────────────────────────────────────────
-- One bank login can cover several accounts, so accounts map separately.
create table public.plaid_item_account (
  id               uuid primary key default gen_random_uuid(),
  plaid_item_uuid  uuid not null references public.plaid_item(id) on delete cascade,
  plaid_account_id text not null unique,               -- Plaid's account_id
  bank_account_id  uuid not null unique references public.bank_account(id),
  mask             text,                               -- last 4 as Plaid reports it
  plaid_name       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index plaid_item_account_item_idx on public.plaid_item_account (plaid_item_uuid);

create trigger trg_plaid_item_updated
  before update on public.plaid_item
  for each row execute function public.set_updated_at();
create trigger trg_plaid_item_account_updated
  before update on public.plaid_item_account
  for each row execute function public.set_updated_at();

-- ── 3. Token storage (Supabase Vault) ────────────────────────────────────────
-- Only these functions touch the token, and only service_role may run them.
create function public.plaid_store_access_token(p_item uuid, p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_secret uuid;
begin
  if p_token is null or btrim(p_token) = '' then
    raise exception 'access token is required' using errcode = '22023';
  end if;
  select access_token_secret_id into v_secret
    from public.plaid_item where id = p_item for update;
  if not found then
    raise exception 'plaid_item % not found', p_item using errcode = 'P0002';
  end if;
  if v_secret is null then
    v_secret := vault.create_secret(p_token, 'plaid_access_token_' || p_item::text,
                                    'Plaid access token (service role only)');
    update public.plaid_item set access_token_secret_id = v_secret where id = p_item;
  else
    perform vault.update_secret(v_secret, p_token);
  end if;
  return v_secret;
end
$fn$;

create function public.plaid_get_access_token(p_item uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_token text;
begin
  select ds.decrypted_secret into v_token
    from public.plaid_item i
    join vault.decrypted_secrets ds on ds.id = i.access_token_secret_id
   where i.id = p_item;
  return v_token;
end
$fn$;

-- Deleting an item also deletes its encrypted token.
create function public.plaid_item_delete_token()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if old.access_token_secret_id is not null then
    delete from vault.secrets where id = old.access_token_secret_id;
  end if;
  return old;
end
$fn$;

create trigger trg_plaid_item_delete_token
  after delete on public.plaid_item
  for each row execute function public.plaid_item_delete_token();

-- ── 4. bank_transaction columns ──────────────────────────────────────────────
alter table public.bank_transaction
  add column plaid_transaction_id text,
  add column source  text    not null default 'csv',
  add column pending boolean not null default false;

alter table public.bank_transaction
  add constraint bank_transaction_source_check
    check (source in ('csv', 'plaid')),
  add constraint bank_transaction_plaid_id_required
    check (source <> 'plaid' or plaid_transaction_id is not null);

create unique index bank_transaction_plaid_transaction_id_uniq
  on public.bank_transaction (plaid_transaction_id)
  where plaid_transaction_id is not null;

-- ── 5. Lock-down ─────────────────────────────────────────────────────────────
alter table public.plaid_item enable row level security;
alter table public.plaid_item_account enable row level security;
-- No policies on purpose: only service_role (BYPASSRLS) can touch these rows.

revoke all on public.plaid_item, public.plaid_item_account from public, anon, authenticated;
grant select, insert, update, delete on public.plaid_item, public.plaid_item_account to service_role;

revoke all on function public.plaid_store_access_token(uuid, text) from public, anon, authenticated;
revoke all on function public.plaid_get_access_token(uuid)         from public, anon, authenticated;
revoke all on function public.plaid_item_delete_token()            from public, anon, authenticated;
grant execute on function public.plaid_store_access_token(uuid, text) to service_role;
grant execute on function public.plaid_get_access_token(uuid)         to service_role;

comment on table public.plaid_item is
  'Plaid bank logins. Service role only. Access token lives in Vault (access_token_secret_id), never here.';
comment on table public.plaid_item_account is
  'Maps Plaid accounts to bank_account rows. Service role only.';
comment on column public.bank_transaction.plaid_transaction_id is
  'Plaid transaction_id; NULL for CSV rows. Unique when set.';
comment on column public.bank_transaction.source is
  'csv (imports, default) or plaid (live feed).';
comment on column public.bank_transaction.pending is
  'True while the bank still reports the transaction as pending (Plaid rows).';

notify pgrst, 'reload schema';

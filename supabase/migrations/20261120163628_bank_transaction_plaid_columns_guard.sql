-- Narrow security fix for the Plaid prep (PR #1076): only the service role (or a
-- SECURITY DEFINER function owned by the database owner) may set the three Plaid
-- columns on bank_transaction. Signed-in browser users (roles authenticated /
-- anon) may still insert and update every other column exactly as before.
--
-- Why a trigger and not a new RLS policy: bank_transaction keeps its existing
-- authenticated_all policy (the app writes this table directly: CSV import,
-- coding, check matching, reconciliation). A column-level trigger closes the one
-- hole that matters for Plaid without changing any of those paths.
--
-- Rules for roles authenticated / anon:
--   INSERT: source must be 'csv', plaid_transaction_id must be NULL, pending false
--           (the column defaults, so existing inserts that omit them are unaffected)
--   UPDATE: source, plaid_transaction_id, pending cannot change
-- SECURITY INVOKER on purpose: current_user is the real caller's role.
-- Out of scope (the broad cleanup): the open authenticated_all policy itself,
-- and browser DELETE of rows.

create function public.bank_transaction_guard_plaid_columns()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      if new.source is distinct from 'csv'
         or new.plaid_transaction_id is not null
         or new.pending is distinct from false then
        raise exception 'source, plaid_transaction_id and pending are set by the Plaid sync only'
          using errcode = '42501';
      end if;
    elsif new.source is distinct from old.source
       or new.plaid_transaction_id is distinct from old.plaid_transaction_id
       or new.pending is distinct from old.pending then
      raise exception 'source, plaid_transaction_id and pending are set by the Plaid sync only'
        using errcode = '42501';
    end if;
  end if;
  return new;
end
$fn$;

revoke all on function public.bank_transaction_guard_plaid_columns() from public, anon, authenticated;

create trigger trg_bank_transaction_guard_plaid_columns
  before insert or update on public.bank_transaction
  for each row execute function public.bank_transaction_guard_plaid_columns();

notify pgrst, 'reload schema';

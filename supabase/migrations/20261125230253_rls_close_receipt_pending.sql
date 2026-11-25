-- receipt_pending: close row security (11 rows live 2026-11-25) and give the receipt page a token-keyed door.
-- Proof (rolled back): supabase/tests/rls_receipt_pending/01_rollback_test.sql
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/20261125230253_rollback_rls_close_receipt_pending.sql
--
-- THE PROBLEM. receipt_pending had row security OFF: any signed-in login could read every card charge awaiting a receipt (amount,
-- vendor, card holder), change a receipt's status or approve it, or delete rows.
--
-- WHO CAN DO WHAT AFTER
--   table  read/insert/update   can_use_billing_money_tables() (the same finance seats as the Batch A money tables). No delete policy.
--          Used by Receipts Review, Bank Activity, the pending widget and the bank import that opens a receipt request.
--   page   /submit-receipt/:token (any signed-in login that HOLDS the link, so a link can be forwarded to whoever has the
--          receipt) goes through two SECURITY DEFINER functions instead of the table:
--            receipt_submission_get(token)    one request's charge details, by token only
--            receipt_submission_submit(token, ...)  sets receipt files / coding / notes and marks it submitted
--          The token is a random UUID (122 bits); knowing it is the permission, exactly as the page works today.
--   Not covered, a separate decision: someone with NO CRM login still gets the sign-in screen at /submit-receipt (the route is
--   inside the signed-in app; it was never public). Edge function analyze-receipt uses the service role and is unaffected.
--   signed-out (anon), TRUNCATE / REFERENCES / TRIGGER: removed.
--
-- WHAT CHANGES FOR THE PAGE: it no longer reads the table or bank_transaction directly (bank_transaction is finance-only since
-- Batch A, so a non-finance submitter could not have seen the charge description). The get function returns the same fields plus
-- the bank line's description / vendor / card last-4. A request that is already approved can no longer be overwritten by the page.

alter table public.receipt_pending enable row level security;

create policy receipt_pending_select on public.receipt_pending for select to authenticated
  using ((select public.can_use_billing_money_tables()));
create policy receipt_pending_insert on public.receipt_pending for insert to authenticated
  with check ((select public.can_use_billing_money_tables()));
create policy receipt_pending_update on public.receipt_pending for update to authenticated
  using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));

revoke all on public.receipt_pending from public, anon;
revoke delete, truncate, references, trigger on public.receipt_pending from authenticated;

create or replace function public.receipt_submission_get(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $fn$
declare r public.receipt_pending%rowtype; b record;
begin
  if auth.uid() is null or not exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active) then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_token is null or length(btrim(p_token)) < 16 then return null; end if;
  select * into r from public.receipt_pending where submission_token = btrim(p_token);
  if not found then return null; end if;
  select bt.description, bt.vendor_name, bt.card_last_four into b
    from public.bank_transaction bt where bt.id = r.bank_transaction_id;
  return jsonb_build_object(
    'id', r.id, 'status', r.status, 'amount', r.amount, 'vendor_name', r.vendor_name,
    'transaction_date', r.transaction_date, 'llc_id', r.llc_id, 'facility_id', r.facility_id,
    'bank_transaction_id', r.bank_transaction_id, 'due_date', r.due_date, 'submitted_at', r.submitted_at,
    'gl_code_selected', r.gl_code_selected, 'notes_from_cardholder', r.notes_from_cardholder,
    'receipt_url', r.receipt_url, 'receipt_urls', r.receipt_urls, 'cardholder_splits', r.cardholder_splits,
    'bank_description', b.description, 'bank_vendor_name', b.vendor_name, 'card_last_four', b.card_last_four);
end
$fn$;

create or replace function public.receipt_submission_submit(
  p_token text, p_receipt_url text, p_receipt_urls jsonb, p_gl_code text, p_facility_id uuid,
  p_notes text, p_splits jsonb default null)
returns void
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare r public.receipt_pending%rowtype; v_fac uuid; s jsonb;
begin
  if auth.uid() is null or not exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active) then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_token is null or length(btrim(p_token)) < 16 then raise exception 'invalid link' using errcode = '22023'; end if;
  select * into r from public.receipt_pending where submission_token = btrim(p_token) for update;
  if not found then raise exception 'invalid link' using errcode = '22023'; end if;
  if r.status not in ('pending','submitted','rejected') then
    raise exception 'this receipt request is already %', r.status using errcode = '22023';
  end if;
  if p_receipt_url is null or jsonb_typeof(p_receipt_urls) is distinct from 'array' or jsonb_array_length(p_receipt_urls) = 0 then
    raise exception 'a receipt file is required' using errcode = '22023';
  end if;
  -- homes offered by the page are the card's own LLC; refuse anything else
  for v_fac in
    select p_facility_id where p_facility_id is not null
    union
    select (e->>'facility_id')::uuid from jsonb_array_elements(coalesce(p_splits,'[]'::jsonb)) e where e->>'facility_id' is not null
  loop
    if not exists (select 1 from public.facility f where f.id = v_fac and f.llc_id = r.llc_id) then
      raise exception 'that home does not belong to this card''s company' using errcode = '22023';
    end if;
  end loop;
  update public.receipt_pending set
    receipt_url = p_receipt_url, receipt_urls = p_receipt_urls, gl_code_selected = p_gl_code,
    facility_id = coalesce(p_facility_id, facility_id), notes_from_cardholder = nullif(p_notes,''),
    cardholder_splits = case when p_splits is null then cardholder_splits else p_splits end,
    status = 'submitted', submitted_at = now(), updated_at = now()
  where id = r.id;
end
$fn$;

revoke all on function public.receipt_submission_get(text) from public, anon;
revoke all on function public.receipt_submission_submit(text, text, jsonb, text, uuid, text, jsonb) from public, anon;
grant execute on function public.receipt_submission_get(text) to authenticated, service_role;
grant execute on function public.receipt_submission_submit(text, text, jsonb, text, uuid, text, jsonb) to authenticated, service_role;

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.receipt_pending'::regclass) then raise exception 'RLS not on'; end if;
  if (select count(*) from pg_policy where polrelid = 'public.receipt_pending'::regclass) <> 3 then raise exception 'expected 3 policies'; end if;
  if exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name='receipt_pending'
              and (grantee in ('anon','PUBLIC') or (grantee='authenticated' and privilege_type not in ('SELECT','INSERT','UPDATE')))) then
    raise exception 'unexpected table grant left on receipt_pending';
  end if;
  if has_function_privilege('anon','public.receipt_submission_get(text)','EXECUTE')
     or has_function_privilege('anon','public.receipt_submission_submit(text,text,jsonb,text,uuid,text,jsonb)','EXECUTE') then
    raise exception 'anon can run a receipt function';
  end if;
end $$;

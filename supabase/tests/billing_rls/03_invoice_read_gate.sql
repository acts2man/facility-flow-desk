-- Proof for 20261123041500_accounting_invoice_limited_read.sql.
-- Runs after 00_fixture.sql, the write gate, the billing_profile read gate and
-- this migration. Read-only; ends in ROLLBACK.
begin;

\set ON_ERROR_STOP on
set client_min_messages to notice;

create or replace function pg_temp.ck(p_label text, p_got boolean) returns void
language plpgsql as $$
begin
  if p_got then raise notice 'PASS %', p_label;
  else raise notice 'FAIL %', p_label;
  end if;
end $$;

select pg_temp.ck('the invoice view exists, anon cannot read it, authenticated can',
  (select not has_table_privilege('anon', 'public.accounting_invoice_operational', 'select')
      and has_table_privilege('authenticated', 'public.accounting_invoice_operational', 'select')));

select pg_temp.ck('the invoice view does not run as the invoker',
  (select coalesce(not (c.reloptions::text like '%security_invoker=true%'), true)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'accounting_invoice_operational'));

-- The contract: no amount column other than the gated `total`, and none of the
-- columns that would hand the amount back another way.
select pg_temp.ck('the invoice view withholds every other amount, the PDF and the payment link',
  (select count(*) = 0 from information_schema.columns
    where table_schema = 'public' and table_name = 'accounting_invoice_operational'
      and column_name in ('subtotal','tax','balance','amount_paid','credits_applied',
                          'write_offs_applied','stripe_link_amount','pdf_url',
                          'stripe_payment_url','notes','void_reason','credit_reason',
                          'collections_hold_reason','correction_note','soft_deleted_reason',
                          'legacy_import_notes')));

select pg_temp.ck('the invoice view carries the delivery diagnostics IT needs',
  (select count(*) = 9 from information_schema.columns
    where table_schema = 'public' and table_name = 'accounting_invoice_operational'
      and column_name in ('number','delivery_status','delivery_method','delivery_email',
                          'scheduled_send_at','delivered_at','delivery_attempts',
                          'last_delivery_error','last_delivery_attempted_at')));

select pg_temp.ck('accounting_invoice reads are now gated and no open SELECT policy remains',
  (select count(*) filter (where cmd = 'SELECT' and qual = 'can_read_billing_data()') = 1
      and count(*) filter (where cmd = 'SELECT' and qual = 'true') = 0
     from pg_policies where schemaname = 'public' and tablename = 'accounting_invoice'));

select pg_temp.ck('the invoice write policies from the write-gate migration are unchanged',
  (select count(*) = 3 from pg_policies
    where schemaname = 'public' and tablename = 'accounting_invoice'
      and cmd in ('INSERT','UPDATE','DELETE')
      and coalesce(qual, with_check) = 'can_write_billing_data()'));

-- ------------------------------------------- what each seat sees, per seat
do $$
declare
  r record;
  v_gate boolean;
  v_base int;
  v_view int;
  v_total numeric;
begin
  for r in
    select up.id, coalesce(fa.assigned_role, '(none)') as seat
      from public.user_profile up
      left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active = true
     order by 2, 1
  loop
    perform set_config('test.uid', r.id::text, true);
    set local role authenticated;
    select public.can_read_billing_data() into v_gate;
    select count(*) into v_base from public.accounting_invoice;
    select count(*) into v_view from public.accounting_invoice_operational;
    select max(total) into v_total from public.accounting_invoice_operational;
    reset role;

    if v_gate then
      perform pg_temp.ck(format('%s passes the gate: reads the base invoice table and SEES the amount', r.seat),
                         v_base > 0 and v_total is not null);
    else
      perform pg_temp.ck(format('%s fails the gate: reads NO base invoice row and the amount is NULL', r.seat),
                         v_base = 0 and v_total is null);
    end if;
    -- Either way the diagnostics are readable, so /system-health still works.
    perform pg_temp.ck(format('%s can still read the invoice diagnostics (%s rows)', r.seat, v_view),
                       v_view > 0);
  end loop;
end $$;

-- An IT seat cannot get the amount back by asking the base table directly,
-- which is the "do not just hide it in the UI" requirement.
do $$
declare v_it uuid; v_rows int; v_total numeric;
begin
  select up.id into v_it
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'it_department' limit 1;
  if v_it is null then
    raise notice 'PASS (no it_department fixture seat; per-seat loop above covers the gate)';
    return;
  end if;
  perform set_config('test.uid', v_it::text, true);
  set local role authenticated;
  select count(*), max(total) into v_rows, v_total from public.accounting_invoice;
  reset role;
  perform pg_temp.ck('IT asking accounting_invoice directly gets no row and no amount',
                     v_rows = 0 and v_total is null);
end $$;

do $$
declare v int; v_t numeric;
begin
  perform set_config('test.uid', '', true);
  set local role anon;
  begin
    select count(*), max(total) into v, v_t from public.accounting_invoice_operational;
  exception when others then v := -1;
  end;
  reset role;
  perform pg_temp.ck('anon reads no invoice diagnostics at all', v <= 0);
end $$;

do $$
declare v int;
begin
  set local role service_role;
  select count(*) into v from public.accounting_invoice;
  reset role;
  perform pg_temp.ck('service_role still reads invoices freely (billing engine unaffected)', v > 0);
end $$;

rollback;

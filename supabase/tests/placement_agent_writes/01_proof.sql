-- Proof for 20261123042919_placement_agent_no_financial_writes.sql.
-- Every write below really runs and is then rolled back; the file ends in
-- ROLLBACK, so the fixture is untouched either way.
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

-- Try each financial write for real, then undo it, and report which were
-- permitted. A row count of 0 under RLS means the policy filtered it; an
-- exception means the WITH CHECK refused it. Both are "blocked".
create or replace function pg_temp.try_writes(p_uid uuid) returns text
language plpgsql as $$
declare
  v_out text := '';
  v_n   int;
begin
  perform set_config('test.uid', p_uid::text, true);

  -- INSERT a payment
  begin
    begin
      insert into public.accounting_payment (amount) values (999);
      get diagnostics v_n = row_count;
      raise exception 'UNDO:%', v_n;
    exception
      when others then
        if sqlerrm like 'UNDO:%' then
          v_out := v_out || ' payment_insert=' || case when split_part(sqlerrm, ':', 2)::int > 0 then 'WROTE' else 'blocked' end;
        else
          v_out := v_out || ' payment_insert=blocked';
        end if;
    end;
  end;

  -- UPDATE a payment amount (the money-moving case)
  begin
    begin
      update public.accounting_payment set amount = 1 where amount = 100;
      get diagnostics v_n = row_count;
      raise exception 'UNDO:%', v_n;
    exception
      when others then
        if sqlerrm like 'UNDO:%' then
          v_out := v_out || ' payment_update=' || case when split_part(sqlerrm, ':', 2)::int > 0 then 'WROTE' else 'blocked' end;
        else
          v_out := v_out || ' payment_update=blocked';
        end if;
    end;
  end;

  -- DELETE a payment
  begin
    begin
      delete from public.accounting_payment where amount = 100;
      get diagnostics v_n = row_count;
      raise exception 'UNDO:%', v_n;
    exception
      when others then
        if sqlerrm like 'UNDO:%' then
          v_out := v_out || ' payment_delete=' || case when split_part(sqlerrm, ':', 2)::int > 0 then 'WROTE' else 'blocked' end;
        else
          v_out := v_out || ' payment_delete=blocked';
        end if;
    end;
  end;

  -- INSERT an invoice line item
  begin
    begin
      insert into public.invoice_line_item (amount, description) values (5, 'x');
      get diagnostics v_n = row_count;
      raise exception 'UNDO:%', v_n;
    exception
      when others then
        if sqlerrm like 'UNDO:%' then
          v_out := v_out || ' line_item_insert=' || case when split_part(sqlerrm, ':', 2)::int > 0 then 'WROTE' else 'blocked' end;
        else
          v_out := v_out || ' line_item_insert=blocked';
        end if;
    end;
  end;

  -- UPDATE a collection case (credit-memo / collections path)
  begin
    begin
      update public.collection_case set balance = 0 where balance = 100;
      get diagnostics v_n = row_count;
      raise exception 'UNDO:%', v_n;
    exception
      when others then
        if sqlerrm like 'UNDO:%' then
          v_out := v_out || ' collection_update=' || case when split_part(sqlerrm, ':', 2)::int > 0 then 'WROTE' else 'blocked' end;
        else
          v_out := v_out || ' collection_update=blocked';
        end if;
    end;
  end;

  -- INSERT an intercompany transfer
  begin
    begin
      insert into public.intercompany_transfer (from_llc_id, to_llc_id, amount) values ('A','B',1);
      get diagnostics v_n = row_count;
      raise exception 'UNDO:%', v_n;
    exception
      when others then
        if sqlerrm like 'UNDO:%' then
          v_out := v_out || ' transfer_insert=' || case when split_part(sqlerrm, ':', 2)::int > 0 then 'WROTE' else 'blocked' end;
        else
          v_out := v_out || ' transfer_insert=blocked';
        end if;
    end;
  end;

  return btrim(v_out);
end $$;
grant execute on function pg_temp.try_writes(uuid) to authenticated;

-- ------------------------------------------------------- the predicates
select pg_temp.ck('placement_agent is NO LONGER in the write predicate',
  (select p.prosrc not like '%placement_agent%'
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_write_billing_data'));

select pg_temp.ck('placement_agent IS still in the read predicate, so the pipeline board keeps billing status',
  (select p.prosrc like '%placement_agent%'
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_read_billing_data'));

select pg_temp.ck('the read predicate no longer delegates to the write predicate',
  (select p.prosrc not like '%can_write_billing_data%'
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_read_billing_data'));

select pg_temp.ck('neither predicate is callable by anon',
  (select count(*) = 2 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('can_read_billing_data','can_write_billing_data')
      and not has_function_privilege('anon', p.oid, 'execute')));

-- ------------------------------------------------------- the predicate per seat
-- Not as `authenticated`: both predicates are SECURITY DEFINER, so they read
-- user_profile as their owner whatever role calls them, and the loop itself
-- needs to read the seat list. The write attempts below DO run as
-- `authenticated`, which is what exercises RLS.
do $$
declare r record; v_w boolean; v_r boolean;
begin
  for r in select up.id, up.email, coalesce(fa.assigned_role,'(none)') as seat, up.is_active
             from public.user_profile up
             left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            order by up.email
  loop
    perform set_config('test.uid', r.id::text, true);
    select public.can_write_billing_data(), public.can_read_billing_data() into v_w, v_r;
    perform pg_temp.ck(format('%s (%s, active=%s): write=%s read=%s', r.seat, r.email, r.is_active, v_w, v_r),
      case
        when r.email = 'placement@x.test'          then v_w = false and v_r = true
        when r.email = 'placement-acct@x.test'     then v_w = true  and v_r = true
        when r.email = 'inactive-placement@x.test' then v_w = false and v_r = false
        when r.seat in ('caregiver','it_department') then v_w = false and v_r = false
        else v_w = true and v_r = true
      end);
  end loop;
end $$;

-- ------------------------------------------------- the writes themselves
set role authenticated;
do $$
declare
  v_placement text;
  v_exec      text;
  v_caregiver text;
  v_pl_acct   text;
begin
  v_placement := pg_temp.try_writes('44444444-4444-4444-4444-444444444444');
  v_exec      := pg_temp.try_writes('11111111-1111-1111-1111-111111111111');
  v_caregiver := pg_temp.try_writes('55555555-5555-5555-5555-555555555555');
  v_pl_acct   := pg_temp.try_writes('77777777-7777-7777-7777-777777777777');

  perform pg_temp.ck(format('a placement agent cannot touch a payment, a line item, a collection case or a transfer: %s', v_placement),
                     v_placement not like '%WROTE%');
  perform pg_temp.ck(format('a caregiver likewise: %s', v_caregiver),
                     v_caregiver not like '%WROTE%');
  perform pg_temp.ck(format('an executive director still performs every financial write: %s', v_exec),
                     v_exec not like '%blocked%');
  perform pg_temp.ck(format('a placement agent WITH the accounting department still writes, via has_finance_access(): %s', v_pl_acct),
                     v_pl_acct not like '%blocked%');
end $$;
reset role;

select pg_temp.ck('the allowed writes were rolled back, so the fixture rows are untouched',
  (select count(*) = 1 from public.accounting_payment where amount = 100)
  and (select count(*) = 1 from public.intercompany_transfer));

-- ------------------------------------------------------------- the policies
select pg_temp.ck(
  format('%s: reads stay open, and insert/update/delete are gated on can_write_billing_data()', t),
  (select count(*) filter (where cmd = 'SELECT' and qual = 'true') = 1
      and count(*) filter (where cmd in ('INSERT','UPDATE','DELETE')
                             and coalesce(qual, with_check) = 'can_write_billing_data()') = 3
      and count(*) filter (where cmd = 'ALL') = 0
     from pg_policies where schemaname = 'public' and tablename = t))
from (values ('accounting_payment'), ('invoice_line_item'),
             ('collection_case'), ('collection_effort'),
             ('intercompany_transfer')) v(t);

select pg_temp.ck('intercompany_transfer now has RLS ENABLED (it was off entirely)',
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'intercompany_transfer'));

select pg_temp.ck('anon gained no grant on any of the five tables',
  (select count(*) = 0 from (values ('accounting_payment'), ('invoice_line_item'),
                                    ('collection_case'), ('collection_effort'),
                                    ('intercompany_transfer')) v(t)
    where has_table_privilege('anon', 'public.' || v.t, 'select')
       or has_table_privilege('anon', 'public.' || v.t, 'insert')));

-- service_role is how the billing engine, the schedulers and the edge
-- functions write; it bypasses RLS, so none of this reaches them.
do $$
declare v_n int;
begin
  set local role service_role;
  insert into public.accounting_payment (amount) values (12345);
  get diagnostics v_n = row_count;
  delete from public.accounting_payment where amount = 12345;
  reset role;
  perform pg_temp.ck('service_role still writes payments freely (billing engine unaffected)', v_n = 1);
end $$;

rollback;

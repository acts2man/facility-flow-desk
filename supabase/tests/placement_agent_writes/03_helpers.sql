-- Shared helpers, loaded into the same psql session as each proof file (pg_temp objects live for the session).
create or replace function pg_temp.ck(p_label text, p_ok boolean) returns void
language plpgsql as $$
begin
  if p_ok then raise notice 'PASS %', p_label; else raise notice 'FAIL %', p_label; end if;
end $$;

-- Really run one write as the given login, report whether it was permitted, and undo it. A row count of 0 under RLS
-- means a USING clause filtered it; an exception means WITH CHECK or a privilege refused it. Both are "blocked".
create or replace function pg_temp.attempt(p_uid uuid, p_sql text) returns text
language plpgsql as $$
declare v_n bigint := 0;
begin
  perform set_config('test.uid', p_uid::text, true);
  begin
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception 'UNDO';
  exception when others then
    if sqlerrm = 'UNDO' then
      return case when v_n > 0 then 'WROTE' else 'blocked' end;
    end if;
    return 'blocked:' || sqlstate;
  end;
end $$;
grant execute on function pg_temp.attempt(uuid, text) to authenticated;

-- (table, verb, statement, gate class)  A = can_write_billing_data(), B = finance seat (can_use_billing_money_tables()),
-- W = collections_worklist_item's own gate, N = nobody (privilege revoked).
create or replace function pg_temp.probes() returns table(tbl text, verb text, stmt text, cls text)
language sql as $$
  values
   ('accounting_invoice','I','insert into public.accounting_invoice(total,balance) values (1,1)','A'),
   ('accounting_invoice','U','update public.accounting_invoice set total = total','A'),
   ('accounting_invoice','D','delete from public.accounting_invoice','A'),
   ('billing_profile','I','insert into public.billing_profile(rate_amount,status) values (1,''x'')','A'),
   ('billing_profile','U','update public.billing_profile set rate_amount = rate_amount','A'),
   ('billing_profile','D','delete from public.billing_profile','A'),
   ('payer_alias','I','insert into public.payer_alias(name) values (''x'')','A'),
   ('payer_alias','U','update public.payer_alias set name = name','A'),
   ('payer_alias','D','delete from public.payer_alias','A'),
   ('intercompany_transfer','I','insert into public.intercompany_transfer(from_llc_id,to_llc_id,amount) values (''A'',''B'',1)','B'),
   ('intercompany_transfer','U','update public.intercompany_transfer set amount = amount','B'),
   ('intercompany_transfer','D','delete from public.intercompany_transfer','B'),
   -- the tables #1240 owns
   ('invoice_line_item','I','insert into public.invoice_line_item(amount) values (1)','A'),
   ('invoice_line_item','U','update public.invoice_line_item set amount = amount','A'),
   ('invoice_line_item','D','delete from public.invoice_line_item','A'),
   ('billing_audit_log','I','insert into public.billing_audit_log(action) values (''x'')','A'),
   ('billing_audit_log','D','delete from public.billing_audit_log','B'),
   ('billing_audit_log','U','update public.billing_audit_log set action = action','N'),
   ('accounting_payment','I','insert into public.accounting_payment(amount) values (1)','B'),
   ('accounting_payment','U','update public.accounting_payment set amount = amount','B'),
   ('accounting_payment','D','delete from public.accounting_payment','B'),
   ('accounting_customer','I','insert into public.accounting_customer(name) values (''x'')','B'),
   ('accounting_customer','U','update public.accounting_customer set name = name','B'),
   ('accounting_customer','D','delete from public.accounting_customer','B'),
   ('billing_entity','I','insert into public.billing_entity(name) values (''x'')','B'),
   ('billing_entity','U','update public.billing_entity set name = name','B'),
   ('billing_entity','D','delete from public.billing_entity','B'),
   ('billing_flag','I','insert into public.billing_flag(name) values (''x'')','B'),
   ('billing_flag','U','update public.billing_flag set name = name','B'),
   ('billing_flag','D','delete from public.billing_flag','B'),
   ('billing_flag_group','I','insert into public.billing_flag_group(name) values (''x'')','B'),
   ('billing_flag_group','U','update public.billing_flag_group set name = name','B'),
   ('billing_flag_group','D','delete from public.billing_flag_group','B'),
   ('collection_case','I','insert into public.collection_case(balance,status) values (1,''x'')','B'),
   ('collection_case','U','update public.collection_case set balance = balance','B'),
   ('collection_case','D','delete from public.collection_case','B'),
   ('collection_effort','I','insert into public.collection_effort(note) values (''x'')','B'),
   ('collections_worklist_item','U','update public.collections_worklist_item set status = status','W');
$$;
grant execute on function pg_temp.probes() to authenticated;

-- Run every probe (optionally limited to some tables) as every seat and compare with the HAND-WRITTEN expectation in
-- zz_seat. Expectations come from role facts, not from the policies under test.
create or replace function pg_temp.matrix(p_tbls text[], out total int, out bad int, out detail text)
language plpgsql as $$
declare s record; pr record; got text; want boolean;
begin
  total := 0; bad := 0; detail := '';
  for s in select * from public.zz_seat order by label loop
    for pr in select * from pg_temp.probes() p where p_tbls is null or p.tbl = any(p_tbls) loop
      got := pg_temp.attempt(s.uid, pr.stmt);
      want := case pr.cls
                when 'A' then s.exp_a
                when 'B' then s.exp_b
                when 'W' then s.label in ('executive_director', 'app_manager', 'accounting_manager', 'placement_agent WITH accounting department')
                else false end;
      total := total + 1;
      if (got = 'WROTE') <> want then
        bad := bad + 1;
        detail := detail || format('[%s | %s.%s | want %s got %s] ', s.label, pr.tbl, pr.verb, case when want then 'WROTE' else 'blocked' end, got);
      end if;
    end loop;
  end loop;
end $$;
grant execute on function pg_temp.matrix(text[]) to authenticated;

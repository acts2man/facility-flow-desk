-- Retry of Part 3 of 20261229034700 (owner said yes 2026-12-28): purge the test resident converted from the first
-- Dec 28 test lead, with its one invoice and invoice line, two billing profiles and assignment. Documents, alerts and
-- carry-over rows cascade. Its bed goes back to vacant if nothing else holds it. Skipped if any payment or other money
-- row touches the invoice. The first try was refused at run time because the alias "r" clashed with a record
-- variable of the same name; nothing was changed by it.
do $$
declare
  n_res int := 0;
  v_res uuid;
  v_beds uuid[];
begin
  -- the test resident made when the first test lead was converted
  -- (owner decision 2026-12-28: purge it with its invoice). Exact id only;
  -- left alone if it is not the Dec 28 test record or if any payment,
  -- bank match, remittance, collection or delivery row touches its invoice.
  v_res := '432e8bb3-48c0-4e2b-a9e6-26d7043c613d'::uuid;
  begin
    if not exists (
      select 1 from public.resident x
       where x.id = v_res
         and x.first_name ilike 'test%'
         and (x.created_at at time zone 'America/Los_Angeles')::date = date '2026-12-28') then
      raise notice 'test resident not found; nothing to purge';
    elsif exists (select 1 from public.accounting_payment ap
                    join public.accounting_invoice ai on ai.id = ap.invoice_id
                   where ai.resident_id = v_res)
       or exists (select 1 from public.mastercare_remittance m
                    join public.accounting_invoice ai on ai.id = m.matched_invoice_id
                   where ai.resident_id = v_res)
       or exists (select 1 from public.collection_effort c
                    join public.accounting_invoice ai on ai.id = c.invoice_id
                   where ai.resident_id = v_res)
       or exists (select 1 from public.invoice_delivery_log d
                    join public.accounting_invoice ai on ai.id = d.invoice_id
                   where ai.resident_id = v_res)
       or exists (select 1 from public.invoice_pending_payment pp
                    join public.accounting_invoice ai on ai.id = pp.invoice_id
                   where ai.resident_id = v_res)
       or exists (select 1 from public.returned_payment_event rp
                    join public.accounting_invoice ai on ai.id = rp.invoice_id
                   where ai.resident_id = v_res)
       or exists (select 1 from public.accounting_invoice ai2
                    join public.accounting_invoice ai on ai.id = ai2.applied_to_invoice_id
                   where ai.resident_id = v_res) then
      raise warning 'test resident % has money activity on its invoice; left alone', v_res;
    else
      select array_agg(a.bed_id) into v_beds
        from public.assignment a where a.resident_id = v_res and a.bed_id is not null;
      delete from public.invoice_line_item
       where invoice_id in (select id from public.accounting_invoice where resident_id = v_res);
      delete from public.accounting_invoice where resident_id = v_res;
      delete from public.billing_profile where resident_id = v_res;
      delete from public.assignment where resident_id = v_res;
      update public.lead set converted_resident_id = null where converted_resident_id = v_res;
      delete from public.resident where id = v_res;
      -- a bed with no other active assignment goes back to vacant
      update public.bed b set status = 'vacant'
       where b.id = any(coalesce(v_beds, '{}'))
         and not exists (select 1 from public.assignment a
                          where a.bed_id = b.id and a.status = 'active');
      n_res := 1;
    end if;
  exception when others then
    raise warning 'test resident % not purged: %', v_res, sqlerrm;
  end;

  raise notice 'purged % test resident', n_res;
end $$;

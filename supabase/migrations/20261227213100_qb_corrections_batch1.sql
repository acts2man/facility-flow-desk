do $mig$
declare r jsonb;
begin
-- ===== blockA_JH.sql =====
begin  -- JH LLC-0008: check 176 ($150, QB payment 4313, ride invoice 100318) has no CRM row; add it as a PNI deposit and tie it to the 5/6 deposit
  declare
    v_res  constant uuid := '5461cd57-a5ad-4188-b007-f623b0182e3e';
    v_bank constant uuid := 'bc7dd64c-22d8-495f-b715-e1053ab4d46a';
    v_pni uuid; v jsonb;
  begin
    if not exists (select 1 from public.bank_transaction b
                    where b.id = v_bank and b.llc_id = 'LLC-0008' and b.direction = 'credit' and b.amount = 150
                      and b.transaction_date = '2026-05-06' and b.status = 'pending_coding'
                      and coalesce(b.has_matched_payments, false) = false)
       or exists (select 1 from public.accounting_payment where bank_transaction_id = v_bank)
       or exists (select 1 from public.pni_transaction where bank_transaction_id = v_bank)
       or exists (select 1 from public.transaction_allocation where bank_transaction_id = v_bank)
       -- the ride charge for 100318 is already on her PNI ledger (moved from AR), and no PNI deposit carries check 176
       or not exists (select 1 from public.pni_transaction
                       where id = '82cca715-35d1-4e5f-8626-16ce922889ec' and resident_id = v_res and txn_type = 'purchase'
                         and amount = 150 and reference_number = 'AR:100318' and voided_at is null and deleted_at is null)
       or exists (select 1 from public.pni_transaction
                   where resident_id = v_res and txn_type = 'deposit' and reference_number = '176'
                     and voided_at is null and deleted_at is null)
       -- the ride invoice stays void
       or not exists (select 1 from public.accounting_invoice
                       where id = '81029211-7bfb-4be8-ada3-a8f423cba76f' and number = '100318-JH' and status = 'void' and balance = 0)
       or exists (select 1 from public.accounting_payment
                   where invoice_id = '81029211-7bfb-4be8-ada3-a8f423cba76f' and coalesce(is_soft_deleted, false) = false) then
      raise warning 'JH: PNI ledger, ride invoice or the 5/6 deposit no longer as read, nothing changed';
    else
      insert into public.pni_transaction
        (resident_id, llc_id, txn_type, amount, transaction_date, description, source_name, reference_number,
         notes, reimbursable, payment_method, cash_not_deposited)
      values (v_res, 'LLC-0008', 'deposit', 150, '2026-05-01',
              'Payment of transport invoice 100318 (check 176)', 'Resident', '176',
              'Added 2026-12-27 per leadership decision 2026-12-26 | Love and Serenity QB payment 4313, check 176, $150.00, 5/1/2026; QB applies it to invoice 100318 (ride 4/6/2026) | remote online deposit 5/6/2026',
              true, 'check', false)
      returning id into v_pni;

      v := public.reconcile_deposit_to_payments__impl(v_bank, '{}'::uuid[], array[v_pni]::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'pni_transaction', v_pni::text, 'create',
              jsonb_build_object('txn_type', 'deposit', 'amount', 150, 'transaction_date', '2026-05-01', 'reference_number', '176',
                                 'bank_transaction_id', v_bank)::text,
              'System', now(), 'per leadership decision 2026-12-26: check 176 recorded as a PNI deposit (ride 100318, which stays void as AR) and tied to the 5/6/2026 $150 deposit');
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'bank_transaction', v_bank::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'pni', jsonb_build_array(v_pni))::text,
              'System', now(), 'per leadership decision 2026-12-26: deposit tied to PNI deposit check 176');
      raise notice 'JH: PNI deposit % added and tied to the 5/6 deposit', v_pni;
    end if;
  end;
exception when others then raise warning 'JH skipped: %', sqlerrm;
end;
-- ===== blockA_JL.sql =====
begin  -- JL LLC-0001: six 9/30 legacy rows carry the wrong check; give each row the check QB applied to its invoice
  declare
    v_res constant uuid := '25b07eb2-ea7b-4f6b-9be9-f57da20a3195';
    v_plan jsonb := $plan$[
{"p":"746f5bb1-33cf-415d-b10c-4998d03987bf","inv":"67dc8e87-f103-45d4-8912-a2b8467e76f5","num":"155160-JL","old_ref":"751053","old_dt":"2025-09-04","ref":"749769","dt":"2025-07-07","qb":"6641"},
{"p":"4c77971d-2b73-4450-b23c-c2aa3f6a0514","inv":"98f15ece-6c86-43ab-a970-4745b035da8b","num":"155225-JL","old_ref":"751731","old_dt":"2025-10-06","ref":"100845(168)","dt":"2025-08-04","qb":"6642"},
{"p":"a450cc81-d81a-4272-bd83-caaca72c5048","inv":"ba0f8d70-9485-4e64-a820-9105e97416b3","num":"155274-JL","old_ref":"752922","old_dt":"2025-12-05","ref":"751053","dt":"2025-09-04","qb":"6643"},
{"p":"35e8a4b8-a83a-4e47-b570-4ce121a09c97","inv":"b6dd771b-1ba7-4075-9efa-30ab7c75b4f2","num":"155310-JL","old_ref":"755344","old_dt":"2026-03-30","ref":"752395","dt":"2025-09-04","qb":"6644"},
{"p":"9e4fd6c9-5a06-44d9-a864-f33c7f16318f","inv":"2616ba67-06d6-4e0f-8479-603d12060bfa","num":"155114-JL","old_ref":"752395","old_dt":"2025-09-04","ref":"751731","dt":"2025-10-06","qb":"6173"},
{"p":"408d20df-390d-4a96-beea-61b9be6dfa93","inv":"4f3e1675-69e7-4bab-9970-c269984780bf","num":"193483280-JL","old_ref":"755344","old_dt":"2026-03-30","ref":"752922","dt":"2025-12-05","qb":"6865"}
]$plan$::jsonb;
    e jsonb; n_ok int; v_paid numeric; v_bal numeric; v_st text; i record;
  begin
    -- every row exactly as read: right invoice, old check, old date, $4,200, live, unlinked, no QB id
    select count(*) into n_ok
      from jsonb_array_elements(v_plan) x
      join public.accounting_payment ap on ap.id = (x->>'p')::uuid
      join public.accounting_invoice ai on ai.id = ap.invoice_id
     where ap.invoice_id = (x->>'inv')::uuid and ai.number = x->>'num' and ai.resident_id = v_res
       and ap.resident_id = v_res and ap.llc_id = 'LLC-0001' and ai.llc_id = 'LLC-0001'
       and ap.amount = 4200 and ai.total = 4200 and ai.balance = 0 and ai.status = 'paid'
       and ap.reference_number = x->>'old_ref' and ap.payment_date = (x->>'old_dt')::date
       and coalesce(ap.is_soft_deleted, false) = false and coalesce(ap.status, '') <> 'reversed'
       and ap.bank_transaction_id is null and ap.qb_payment_id is null and coalesce(ap.is_legacy_import, false);
    if n_ok <> 6
       -- the two correct 755344 rows stay as they are, on the 8,400 deposit
       or (select count(*) from public.accounting_payment
            where id in ('55cb1f2b-07a7-4820-ac9e-051d8df316f1', '5168aa2e-9163-4878-bbc7-fc2104be43ac')
              and reference_number = '755344' and amount = 4200 and coalesce(is_soft_deleted, false) = false
              and bank_transaction_id = '9cc9baa9-3836-45af-a9a7-3041950f16b6'
              and invoice_id in ('6f3d644a-1c60-46fb-aec9-8c611ebef5c7', '914ae849-dc61-4628-b7cb-3103cb2836e4')) <> 2
       -- no other row already carries one of these QB payment ids
       or exists (select 1 from public.accounting_payment where qb_payment_id in ('6641','6642','6643','6644','6173','6865')) then
      raise warning 'JL: payment rows no longer as read (% of 6 matched), nothing changed', n_ok;
    else
      for e in select * from jsonb_array_elements(v_plan) loop
        update public.accounting_payment
           set reference_number = e->>'ref',
               payment_date = (e->>'dt')::date,
               qb_payment_id = e->>'qb',
               import_source = 'quickbooks',
               notes = coalesce(notes || ' | ', '') || 'Re-pointed 2026-12-27 per leadership decision 2026-12-26: QB payment '
                       || (e->>'qb') || ', check ' || (e->>'ref') || ', ' || (e->>'dt') || ', is the one QB applies to invoice '
                       || replace(e->>'num', '-JL', '') || ' (was check ' || (e->>'old_ref') || ', ' || (e->>'old_dt') || ')'
         where id = (e->>'p')::uuid and reference_number = e->>'old_ref' and invoice_id = (e->>'inv')::uuid;
        if not found then raise exception 'JL row % changed under us', e->>'p'; end if;

        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'accounting_payment', e->>'p', 'update',
                jsonb_build_object('reference_number', jsonb_build_array(e->>'old_ref', e->>'ref'),
                                   'payment_date', jsonb_build_array(e->>'old_dt', e->>'dt'),
                                   'qb_payment_id', jsonb_build_array(null, e->>'qb'),
                                   'import_source', jsonb_build_array(null, 'quickbooks'))::text,
                'System', now(),
                'per leadership decision 2026-12-26: check re-pointed to the invoice QB shows (' || (e->>'num') || '); amount and invoice unchanged');
      end loop;

      -- recompute each touched invoice from its live care payments (expected: unchanged, 4200 / 0 / paid)
      for i in select ai.* from public.accounting_invoice ai
                where ai.id in (select (x->>'inv')::uuid from jsonb_array_elements(v_plan) x) loop
        select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
         where invoice_id = i.id and coalesce(is_soft_deleted, false) = false
           and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
        v_bal := round(coalesce(i.total, 0) - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
        v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
        if v_paid <> i.amount_paid or v_bal <> i.balance or v_st <> i.status then
          update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = i.id;
          raise warning 'JL: invoice % recomputed %/%/% -> %/%/%', i.number, i.amount_paid, i.balance, i.status, v_paid, v_bal, v_st;
        end if;
      end loop;
      raise notice 'JL: 6 payment rows re-pointed to their QB checks';
    end if;
  end;
exception when others then raise warning 'JL skipped: %', sqlerrm;
end;
-- ===== blockA_SF.sql =====
begin  -- SF LLC-0010: tie check 1037 ($3,800, on 287-SF) to the 6/5 deposit; 287-SF stays $3,800 total, paid, balance 0 (leadership: leave invoices as paid)
  declare
    v_res  constant uuid := '8c44c497-2383-40ff-96b8-cb56f1b71499';
    v_inv  constant uuid := '678dba35-7e03-4869-9c29-080be4bb2255';
    v_pay  constant uuid := '9d8f2995-eb76-490e-821a-9cf474d35682';
    v_bank constant uuid := '80e8bf8e-8bd2-4799-804b-ad45dc63fc4d';
    v jsonb; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.accounting_invoice ai
                    where ai.id = v_inv and ai.number = '287-SF' and ai.resident_id = v_res and ai.llc_id = 'LLC-0010'
                      and ai.total = 3800 and ai.subtotal = 3800 and ai.amount_paid = 3800 and ai.balance = 0 and ai.status = 'paid'
                      and ai.credits_applied = 0 and ai.write_offs_applied = 0 and coalesce(ai.tax, 0) = 0
                      and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null)
       or exists (select 1 from public.invoice_line_item where invoice_id = v_inv)
       or (select count(*) from public.accounting_payment where invoice_id = v_inv) <> 1
       or not exists (select 1 from public.accounting_payment ap
                       where ap.id = v_pay and ap.invoice_id = v_inv and ap.amount = 3800 and ap.reference_number = '1037'
                         and ap.resident_id = v_res and ap.llc_id = 'LLC-0010' and ap.method = 'check'
                         and coalesce(ap.is_soft_deleted, false) = false and coalesce(ap.status, '') <> 'reversed'
                         and coalesce(ap.cash_not_deposited, false) = false and ap.bank_transaction_id is null
                         and coalesce(ap.payment_kind, 'care') = 'care')
       or not exists (select 1 from public.bank_transaction b
                       where b.id = v_bank and b.llc_id = 'LLC-0010' and b.direction = 'credit' and b.amount = 3800
                         and b.transaction_date = '2026-06-05' and b.status = 'pending_coding'
                         and coalesce(b.has_matched_payments, false) = false)
       or exists (select 1 from public.accounting_payment where bank_transaction_id = v_bank)
       or exists (select 1 from public.pni_transaction where bank_transaction_id = v_bank)
       or exists (select 1 from public.transaction_allocation where bank_transaction_id = v_bank) then
      raise warning 'SF: 287-SF, check 1037 or the 6/5 deposit no longer as read, nothing changed';
    else
      v := public.reconcile_deposit_to_payments__impl(v_bank, array[v_pay]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> 3800 or v_bal <> 0 or v_st <> 'paid' or i.total <> 3800 then
        raise exception '287-SF would be %/%/%', v_paid, v_bal, v_st;
      end if;
      -- 287-SF is not changed: total 3,800, paid 3,800, balance 0, paid (recomputed above only as a check)
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'bank_transaction', v_bank::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'payments', jsonb_build_array(v_pay))::text,
              'System', now(), 'per leadership decision 2026-12-26: 6/5/2026 $3,800 deposit tied to check 1037 (287-SF)');
      raise notice 'SF: check 1037 tied to the 6/5 deposit; 287-SF left at 3800 paid';
    end if;
  end;
exception when others then raise warning 'SF skipped: %', sqlerrm;
end;
-- ===== blockA_WD.sql =====
begin  -- WD LLC-0005: check 573 ($1,400, 4/6/2026, QB payment 577) has no CRM row; add it to 200-WD and tie it to the 4/6 mobile deposit
  declare
    v_res  constant uuid := '546d3f62-f82a-4dfe-9619-76289dcc6a5d';
    v_inv  constant uuid := 'a6b809a4-80b0-4d11-9e88-c3f8a8c137bb';
    v_bank constant uuid := '1bbd9ac4-6d1a-475d-94f5-f3a7630438a4';
    v_pay uuid; v jsonb; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.accounting_invoice ai
                    where ai.id = v_inv and ai.number = '200-WD' and ai.resident_id = v_res and ai.llc_id = 'LLC-0005'
                      and ai.total = 1400 and ai.amount_paid = 1400 and ai.balance = 0 and ai.status = 'paid'
                      and ai.credits_applied = 0 and ai.write_offs_applied = 0
                      and ai.payer_alias_id = '8b9b9573-03e5-488f-80c8-a750ce08d6f2'
                      and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null)
       or exists (select 1 from public.accounting_payment where invoice_id = v_inv)
       or exists (select 1 from public.accounting_payment
                   where resident_id = v_res and (qb_payment_id = '577' or (reference_number = '573' and coalesce(is_soft_deleted, false) = false)))
       or not exists (select 1 from public.bank_transaction b
                       where b.id = v_bank and b.llc_id = 'LLC-0005' and b.direction = 'credit' and b.amount = 1400
                         and b.transaction_date = '2026-04-06' and b.status = 'pending_coding'
                         and coalesce(b.has_matched_payments, false) = false)
       or exists (select 1 from public.accounting_payment where bank_transaction_id = v_bank)
       or exists (select 1 from public.pni_transaction where bank_transaction_id = v_bank)
       or exists (select 1 from public.transaction_allocation where bank_transaction_id = v_bank) then
      raise warning 'WD: 200-WD or the 4/6 deposit no longer as read, nothing changed';
    else
      -- 200-WD already counts $1,400 paid with no row behind it, so rows = total and nothing cascades
      insert into public.accounting_payment
        (llc_id, facility_id, invoice_id, customer_id, resident_id, payer_alias_id, amount, payment_date, method,
         reference_number, status, notes, is_soft_deleted, is_legacy_import, legacy_imported_at, qb_payment_id,
         import_source, payment_kind, cash_not_deposited)
      values ('LLC-0005', 'f1d61413-85e3-4c62-affd-54f7503c799a', v_inv, '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a', v_res,
              '8b9b9573-03e5-488f-80c8-a750ce08d6f2', 1400, '2026-04-06', 'check', '573', 'completed',
              'Added 2026-12-27 per leadership decision 2026-12-26 | Golden Residence QB payment 577, check 573, $1,400.00, 4/6/2026; QB applies it to invoice 200 | mobile deposit 4/6/2026',
              false, true, now(), '577', 'quickbooks', 'care', false)
      returning id into v_pay;

      v := public.reconcile_deposit_to_payments__impl(v_bank, array[v_pay]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'reconcile refused: %', v->>'error';
      end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> 1400 or v_bal <> 0 then
        raise exception '200-WD would be %/% after the insert', v_paid, v_bal;
      end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st
       where id = v_inv and (amount_paid, balance, status) is distinct from (v_paid, v_bal, v_st);

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_payment', v_pay::text, 'create',
              jsonb_build_object('invoice', '200-WD', 'amount', 1400, 'payment_date', '2026-04-06', 'reference_number', '573',
                                 'qb_payment_id', '577', 'bank_transaction_id', v_bank)::text,
              'System', now(), 'per leadership decision 2026-12-26: missing check 573 added to 200-WD and tied to the 4/6/2026 $1,400 deposit');
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'bank_transaction', v_bank::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'payments', jsonb_build_array(v_pay))::text,
              'System', now(), 'per leadership decision 2026-12-26: deposit tied to check 573 (200-WD)');
      raise notice 'WD: check 573 added (%) and tied to the 4/6 deposit', v_pay;
    end if;
  end;
exception when others then raise warning 'WD skipped: %', sqlerrm;
end;
-- ===== blockB_JL.sql =====
begin  -- JuL LLC-0006 (324-JL MasterCare payment tied to the 2026-08-12 $6,500 Bill.com deposit whose memo ends "Inv J")
  declare
    v_res constant uuid := '5f516ec3-d562-4c8f-8a35-c98fa92302da';
    v_inv constant uuid := 'f4b80287-39f8-4e1e-900b-c4e5a83f4d88';
    v_pay constant uuid := '860220fc-79c6-4189-afe7-b6eeb53f01e9';
    v_dep constant uuid := '37fc3453-d5cf-4a0b-a02f-e65e99d7da76';
    v jsonb;
  begin
    if not (
      (select count(*) from public.accounting_payment where id = v_pay and resident_id = v_res and invoice_id = v_inv and llc_id = 'LLC-0006'
         and amount = 6500 and payment_date = '2026-08-12' and bank_transaction_id is null
         and coalesce(is_soft_deleted,false) = false and coalesce(cash_not_deposited,false) = false and coalesce(status,'') <> 'reversed') = 1
      and (select count(*) from public.accounting_invoice where id = v_inv and number = '324-JL' and total = 6500 and balance = 0 and status = 'paid') = 1
      and (select count(*) from public.bank_transaction b where b.id = v_dep and b.llc_id = 'LLC-0006' and b.direction = 'credit' and b.amount = 6500
         and b.transaction_date = '2026-08-12' and b.status = 'pending_coding' and coalesce(b.has_matched_payments,false) = false
         and b.description like '%996KHISML17PX3R%Inv J%'
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
         and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)) = 1
    ) then
      raise warning 'JuL: payment or 2026-08-12 "Inv J" deposit no longer as read on 2026-12-27, skipped';
    else
      v := public.reconcile_deposit_to_payments__impl(v_dep, array[v_pay]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'JuL: reconcile refused: %', v->>'error';
      end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'Payment', v_pay::text, 'payment_bank_correction',
              'bank_transaction_id: null -> ' || v_dep::text || ' (2026-08-12 MasterCare Bill.com 996KHISML17PX3R "Inv J" 6500)', 'System', now(),
              'per leadership decision 2026-12-26: 324-JL MasterCare payment tied to the only 8/12 $6,500 Bill.com deposit marked "Inv J"; no amount, invoice or balance changed');
      raise notice 'JuL: 324-JL payment tied to deposit %', v_dep;
    end if;
  end;
exception when others then raise warning 'JuL skipped: %', sqlerrm;
end;
-- ===== blockB_KB.sql =====
begin  -- KB LLC-0004 (Kaiser 434802/434803/434804: totals back to QB, credits = QB credit memo $12.60, payment dates from QB 4039/4173)
  declare
    v_res constant uuid := '776382f7-fd33-4319-a6dc-1929c9668fd3';
    i802 constant uuid := '84e32701-fb50-4fd4-8709-d2bd14310f80';
    i803 constant uuid := 'ec4c7f28-1459-4529-a750-c367e6908c24';
    i804 constant uuid := '92ac0004-701e-46d5-bb9a-a8997f85c2fd';
    p803 constant uuid := '58d9c91b-7d1b-410b-b0d6-7a4cb78c1a76';
    p804 constant uuid := '01530e86-6170-4f2e-9cc0-fcfe1954548e';
    cm804 constant uuid := 'fc14e84c-96d5-49e9-8f49-b442669ade74';
    cm803 constant uuid := '0bb8e93f-4739-4a91-bf3c-7416134d54c1';
    v_note constant text := 'per leadership decision 2026-12-27: Kaiser invoices set back to the QB amounts (QB 434802 1096.77, 434803 4250, 434804 4250; QB credit memo LLC0004-INV-2026-0009 12.60 = 6.30 on each of 434803/434804; QB payments 4039 2025-05-21 and 4173 2025-07-16)';
    r record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not (
      (select count(*) from public.accounting_invoice where id = i802 and resident_id = v_res and llc_id = 'LLC-0004' and number = '434802-KB'
         and total = 1196.77 and amount_paid = 0 and credits_applied = 100 and write_offs_applied = 0 and balance = 1096.77 and status = 'open'
         and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      and (select count(*) from public.accounting_invoice where id = i803 and resident_id = v_res and llc_id = 'LLC-0004' and number = '434803-KB'
         and total = 4350 and amount_paid = 4243.70 and credits_applied = 106.30 and write_offs_applied = 0 and balance = 0 and status = 'paid'
         and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      and (select count(*) from public.accounting_invoice where id = i804 and resident_id = v_res and llc_id = 'LLC-0004' and number = '434804-KB'
         and total = 4350 and amount_paid = 4243.70 and credits_applied = 106.30 and write_offs_applied = 0 and balance = 0 and status = 'paid'
         and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      and (select count(*) from public.accounting_payment where id = p803 and invoice_id = i803 and amount = 4243.70 and payment_date = '2025-03-20'
         and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed' and bank_transaction_id is null) = 1
      and (select count(*) from public.accounting_payment where id = p804 and invoice_id = i804 and amount = 4243.70 and payment_date = '2025-03-20'
         and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed' and bank_transaction_id is null) = 1
      -- only these two live payments touch the three invoices
      and (select count(*) from public.accounting_payment where invoice_id in (i802, i803, i804)
         and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 2
      -- the two 6.30 credit memo rows still sit on 434803/434804
      and (select count(*) from public.accounting_invoice where id = cm804 and applied_to_invoice_id = i804 and total = -6.30 and status = 'credit_memo') = 1
      and (select count(*) from public.accounting_invoice where id = cm803 and applied_to_invoice_id = i803 and total = -6.30 and status = 'credit_memo') = 1
    ) then
      raise warning 'KB: invoices/payments no longer as read on 2026-12-27, skipped';
    else
      -- payment dates from QB (4039 paid 434803 on 2025-05-21; 4173 paid 434804 on 2025-07-16)
      update public.accounting_payment set payment_date = '2025-05-21', updated_at = now() where id = p803 and payment_date = '2025-03-20';
      if not found then raise exception 'KB: payment % date not updated', p803; end if;
      update public.accounting_payment set payment_date = '2025-07-16', updated_at = now() where id = p804 and payment_date = '2025-03-20';
      if not found then raise exception 'KB: payment % date not updated', p804; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'Payment', p803::text, 'payment_edited', 'payment_date: 2025-03-20 -> 2025-05-21', 'System', now(), v_note),
        (v_res::text, 'Payment', p804::text, 'payment_edited', 'payment_date: 2025-03-20 -> 2025-07-16', 'System', now(), v_note);

      -- totals and credits, then balance/status recomputed from live care payments
      for r in select * from (values (i802, 1096.77::numeric, 0.00::numeric, 1196.77::numeric, 100.00::numeric),
                                     (i803, 4250.00, 6.30, 4350.00, 106.30),
                                     (i804, 4250.00, 6.30, 4350.00, 106.30)) t(id, new_total, new_cred, old_total, old_cred) loop
        select coalesce(sum(amount),0) into v_paid from public.accounting_payment
         where invoice_id = r.id and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed' and payment_kind = 'care';
        v_bal := round(r.new_total - v_paid - r.new_cred, 2);
        select case when v_bal <= 0 then 'paid' when status = 'overdue' then 'overdue' else 'open' end into v_st
          from public.accounting_invoice where id = r.id;
        update public.accounting_invoice
           set subtotal = r.new_total, total = r.new_total, credits_applied = r.new_cred,
               amount_paid = v_paid, balance = v_bal, status = v_st, updated_at = now(),
               correction_note = coalesce(correction_note || ' | ', '') || 'Set back to QB amounts; $100 late-fee adjustment removed (leadership decision 2026-12-27)'
         where id = r.id and total = r.old_total and credits_applied = r.old_cred;
        if not found then raise exception 'KB: invoice % not updated', r.id; end if;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'Invoice', r.id::text, 'edited',
                format('total/subtotal: %s -> %s; credits_applied: %s -> %s; amount_paid: %s; balance -> %s; status -> %s',
                       r.old_total, r.new_total, r.old_cred, r.new_cred, v_paid, v_bal, v_st),
                'System', now(), v_note);
      end loop;

      if (select balance from public.accounting_invoice where id = i802) <> 1096.77
         or (select balance from public.accounting_invoice where id = i803) <> 0
         or (select balance from public.accounting_invoice where id = i804) <> 0 then
        raise exception 'KB: balances after are not 1096.77 / 0 / 0';
      end if;
      raise notice 'KB: 434802/434803/434804 set to 1096.77/4250/4250, credits 0/6.30/6.30, two payment dates moved';
    end if;
  end;
exception when others then raise warning 'KB skipped: %', sqlerrm;
end;
-- ===== blockB_VN.sql =====
begin  -- VN LLC-0005 (244-VN payment, check 756923, tied to the 2026-06-22 $1,343.54 mobile deposit)
  declare
    v_res constant uuid := '0eae31a0-cdee-441e-9fda-a53241b6b9ab';
    v_inv constant uuid := '64624474-30b0-45e7-8797-8962e724a142';
    v_pay constant uuid := 'ee6abdd0-2dc1-42b1-9ca5-60503791ff20';
    v_dep constant uuid := '2a9b027d-a210-40ae-baf5-ba2261f862ee';
    v jsonb;
  begin
    if not (
      (select count(*) from public.accounting_payment where id = v_pay and resident_id = v_res and invoice_id = v_inv and llc_id = 'LLC-0005'
         and amount = 1343.54 and reference_number = '756923' and payment_date = '2026-06-05' and bank_transaction_id is null
         and coalesce(is_soft_deleted,false) = false and coalesce(cash_not_deposited,false) = false and coalesce(status,'') <> 'reversed') = 1
      and (select count(*) from public.accounting_invoice where id = v_inv and number = '244-VN' and total = 1343.54 and balance = 0 and status = 'paid') = 1
      and (select count(*) from public.bank_transaction b where b.id = v_dep and b.llc_id = 'LLC-0005' and b.direction = 'credit' and b.amount = 1343.54
         and b.transaction_date = '2026-06-22' and b.status = 'pending_coding' and coalesce(b.has_matched_payments,false) = false
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
         and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)) = 1
    ) then
      raise warning 'VN: payment or 2026-06-22 deposit no longer as read on 2026-12-27, skipped';
    else
      v := public.reconcile_deposit_to_payments__impl(v_dep, array[v_pay]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then
        raise exception 'VN: reconcile refused: %', v->>'error';
      end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'Payment', v_pay::text, 'payment_bank_correction',
              'bank_transaction_id: null -> ' || v_dep::text || ' (2026-06-22 mobile deposit 1343.54)', 'System', now(),
              'per leadership decision 2026-12-26: check 756923 on 244-VN tied to its bank deposit; no amount, invoice or balance changed');
      raise notice 'VN: 244-VN payment tied to deposit %', v_dep;
    end if;
  end;
exception when others then raise warning 'VN skipped: %', sqlerrm;
end;
-- ===== blockB_YA.sql =====
begin  -- YA LLC-0004 (void 6943-YA; check 7211 $14,400 = QB payment 5544 stays only on 435130/435131/435132)
  declare
    v_res constant uuid := '3db27ba4-ba21-44be-b26f-c98d40fd9898';
    v_inv constant uuid := 'fc165382-ced2-41bd-bd45-ff8098ad1de0';   -- 6943-YA
    v_pay constant uuid := '80621398-83c0-470b-9b22-109dc4b6896a';   -- 4th row of check 7211, on 6943-YA
    i130 constant uuid := '9dd8d6b9-de6e-44c7-aee1-6ba650548749';
    i131 constant uuid := '339bc4d8-3130-4e8c-8222-c93d9469f098';
    i132 constant uuid := 'd875126f-200e-4a0f-bd0f-c6516777f9d5';
    p130 constant uuid := '2d2efc3d-c8ad-4fa0-9092-37724a73c846';
    p131 constant uuid := '12f69811-5e9f-416c-87ba-81c8068b88b8';
    p132 constant uuid := '86108e73-a81d-42c6-befb-d4b010b36177';
    v_note constant text := 'per leadership decision 2026-12-26: 6943-YA is not a QB invoice (6943 is the check that paid 434983); QB payment 5544, check 7211 $14,400, is applied only to 435130/435131/435132';
    v_paid numeric;
  begin
    if not (
      (select count(*) from public.accounting_invoice where id = v_inv and resident_id = v_res and llc_id = 'LLC-0004' and number = '6943-YA'
         and total = 4800 and amount_paid = 4800 and balance = 0 and status = 'paid' and voided_at is null and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_payment where id = v_pay and invoice_id = v_inv and resident_id = v_res and amount = 4800
         and reference_number = '7211' and payment_date = '2026-02-13' and bank_transaction_id is null
         and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 1
      -- 6943-YA carries no other live payment
      and (select count(*) from public.accounting_payment where invoice_id = v_inv and coalesce(is_soft_deleted,false) = false) = 1
      -- the three correct 7211 rows, each 4800 on its own ASC invoice, unlinked
      and (select count(*) from public.accounting_payment p join public.accounting_invoice i on i.id = p.invoice_id
            where (p.id, p.invoice_id) in ((p130, i130), (p131, i131), (p132, i132))
              and p.amount = 4800 and p.reference_number = '7211' and p.bank_transaction_id is null
              and coalesce(p.is_soft_deleted,false) = false and coalesce(p.status,'') <> 'reversed'
              and i.total = 4800 and i.balance = 0 and i.status = 'paid') = 3
      -- check 7211 has exactly these four live rows for this resident (sum 19,200 today)
      and (select count(*) from public.accounting_payment where resident_id = v_res and reference_number = '7211'
            and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 4
    ) then
      raise warning 'YA: 6943-YA or the check 7211 rows no longer as read on 2026-12-27, skipped';
    else
      -- the extra 7211 row is soft-deleted (not moved): the check is fully used by the three QB invoices
      update public.accounting_payment
         set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'system',
             soft_deleted_reason = 'Check 7211 ($14,400, QB payment 5544) pays only 435130/435131/435132; this 4th $4,800 row on 6943-YA was extra (leadership decision 2026-12-26)',
             updated_at = now()
       where id = v_pay and coalesce(is_soft_deleted,false) = false;
      if not found then raise exception 'YA: payment % not soft-deleted', v_pay; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'Payment', v_pay::text, 'payment_voided', 'is_soft_deleted: false -> true (4800, check 7211, was on 6943-YA)', 'System', now(), v_note);

      select coalesce(sum(amount),0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed' and payment_kind = 'care';
      if v_paid <> 0 then raise exception 'YA: 6943-YA still has live payments (%)', v_paid; end if;
      update public.accounting_invoice
         set status = 'void', voided_at = now(), voided_by_email = 'system',
             void_reason = 'Not a QB invoice: 6943 is the check number that paid 434983 (QB payment 5329). Voided per leadership decision 2026-12-26.',
             amount_paid = 0, balance = 0, updated_at = now()
       where id = v_inv and status = 'paid' and voided_at is null;
      if not found then raise exception 'YA: 6943-YA not voided'; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'Invoice', v_inv::text, 'voided', 'status: paid -> void; amount_paid: 4800 -> 0; balance: 0 -> 0', 'System', now(), v_note);

      if (select coalesce(sum(amount),0) from public.accounting_payment where resident_id = v_res and reference_number = '7211'
            and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') <> 14400 then
        raise exception 'YA: check 7211 live total is not 14400 after the change';
      end if;
      raise notice 'YA: 6943-YA voided, extra 7211 row soft-deleted; 7211 now 14,400 on 435130/435131/435132';
    end if;
  end;
exception when others then raise warning 'YA skipped: %', sqlerrm;
end;
-- ===== blockC_AW.sql =====
begin  -- AW LLC-0001: void 225-AWW, swap the two 6/5 bank links (AW <-> HN), add QB payment 8389 part for 281-AW, put the 9/21 QB Payments deposit on account
  declare
    v_res   constant uuid := 'f1e4fff5-06f0-4c13-86b0-b0dbc1a40140';
    v_hn    constant uuid := '2b7746bd-ea1b-46c4-97f4-b248d8096ced';
    v_pa    constant uuid := '4ed10c09-bb96-4097-a3a7-c1602e15a875';   -- MasterCare recuperative
    v_fac   constant uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
    v_cust  constant uuid := 'e1714c99-35bc-4215-a5e0-0d79ea661e1a';
    v_aww   constant uuid := 'c697be09-86a6-4c48-8cc8-52d9eb0e9d04';   -- 225-AWW (duplicate of 268-AW)
    v_i281  constant uuid := '9aa3068d-50d9-4da7-9967-974f113c5347';   -- 281-AW
    v_i426  constant uuid := '884af5eb-e746-4177-ab30-eba1b508b651';   -- 193483426-AW
    v_i282  constant uuid := 'c00cea09-a312-40a2-abe3-3c845aa80fdd';   -- 282-HN
    v_p_aww constant uuid := 'b30e01f1-b3a8-44e1-98d3-126ccd71df85';   -- 9/21 Bill.com $3,243.20 on 225-AWW
    v_p_209 constant uuid := '0ed91eff-72ee-4a42-8ad6-cb6d862cb0f5';   -- 4/8 $2,635.10 on 209-AW, unlinked
    v_p_426 constant uuid := 'cfc58b93-463f-420c-892d-f8b087f98c66';   -- AW 6/5 $3,040.50 on 193483426-AW
    v_p_hn  constant uuid := '96c18e2b-9815-49e3-83b0-e2546bd2eeff';   -- HN 6/5 $3,040.50 on 282-HN
    v_b_rnet constant uuid := '63924081-659c-4d46-9504-44ed56adba09';  -- 6/5 016RNETGK "Inv A"
    v_b_ivfk constant uuid := 'e72d2c62-b920-4429-9e51-e20f7334b1af';  -- 6/5 016IVFKCO "Inv H"
    v_b_0408 constant uuid := '42df8c7e-ef6a-4c4f-b1eb-e24bb036ffe0';  -- 4/8 $5,675.60 (QB 8389)
    v_b_0921 constant uuid := 'ac34f03d-ccbe-4675-9fd2-3543aa467fc6';  -- 9/21 INTUIT $3,243.20 (QB 8337)
    v_b_aww  constant uuid := '366cf7e5-2a42-4527-abfc-d8580a904d08';  -- 9/21 Bill.com $3,243.20 (stays on b30e01f1)
    v_case  constant uuid := '70c22fe9-51d4-4f1c-8d17-67e212d88012';   -- AW MasterCare recup collection case
    v_note  constant text := 'per leadership decision 2026-12-26 (QB/bank rebuild of AW Feb-May 2026 MasterCare recup)';
    v jsonb; v_new281 uuid; v_newacct uuid; i record; v_paid numeric; v_bal numeric; v_st text; v_open numeric;
  begin
    ---------------------------------------------------------------- guards: everything exactly as read 2026-12-27
    if not exists (select 1 from public.accounting_invoice ai
                    where ai.id = v_aww and ai.number = '225-AWW' and ai.resident_id = v_res and ai.llc_id = 'LLC-0001'
                      and ai.payer_alias_id = v_pa and ai.total = 3243.20 and ai.amount_paid = 3243.20 and ai.balance = 0
                      and ai.status = 'paid' and ai.voided_at is null and coalesce(ai.is_soft_deleted, false) = false
                      and ai.period_start = '2026-03-16' and ai.period_end = '2026-03-31')
       or (select count(*) from public.accounting_payment where invoice_id = v_aww) <> 1
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_p_aww and p.invoice_id = v_aww and p.amount = 3243.20 and p.bank_transaction_id = v_b_aww
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed')
       or not exists (select 1 from public.accounting_invoice ai
                       where ai.id = v_i281 and ai.number = '281-AW' and ai.resident_id = v_res and ai.payer_alias_id = v_pa
                         and ai.total = 3040.50 and ai.balance = 3040.50 and ai.amount_paid = 0 and ai.status = 'open'
                         and coalesce(ai.credits_applied, 0) = 0 and coalesce(ai.write_offs_applied, 0) = 0
                         and ai.facility_id = v_fac and ai.customer_id = v_cust and ai.llc_id = 'LLC-0001'
                         and ai.voided_at is null and coalesce(ai.is_soft_deleted, false) = false)
       or exists (select 1 from public.accounting_payment where invoice_id = v_i281)
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_p_209 and p.resident_id = v_res and p.amount = 2635.10 and p.bank_transaction_id is null
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.cash_not_deposited, false) = false)
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_p_426 and p.invoice_id = v_i426 and p.resident_id = v_res and p.amount = 3040.50
                         and p.bank_transaction_id = v_b_ivfk and coalesce(p.is_soft_deleted, false) = false)
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_p_hn and p.invoice_id = v_i282 and p.resident_id = v_hn and p.amount = 3040.50
                         and p.bank_transaction_id = v_b_rnet and p.llc_id = 'LLC-0001' and coalesce(p.is_soft_deleted, false) = false)
       or (select count(*) from public.accounting_payment where bank_transaction_id in (v_b_rnet, v_b_ivfk)) <> 2
       or (select count(*) from public.bank_transaction b
            where b.llc_id = 'LLC-0001' and b.direction = 'credit' and b.amount = 3040.50 and b.status = 'reconciled'
              and b.transaction_date = '2026-06-05' and b.id in (v_b_rnet, v_b_ivfk)) <> 2
       or (select count(*) from public.bank_transaction b
            where b.llc_id = 'LLC-0001' and b.direction = 'credit' and b.status = 'pending_coding'
              and coalesce(b.has_matched_payments, false) = false
              and ((b.id = v_b_0408 and b.amount = 5675.60 and b.transaction_date = '2026-04-08')
                or (b.id = v_b_0921 and b.amount = 3243.20 and b.transaction_date = '2026-09-21'))) <> 2
       or exists (select 1 from public.accounting_payment where bank_transaction_id in (v_b_0408, v_b_0921))
       or exists (select 1 from public.pni_transaction where bank_transaction_id in (v_b_0408, v_b_0921, v_b_rnet, v_b_ivfk))
       or exists (select 1 from public.transaction_allocation where bank_transaction_id in (v_b_0408, v_b_0921, v_b_rnet, v_b_ivfk))
       or exists (select 1 from public.accounting_payment where llc_id = 'LLC-0001' and qb_payment_id in ('8389', '8337'))
       or not exists (select 1 from public.collection_case c
                       where c.id = v_case and c.resident_id = v_res and c.payer_alias_id = v_pa
                         and c.status <> 'closed' and c.balance_due = 3040.50) then
      raise warning 'AW: invoices, payments or deposits no longer as read, nothing changed';
    else
      ---------------------------------------------------------------- 1. void 225-AWW; its payment goes on account
      update public.accounting_payment
         set invoice_id = null,
             notes = coalesce(notes || ' | ', '') || 'Moved off 225-AWW (voided as a duplicate of 268-AW) to MasterCare recup cash on account 2026-12-27, ' || v_note
       where id = v_p_aww and invoice_id = v_aww;
      if not found then raise exception 'payment on 225-AWW moved under us'; end if;

      update public.accounting_invoice
         set status = 'void', voided_at = now(), voided_by_email = 'system', amount_paid = 0, balance = 0,
             void_reason = 'Duplicate of 268-AW (same 3/16-3/31 period, created 9/26/2026); QB has no invoice 225-AWW. Voided ' || v_note
       where id = v_aww and status = 'paid';
      if not found then raise exception '225-AWW changed under us'; end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_aww::text, 'void',
              jsonb_build_object('status', jsonb_build_array('paid', 'void'), 'amount_paid', jsonb_build_array(3243.20, 0), 'balance', jsonb_build_array(0, 0))::text,
              'System', now(), v_note || ': 225-AWW voided as a duplicate of 268-AW'),
             (v_res::text, 'accounting_payment', v_p_aww::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(v_aww, null), 'bank_transaction_id', v_b_aww)::text,
              'System', now(), v_note || ': 9/21 Bill.com $3,243.20 kept on its deposit, moved to cash on account');

      ---------------------------------------------------------------- 2. swap the 6/5 links: RNETGK "Inv A" is AW, IVFKCO "Inv H" is HN
      v := public.unreconcile_deposit__impl(v_b_rnet);
      if not coalesce((v->>'ok')::boolean, false) or (v->>'payments_unlinked')::int <> 1 or (v->>'pni_unlinked')::int <> 0 then
        raise exception 'unreconcile RNETGK: %', v;
      end if;
      v := public.unreconcile_deposit__impl(v_b_ivfk);
      if not coalesce((v->>'ok')::boolean, false) or (v->>'payments_unlinked')::int <> 1 or (v->>'pni_unlinked')::int <> 0 then
        raise exception 'unreconcile IVFKCO: %', v;
      end if;
      v := public.reconcile_deposit_to_payments__impl(v_b_ivfk, array[v_p_hn]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile IVFKCO -> HN refused: %', v->>'error'; end if;
      v := public.reconcile_deposit_to_payments__impl(v_b_rnet, array[v_p_426]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile RNETGK -> AW refused: %', v->>'error'; end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'bank_transaction', v_b_rnet::text, 'reconcile',
              jsonb_build_object('payments', jsonb_build_array(jsonb_build_array(v_p_hn), jsonb_build_array(v_p_426)))::text,
              'System', now(), v_note || ': 016RNETGK "Inv A" is QB payment 8072 for AW 193483426; was tied to HN 282-HN'),
             (v_hn::text, 'bank_transaction', v_b_ivfk::text, 'reconcile',
              jsonb_build_object('payments', jsonb_build_array(jsonb_build_array(v_p_426), jsonb_build_array(v_p_hn)))::text,
              'System', now(), v_note || ': 016IVFKCO "Inv H" is QB payment 8197 for HN 282; was tied to AW 193483426-AW');

      ---------------------------------------------------------------- 3. 4/8 $5,675.60 = QB 8389 (209 $2,635.10 + 281 $3,040.50)
      insert into public.accounting_payment
        (llc_id, facility_id, invoice_id, customer_id, resident_id, payer_alias_id, amount, payment_date, method,
         reference_number, status, notes, is_soft_deleted, is_legacy_import, legacy_imported_at, qb_payment_id,
         import_source, payment_kind, cash_not_deposited)
      values ('LLC-0001', v_fac, v_i281, v_cust, v_res, v_pa, 3040.50, '2026-04-08', 'ach', '015VMNIRNMXUH7K', 'completed',
              'Added 2026-12-27 ' || v_note || ' | QB payment 8389 ($5,675.60, 4/8/2026) applies $3,040.50 to invoice 281 | ACH 015VMNIRNMXUH7K',
              false, true, now(), '8389', 'quickbooks', 'care', false)
      returning id into v_new281;

      v := public.reconcile_deposit_to_payments__impl(v_b_0408, array[v_p_209, v_new281]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 4/8 refused: %', v->>'error'; end if;

      select * into i from public.accounting_invoice where id = v_i281;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_i281 and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> 3040.50 or v_bal <> 0 then raise exception '281-AW would be %/%', v_paid, v_bal; end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = v_i281;

      -- the insert trigger read the old stored balance; recompute the case the same way it does
      select coalesce(sum(ai.balance), 0) into v_open from public.accounting_invoice ai
       where ai.resident_id = v_res and ai.payer_alias_id = v_pa and ai.status not in ('paid', 'void')
         and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null;
      update public.collection_case set balance_due = v_open, last_activity_at = now() where id = v_case;
      if v_open <= 0 then
        update public.collection_case
           set status = 'closed', closed_at = now(), balance_due = 0,
               notes = coalesce(notes || ' | ', '') || 'Closed 2026-12-27 - 281-AW was paid by QB payment 8389 on 4/8/2026, ' || v_note
         where id = v_case and status <> 'closed';
        update public.collection_payment_plan set status = 'completed', updated_at = now()
         where collection_case_id = v_case and status = 'active';
        update public.collections_worklist_item set status = 'done', completed_at = now()
         where collection_case_id = v_case and status = 'open';
      end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_payment', v_new281::text, 'create',
              jsonb_build_object('invoice', '281-AW', 'amount', 3040.50, 'payment_date', '2026-04-08', 'qb_payment_id', '8389', 'bank_transaction_id', v_b_0408)::text,
              'System', now(), v_note || ': QB 8389 share for 281-AW'),
             (v_res::text, 'accounting_invoice', v_i281::text, 'update',
              jsonb_build_object('amount_paid', jsonb_build_array(0, v_paid), 'balance', jsonb_build_array(3040.50, v_bal), 'status', jsonb_build_array('open', v_st))::text,
              'System', now(), v_note || ': 281-AW paid by QB 8389'),
             (v_res::text, 'bank_transaction', v_b_0408::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'payments', jsonb_build_array(v_p_209, v_new281))::text,
              'System', now(), v_note || ': 4/8 $5,675.60 = 209-AW $2,635.10 + 281-AW $3,040.50'),
             (v_res::text, 'collection_case', v_case::text, 'update',
              jsonb_build_object('balance_due', jsonb_build_array(3040.50, v_open))::text,
              'System', now(), v_note || ': recomputed after 281-AW was paid');

      ---------------------------------------------------------------- 4. 9/21 INTUIT $3,243.20 = QB 8337 (invoice 268): on account, 268-AW is already paid
      insert into public.accounting_payment
        (llc_id, facility_id, invoice_id, customer_id, resident_id, payer_alias_id, amount, payment_date, method,
         reference_number, status, notes, is_soft_deleted, is_legacy_import, legacy_imported_at, qb_payment_id,
         import_source, payment_kind, cash_not_deposited)
      values ('LLC-0001', v_fac, null, v_cust, v_res, v_pa, 3243.20, '2026-09-18', 'ach', '84222Z', 'completed',
              'Added 2026-12-27 ' || v_note || ' | QB Payments 8337 (84222Z, 9/18/2026, deposit 8344) for invoice 268; 268-AW already shows paid by the 8/10 receipt, so held as cash on account | bank deposit 9/21 INTUIT 260919',
              false, true, now(), '8337', 'quickbooks', 'care', false)
      returning id into v_newacct;

      v := public.reconcile_deposit_to_payments__impl(v_b_0921, array[v_newacct]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 9/21 refused: %', v->>'error'; end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_payment', v_newacct::text, 'create',
              jsonb_build_object('invoice', null, 'amount', 3243.20, 'payment_date', '2026-09-18', 'qb_payment_id', '8337', 'bank_transaction_id', v_b_0921)::text,
              'System', now(), v_note || ': QB Payments 8337 held on account'),
             (v_res::text, 'bank_transaction', v_b_0921::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'payments', jsonb_build_array(v_newacct))::text,
              'System', now(), v_note || ': 9/21 INTUIT deposit tied to QB 8337');

      raise notice 'AW: 225-AWW voided, 6/5 links swapped, 281-AW paid (%), 9/21 on account (%)', v_new281, v_newacct;
    end if;
  end;
exception when others then raise warning 'AW skipped: %', sqlerrm;
end;
-- ===== blockC_credits.sql =====
begin  -- RW LLC-0012: $100.00 unapplied (check 4118, QB 2520) cleared by a clearing invoice; no refund
  declare
    v_res  constant uuid := 'bb0d879b-67f2-4dcf-b6ab-806252611381';
    v_pay  constant uuid := '265e3285-aa1a-4340-8bc6-3d145310e4a5';
    v_fac  constant uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
    v_cust constant uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
    v_pa   constant uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';   -- private_pay_full_private_pay
    v_amt  constant numeric := 100.00;
    v_txt  constant text := 'Clears credit balance - we will not be refunding the resident unless requested (per leadership decision 2026-12-26)';
    v_today date := (now() at time zone 'America/Los_Angeles')::date;
    v_num text; v_inv uuid; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.resident r where r.id = v_res and r.status = 'discharged')
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_pay and p.resident_id = v_res and p.invoice_id is null and p.amount = v_amt
                         and p.llc_id = 'LLC-0012' and p.payer_alias_id = v_pa and p.facility_id = v_fac
                         and p.qb_payment_id = '2520' and p.reference_number = '4118'
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                         and coalesce(p.payment_kind, 'care') = 'care')
       or exists (select 1 from public.accounting_invoice ai where ai.resident_id = v_res and ai.notes = v_txt)
       or exists (select 1 from public.collection_case c where c.resident_id = v_res and c.status <> 'closed') then
      raise warning 'RW: credit no longer as read, nothing changed';
    else
      v_num := public.claim_invoice_number__impl('LLC-0012'::text, null::integer);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0012', v_fac, v_cust, v_res, v_pa, v_num, v_today, v_today, v_today, v_today,
              v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'manual_charge',
              'not_sent', v_txt, false, false, 'system')
      returning id into v_inv;

      update public.accounting_payment
         set invoice_id = v_inv,
             notes = coalesce(notes || ' | ', '') || 'Applied 2026-12-27 to clearing invoice ' || v_num || ' - ' || v_txt
       where id = v_pay and invoice_id is null;
      if not found then raise exception 'payment moved under us'; end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> v_amt or v_bal <> 0 then raise exception 'clearing invoice would be %/%', v_paid, v_bal; end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = v_inv;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
              jsonb_build_object('number', v_num, 'invoice_type', 'manual_charge', 'total', v_amt, 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-26: clearing invoice for the $100.00 credit, no refund unless requested'),
             (v_res::text, 'accounting_payment', v_pay::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: unapplied check 4118 applied to clearing invoice ' || v_num);
      raise notice 'RW: clearing invoice % (%) for $100.00', v_num, v_inv;
    end if;
  end;
exception when others then raise warning 'RW skipped: %', sqlerrm;
end;
begin  -- JW LLC-0012: $0.01 unapplied (check 254, QB 2513) cleared by a clearing invoice; no refund
  declare
    v_res  constant uuid := '6b1e0df2-b08a-455a-884d-47ba7139d7f0';
    v_pay  constant uuid := '6f0e8bc6-efb4-41c2-b0f6-f9a9429177aa';
    v_fac  constant uuid := '221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc';
    v_cust constant uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
    v_pa   constant uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';   -- private_pay_full_private_pay
    v_amt  constant numeric := 0.01;
    v_txt  constant text := 'Clears credit balance - we will not be refunding the resident unless requested (per leadership decision 2026-12-26)';
    v_today date := (now() at time zone 'America/Los_Angeles')::date;
    v_num text; v_inv uuid; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.resident r where r.id = v_res and r.status = 'discharged')
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_pay and p.resident_id = v_res and p.invoice_id is null and p.amount = v_amt
                         and p.llc_id = 'LLC-0012' and p.payer_alias_id = v_pa and p.facility_id = v_fac
                         and p.qb_payment_id = '2513' and p.reference_number = '254'
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                         and coalesce(p.payment_kind, 'care') = 'care')
       or exists (select 1 from public.accounting_invoice ai where ai.resident_id = v_res and ai.notes = v_txt)
       or exists (select 1 from public.collection_case c where c.resident_id = v_res and c.status <> 'closed') then
      raise warning 'JW: credit no longer as read, nothing changed';
    else
      v_num := public.claim_invoice_number__impl('LLC-0012'::text, null::integer);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0012', v_fac, v_cust, v_res, v_pa, v_num, v_today, v_today, v_today, v_today,
              v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'manual_charge',
              'not_sent', v_txt, false, false, 'system')
      returning id into v_inv;

      update public.accounting_payment
         set invoice_id = v_inv,
             notes = coalesce(notes || ' | ', '') || 'Applied 2026-12-27 to clearing invoice ' || v_num || ' - ' || v_txt
       where id = v_pay and invoice_id is null;
      if not found then raise exception 'payment moved under us'; end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> v_amt or v_bal <> 0 then raise exception 'clearing invoice would be %/%', v_paid, v_bal; end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = v_inv;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
              jsonb_build_object('number', v_num, 'invoice_type', 'manual_charge', 'total', v_amt, 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-26: clearing invoice for the $0.01 credit, no refund unless requested'),
             (v_res::text, 'accounting_payment', v_pay::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: unapplied check 254 applied to clearing invoice ' || v_num);
      raise notice 'JW: clearing invoice % (%) for $0.01', v_num, v_inv;
    end if;
  end;
exception when others then raise warning 'JW skipped: %', sqlerrm;
end;
begin  -- DG LLC-0012: $919.35 unapplied (check 1233, QB 944) cleared by a clearing invoice; no refund
  declare
    v_res  constant uuid := '31dcacf1-4913-404f-b7b0-5f07e5d78b5b';
    v_pay  constant uuid := 'eeac0948-b4a3-4da9-97e0-3ff28544adfc';
    v_fac  constant uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
    v_cust constant uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
    v_pa   constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';   -- private_pay
    v_amt  constant numeric := 919.35;
    v_txt  constant text := 'Clears credit balance - we will not be refunding the resident unless requested (per leadership decision 2026-12-26)';
    v_today date := (now() at time zone 'America/Los_Angeles')::date;
    v_num text; v_inv uuid; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.resident r where r.id = v_res and r.status = 'deceased')
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_pay and p.resident_id = v_res and p.invoice_id is null and p.amount = v_amt
                         and p.llc_id = 'LLC-0012' and p.payer_alias_id = v_pa and p.facility_id = v_fac
                         and p.qb_payment_id = '944' and p.reference_number = '1233' and p.bank_transaction_id is null
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                         and coalesce(p.cash_not_deposited, false) = false and coalesce(p.payment_kind, 'care') = 'care')
       or (select coalesce(sum(p.amount), 0) from public.accounting_payment p
            where p.resident_id = v_res and p.payer_alias_id = v_pa and p.llc_id = 'LLC-0012' and p.invoice_id is null
              and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
              and coalesce(p.payment_kind, 'care') = 'care') <> v_amt
       or exists (select 1 from public.accounting_invoice ai where ai.resident_id = v_res and ai.notes = v_txt)
       or exists (select 1 from public.collection_case c where c.resident_id = v_res and c.status <> 'closed') then
      raise warning 'DG: credit no longer as read, nothing changed';
    else
      v_num := public.claim_invoice_number__impl('LLC-0012'::text, null::integer);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0012', v_fac, v_cust, v_res, v_pa, v_num, v_today, v_today, v_today, v_today,
              v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'manual_charge',
              'not_sent', v_txt, false, false, 'system')
      returning id into v_inv;

      update public.accounting_payment
         set invoice_id = v_inv,
             notes = coalesce(notes || ' | ', '') || 'Applied 2026-12-27 to clearing invoice ' || v_num || ' - ' || v_txt
       where id = v_pay and invoice_id is null;
      if not found then raise exception 'payment moved under us'; end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> v_amt or v_bal <> 0 then raise exception 'clearing invoice would be %/%', v_paid, v_bal; end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = v_inv;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
              jsonb_build_object('number', v_num, 'invoice_type', 'manual_charge', 'total', v_amt, 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-26: clearing invoice for the $919.35 credit, no refund unless requested'),
             (v_res::text, 'accounting_payment', v_pay::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: unapplied check 1233 applied to clearing invoice ' || v_num);
      raise notice 'DG: clearing invoice % (%) for $919.35', v_num, v_inv;
    end if;
  end;
exception when others then raise warning 'DG skipped: %', sqlerrm;
end;
begin  -- DD LLC-0012: $670.23 unapplied (check 1340044, QB 2012; her MasterCare $1.92 is not touched) cleared by a clearing invoice; no refund
  declare
    v_res  constant uuid := '3a7c2724-a988-4d77-9f8f-6028a4031dd3';
    v_pay  constant uuid := '0dc2b0c3-78e7-4c20-b9bc-825d85c6eb3b';
    v_fac  constant uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
    v_cust constant uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
    v_pa   constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';   -- private_pay
    v_amt  constant numeric := 670.23;
    v_txt  constant text := 'Clears credit balance - we will not be refunding the resident unless requested (per leadership decision 2026-12-26)';
    v_today date := (now() at time zone 'America/Los_Angeles')::date;
    v_num text; v_inv uuid; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.resident r where r.id = v_res and r.status = 'discharged')
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_pay and p.resident_id = v_res and p.invoice_id is null and p.amount = v_amt
                         and p.llc_id = 'LLC-0012' and p.payer_alias_id = v_pa and p.facility_id = v_fac
                         and p.qb_payment_id = '2012' and p.reference_number = '1340044' and p.bank_transaction_id is null
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                         and coalesce(p.cash_not_deposited, false) = false and coalesce(p.payment_kind, 'care') = 'care')
       or (select coalesce(sum(p.amount), 0) from public.accounting_payment p
            where p.resident_id = v_res and p.payer_alias_id = v_pa and p.llc_id = 'LLC-0012' and p.invoice_id is null
              and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
              and coalesce(p.payment_kind, 'care') = 'care') <> v_amt
       or exists (select 1 from public.accounting_invoice ai where ai.resident_id = v_res and ai.notes = v_txt)
       or exists (select 1 from public.collection_case c where c.resident_id = v_res and c.status <> 'closed') then
      raise warning 'DD: credit no longer as read, nothing changed';
    else
      v_num := public.claim_invoice_number__impl('LLC-0012'::text, null::integer);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0012', v_fac, v_cust, v_res, v_pa, v_num, v_today, v_today, v_today, v_today,
              v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'manual_charge',
              'not_sent', v_txt, false, false, 'system')
      returning id into v_inv;

      update public.accounting_payment
         set invoice_id = v_inv,
             notes = coalesce(notes || ' | ', '') || 'Applied 2026-12-27 to clearing invoice ' || v_num || ' - ' || v_txt
       where id = v_pay and invoice_id is null;
      if not found then raise exception 'payment moved under us'; end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> v_amt or v_bal <> 0 then raise exception 'clearing invoice would be %/%', v_paid, v_bal; end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = v_inv;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
              jsonb_build_object('number', v_num, 'invoice_type', 'manual_charge', 'total', v_amt, 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-26: clearing invoice for the $670.23 credit, no refund unless requested'),
             (v_res::text, 'accounting_payment', v_pay::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: unapplied check 1340044 applied to clearing invoice ' || v_num);
      raise notice 'DD: clearing invoice % (%) for $670.23', v_num, v_inv;
    end if;
  end;
exception when others then raise warning 'DD skipped: %', sqlerrm;
end;
begin  -- LY LLC-0009: $370.80 paid twice on LLC0009-INV-2026-0048 (check 4834865 on top of check 4835474); move check 4834865 to a clearing invoice; no refund; MasterCare invoice and case untouched
  declare
    v_res  constant uuid := '391cbe33-5a47-444c-b97f-2a245978eb10';
    v_i48  constant uuid := 'faae9765-b5ba-468a-81c0-f68c9e520b37';   -- LLC0009-INV-2026-0048 (9/1-9/16, 324.45)
    v_pay  constant uuid := '29b6904f-239e-4ee1-af6b-c32deb17c05e';   -- 370.80, 8/19, check 4834865
    v_keep constant uuid := '66010946-c696-49d4-b503-af9982f03996';   -- 324.45, 9/29, check 4835474 (stays on 0048)
    v_fac  constant uuid := '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61';
    v_cust constant uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
    v_pa   constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';   -- private_pay
    v_amt  constant numeric := 370.80;
    v_txt  constant text := 'Clears credit balance - we will not be refunding the resident unless requested (per leadership decision 2026-12-26)';
    v_today date := (now() at time zone 'America/Los_Angeles')::date;
    v_num text; v_inv uuid; i record; v_paid numeric; v_bal numeric; v_st text;
  begin
    if not exists (select 1 from public.resident r where r.id = v_res and r.status = 'discharged')
       or not exists (select 1 from public.accounting_invoice ai
                       where ai.id = v_i48 and ai.number = 'LLC0009-INV-2026-0048' and ai.resident_id = v_res and ai.llc_id = 'LLC-0009'
                         and ai.payer_alias_id = v_pa and ai.total = 324.45 and ai.amount_paid = 695.25 and ai.balance = -370.80
                         and ai.status = 'paid' and coalesce(ai.credits_applied, 0) = 0 and coalesce(ai.write_offs_applied, 0) = 0
                         and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null)
       or (select count(*) from public.accounting_payment p where p.invoice_id = v_i48
            and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed') <> 2
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_pay and p.invoice_id = v_i48 and p.resident_id = v_res and p.amount = v_amt
                         and p.llc_id = 'LLC-0009' and p.payer_alias_id = v_pa and p.reference_number = '4834865'
                         and p.payment_date = '2026-08-19' and p.bank_transaction_id is null
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                         and coalesce(p.cash_not_deposited, false) = false and coalesce(p.payment_kind, 'care') = 'care')
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_keep and p.invoice_id = v_i48 and p.amount = 324.45 and p.reference_number = '4835474'
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                         and coalesce(p.payment_kind, 'care') = 'care')
       or exists (select 1 from public.accounting_invoice ai where ai.resident_id = v_res and ai.notes = v_txt)
       or exists (select 1 from public.collection_case c where c.resident_id = v_res and c.payer_alias_id = v_pa and c.status <> 'closed') then
      raise warning 'LY: 0048 or check 4834865 no longer as read, nothing changed';
    else
      v_num := public.claim_invoice_number__impl('LLC-0009'::text, null::integer);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0009', v_fac, v_cust, v_res, v_pa, v_num, v_today, v_today, v_today, v_today,
              v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'manual_charge',
              'not_sent', v_txt, false, false, 'system')
      returning id into v_inv;

      update public.accounting_payment
         set invoice_id = v_inv,
             notes = coalesce(notes || ' | ', '') || 'Moved 2026-12-27 from LLC0009-INV-2026-0048 (paid twice: check 4835474 also paid it) to clearing invoice ' || v_num || ' - ' || v_txt
       where id = v_pay and invoice_id = v_i48;
      if not found then raise exception 'payment moved under us'; end if;

      for i in select * from public.accounting_invoice where id in (v_i48, v_inv) loop
        select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
         where invoice_id = i.id and coalesce(is_soft_deleted, false) = false
           and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
        v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
        v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
        if v_bal <> 0 or v_st <> 'paid' then raise exception '% would be %/%/%', i.number, v_paid, v_bal, v_st; end if;
        update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = i.id;
      end loop;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
              jsonb_build_object('number', v_num, 'invoice_type', 'manual_charge', 'total', v_amt, 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-26: clearing invoice for the $370.80 credit, no refund unless requested'),
             (v_res::text, 'accounting_payment', v_pay::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(v_i48, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: check 4834865 moved from LLC0009-INV-2026-0048 to clearing invoice ' || v_num),
             (v_res::text, 'accounting_invoice', v_i48::text, 'update',
              jsonb_build_object('amount_paid', jsonb_build_array(695.25, 324.45), 'balance', jsonb_build_array(-370.80, 0), 'status', jsonb_build_array('paid', 'paid'))::text,
              'System', now(), 'per leadership decision 2026-12-26: LLC0009-INV-2026-0048 recomputed after check 4834865 moved off');
      raise notice 'LY: clearing invoice % (%) for $370.80; 0048 paid at 0', v_num, v_inv;
    end if;
  end;
exception when others then raise warning 'LY skipped: %', sqlerrm;
end;
-- ===== blockD_CP.sql =====
begin  -- CP LLC-0012: add the $0.04 MasterCare recup remainder of QB payment 8225 as cash on account, tie the 7/16 deposit to both rows
  declare
    v_res   constant uuid := 'a28126f5-9486-4611-b36e-3c8f41453900';
    v_pa    constant uuid := '4ed10c09-bb96-4097-a3a7-c1602e15a875';   -- MasterCare recuperative
    v_fac   constant uuid := '9dc95263-0e93-4909-ac53-c881b802c542';
    v_cust  constant uuid := 'e1714c99-35bc-4215-a5e0-0d79ea661e1a';
    v_inv   constant uuid := '712427eb-f038-464d-b219-df23d33d8186';   -- 220808226-CP (3/16-3/31/26)
    v_pay   constant uuid := '7175d9cd-011c-457c-a76e-00b6ff199e4a';   -- $3,243.16 on 220808226-CP, no bank link
    v_bank  constant uuid := '6057bae0-31cf-48fb-82a7-393237c5ee16';   -- 7/16/26 $3,243.20 Bill.com 996ULCHDM152B3S
    v_note  constant text := 'per leadership decision 2026-12-26 (CP 7/16 MasterCare recup deposit, QB payment 8225)';
    v jsonb; v_new uuid;
  begin
    if not exists (select 1 from public.accounting_invoice ai
                    where ai.id = v_inv and ai.number = '220808226-CP' and ai.resident_id = v_res and ai.llc_id = 'LLC-0012'
                      and ai.payer_alias_id = v_pa and ai.total = 3243.16 and ai.amount_paid = 3243.16 and ai.balance = 0
                      and ai.status = 'paid' and ai.voided_at is null and coalesce(ai.is_soft_deleted, false) = false)
       or not exists (select 1 from public.accounting_payment p
                       where p.id = v_pay and p.invoice_id = v_inv and p.resident_id = v_res and p.amount = 3243.16
                         and p.bank_transaction_id is null and p.payer_alias_id = v_pa
                         and coalesce(p.is_soft_deleted, false) = false and coalesce(p.cash_not_deposited, false) = false
                         and coalesce(p.status, '') <> 'reversed')
       or not exists (select 1 from public.bank_transaction b
                       where b.id = v_bank and b.llc_id = 'LLC-0012' and b.amount = 3243.20 and b.direction = 'credit'
                         and b.transaction_date = '2026-07-16' and b.status = 'pending_coding'
                         and coalesce(b.has_matched_payments, false) = false)
       or exists (select 1 from public.accounting_payment where bank_transaction_id = v_bank)
       or exists (select 1 from public.pni_transaction where bank_transaction_id = v_bank)
       or exists (select 1 from public.transaction_allocation where bank_transaction_id = v_bank)
       or exists (select 1 from public.accounting_payment where llc_id = 'LLC-0012' and qb_payment_id = '8225') then
      raise warning 'CP: invoice, payment or deposit no longer as read, nothing changed';
    else
      -- invoice_id null: cash on account, so the cascade/collections trigger has nothing to move
      insert into public.accounting_payment
        (llc_id, facility_id, invoice_id, customer_id, resident_id, payer_alias_id, amount, payment_date, method,
         reference_number, status, notes, is_soft_deleted, is_legacy_import, legacy_imported_at, qb_payment_id,
         import_source, payment_kind, cash_not_deposited)
      values ('LLC-0012', v_fac, null, v_cust, v_res, v_pa, 0.04, '2026-07-16', 'ach', '996ULCHDM152B3S', 'completed',
              'Added 2026-12-27 ' || v_note || ' | QB 8225 paid $3,243.20 on invoice 220808226 (QB total 3,243.20); CRM total is 3,243.16, so the $0.04 remainder is held as cash on account | bank deposit 7/16/2026 Bill.com 996ULCHDM152B3S',
              false, true, now(), '8225', 'quickbooks', 'care', false)
      returning id into v_new;

      v := public.reconcile_deposit_to_payments__impl(v_bank, array[v_pay, v_new]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 7/16 refused: %', v->>'error'; end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_payment', v_new::text, 'create',
              jsonb_build_object('invoice', null, 'amount', 0.04, 'payment_date', '2026-07-16', 'qb_payment_id', '8225', 'bank_transaction_id', v_bank)::text,
              'System', now(), v_note || ': $0.04 remainder held on account'),
             (v_res::text, 'bank_transaction', v_bank::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'payments', jsonb_build_array(v_pay, v_new))::text,
              'System', now(), v_note || ': 7/16 $3,243.20 = 220808226-CP $3,243.16 + $0.04 on account');

      raise notice 'CP: $0.04 on account (%), 7/16 deposit reconciled', v_new;
    end if;
  end;
exception when others then raise warning 'CP skipped: %', sqlerrm;
end;
-- ===== blockE_VN.sql =====
begin  -- VN LLC-0005 (deceased 2026-08-08): duplicate cash-on-account rows soft-deleted, ride piece on 219-VN soft-deleted, PNI check 757059 tied to its 6/22 deposit
  declare
    v_res   constant uuid := '0eae31a0-cdee-441e-9fda-a53241b6b9ab';
    v_pa    constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';   -- private pay
    -- item 1: check 756923 entered twice
    v_d1    constant uuid := '2bf1f7ca-0e12-4f92-a2bf-e3c01e656554';
    v_k1    constant uuid := 'ee6abdd0-2dc1-42b1-9ca5-60503791ff20';
    v_i1    constant uuid := '64624474-30b0-45e7-8797-8962e724a142';   -- 244-VN
    -- item 2: check 753733 entered twice
    v_d2    constant uuid := 'c75e891d-e3b4-41fd-8497-7f60f1fc28dd';
    v_k2    constant uuid := '3fbd9121-b947-45b0-9581-cf6ab45a5116';
    v_i2    constant uuid := '532673b7-5445-4265-b9f0-144601a374a4';   -- 1114-VN
    -- item 3: PNI check 752564 also on account
    v_d3    constant uuid := '09cbd7ca-c4dd-479f-ae2a-29066558b995';
    v_n3    constant uuid := '31a362b2-782e-45ee-9812-f82ecefc8cab';
    -- item 4: 14.35 of PNI check 756290 left on the voided ride invoice 219-VN
    v_d4    constant uuid := 'ae9e7914-ef88-4b1c-96cf-e869b3d7266d';
    v_i4    constant uuid := 'cee6fd3e-8715-4cfb-9c91-25cbd5a78cd1';   -- 219-VN (void)
    v_n4    constant uuid := '26a57764-d425-4cb0-aa98-b3af7a0ae779';   -- PNI deposit check 756290
    v_b4    constant uuid := 'd404ca4a-ac66-4486-a4cd-e3ace10081f7';   -- 5/15 $100 deposit
    v_r4    constant uuid := 'a31d99e0-0dd5-42be-8f9e-f3993cf26250';   -- PNI ride charge AR:219
    -- item 5: PNI check 757059 and the 6/22 $100 deposit
    v_n5    constant uuid := '9224ebc7-dab0-421b-a530-1a1c60567da7';
    v_b5    constant uuid := '04010b81-4460-4184-a9f9-45c09cbe1e7f';
    v_note  constant text := 'per leadership decision 2026-12-26';
    v jsonb; v_paid numeric; n int;
  begin
    if not exists (select 1 from public.resident where id = v_res and status = 'deceased') then
      raise warning 'VN: resident is no longer deceased in the CRM, nothing changed';
    else

      -- 1. 2bf1f7ca: second CRM entry of check 756923 ($1,343.54, 6/5/2026); the check is on 244-VN (ee6abdd0)
      if not (
        (select count(*) from public.accounting_payment where id = v_d1 and resident_id = v_res and invoice_id is null
           and llc_id = 'LLC-0005' and payer_alias_id = v_pa and amount = 1343.54 and reference_number = '756923'
           and payment_date = '2026-06-05' and bank_transaction_id is null and coalesce(is_soft_deleted,false) = false
           and coalesce(status,'') <> 'reversed' and coalesce(payment_kind,'care') = 'care') = 1
        and (select count(*) from public.accounting_payment where id = v_k1 and invoice_id = v_i1 and amount = 1343.54
           and reference_number = '756923' and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 1
        and (select count(*) from public.accounting_invoice where id = v_i1 and total = 1343.54 and balance = 0 and status = 'paid') = 1
      ) then
        raise warning 'VN item 1: 2bf1f7ca or 244-VN no longer as read on 2026-12-27, skipped';
      else
        update public.accounting_payment
           set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System',
               soft_deleted_reason = 'Second entry of check 756923 ($1,343.54); the check is on 244-VN (payment ee6abdd0) and the bank shows one deposit (6/22/2026) - ' || v_note,
               notes = coalesce(notes || ' | ', '') || 'Soft-deleted 2026-12-27: duplicate of ee6abdd0 (' || v_note || ')'
         where id = v_d1 and coalesce(is_soft_deleted,false) = false;
        get diagnostics n = row_count; if n <> 1 then raise exception 'VN item 1: soft delete hit % rows', n; end if;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'Payment', v_d1::text, 'payment_voided', 'is_soft_deleted: false -> true (1343.54, check 756923, cash on account)',
                'System', now(), v_note || ': duplicate of 244-VN payment ee6abdd0; one bank deposit 6/22/2026; no invoice changed');
      end if;

      -- 2. c75e891d: second CRM entry of check 753733; 1114-VN already carries it as $1,343.54 (3fbd9121); bank 1/16/2026 shows one $1,343.54
      if not (
        (select count(*) from public.accounting_payment where id = v_d2 and resident_id = v_res and invoice_id is null
           and llc_id = 'LLC-0005' and payer_alias_id = v_pa and amount = 659.96 and reference_number = '753733'
           and payment_date = '2026-01-09' and bank_transaction_id is null and coalesce(is_soft_deleted,false) = false
           and coalesce(status,'') <> 'reversed' and coalesce(payment_kind,'care') = 'care') = 1
        and (select count(*) from public.accounting_payment where id = v_k2 and invoice_id = v_i2 and amount = 1343.54
           and reference_number = '753733' and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 1
        and (select count(*) from public.accounting_invoice where id = v_i2 and number = '1114-VN' and total = 1343.54 and balance = 0 and status = 'paid') = 1
      ) then
        raise warning 'VN item 2: c75e891d or 1114-VN no longer as read on 2026-12-27, skipped';
      else
        update public.accounting_payment
           set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System',
               soft_deleted_reason = 'Second entry of check 753733; the check is on 1114-VN as $1,343.54 (payment 3fbd9121) and the bank shows one $1,343.54 deposit on 1/16/2026 and no $659.96 deposit - ' || v_note,
               notes = coalesce(notes || ' | ', '') || 'Soft-deleted 2026-12-27: duplicate of 3fbd9121 (' || v_note || ')'
         where id = v_d2 and coalesce(is_soft_deleted,false) = false;
        get diagnostics n = row_count; if n <> 1 then raise exception 'VN item 2: soft delete hit % rows', n; end if;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'Payment', v_d2::text, 'payment_voided', 'is_soft_deleted: false -> true (659.96, check 753733, cash on account)',
                'System', now(), v_note || ': duplicate of 1114-VN payment 3fbd9121; one $1,343.54 bank deposit 1/16/2026; no invoice changed');
      end if;

      -- 3. 09cbd7ca: $100 on account is PNI check 752564, already a PNI deposit (31a362b2)
      if not (
        (select count(*) from public.accounting_payment where id = v_d3 and resident_id = v_res and invoice_id is null
           and llc_id = 'LLC-0005' and payer_alias_id = v_pa and amount = 100 and reference_number is null
           and payment_date = '2025-11-12' and bank_transaction_id is null and coalesce(is_soft_deleted,false) = false
           and coalesce(status,'') <> 'reversed' and coalesce(payment_kind,'care') = 'care') = 1
        and (select count(*) from public.pni_transaction where id = v_n3 and resident_id = v_res and txn_type = 'deposit'
           and amount = 100 and reference_number = '752564' and transaction_date = '2025-11-12'
           and voided_at is null and deleted_at is null and written_off_at is null) = 1
      ) then
        raise warning 'VN item 3: 09cbd7ca or PNI deposit 31a362b2 no longer as read on 2026-12-27, skipped';
      else
        update public.accounting_payment
           set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System',
               soft_deleted_reason = 'PNI check 752564 ($100, 11/12/2025) is already on the PNI ledger (deposit 31a362b2); this care row counted it a second time - ' || v_note,
               notes = coalesce(notes || ' | ', '') || 'Soft-deleted 2026-12-27: same check as PNI deposit 31a362b2 (' || v_note || ')'
         where id = v_d3 and coalesce(is_soft_deleted,false) = false;
        get diagnostics n = row_count; if n <> 1 then raise exception 'VN item 3: soft delete hit % rows', n; end if;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'Payment', v_d3::text, 'payment_voided', 'is_soft_deleted: false -> true (100.00, PNI check 752564, cash on account)',
                'System', now(), v_note || ': the check stays on the PNI ledger as deposit 31a362b2; no invoice changed');
      end if;

      -- 4. ae9e7914: $14.35 of PNI check 756290 still live on voided ride invoice 219-VN; the whole $100 check is already PNI deposit 26a57764 (tied to the 5/15 deposit) and the ride is PNI charge a31d99e0
      if not (
        (select count(*) from public.accounting_payment where id = v_d4 and resident_id = v_res and invoice_id = v_i4
           and llc_id = 'LLC-0005' and amount = 14.35 and reference_number = '756290' and payment_date = '2026-05-15'
           and bank_transaction_id is null and coalesce(is_soft_deleted,false) = false
           and coalesce(status,'') <> 'reversed' and coalesce(payment_kind,'care') = 'care') = 1
        and (select count(*) from public.accounting_payment where invoice_id = v_i4 and coalesce(is_soft_deleted,false) = false
           and coalesce(status,'') <> 'reversed') = 1
        and (select count(*) from public.accounting_invoice where id = v_i4 and number = '219-VN' and status = 'void'
           and total = 114.35 and balance = 0) = 1
        and (select count(*) from public.pni_transaction where id = v_n4 and resident_id = v_res and txn_type = 'deposit'
           and amount = 100 and reference_number = '756290' and bank_transaction_id = v_b4
           and voided_at is null and deleted_at is null and written_off_at is null) = 1
        and (select count(*) from public.pni_transaction where id = v_r4 and resident_id = v_res and txn_type = 'purchase'
           and amount = 114.35 and reference_number = 'AR:219' and voided_at is null and deleted_at is null and written_off_at is null) = 1
      ) then
        raise warning 'VN item 4: ae9e7914, 219-VN or the PNI rows for check 756290 no longer as read on 2026-12-27, skipped';
      else
        update public.accounting_payment
           set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System',
               soft_deleted_reason = 'AR invoice reclassified as PNI and voided; charge moved to PNI ledger. Check 756290 ($100) is PNI deposit 26a57764, tied to the 5/15/2026 deposit - ' || v_note,
               notes = coalesce(notes || ' | ', '') || 'Soft-deleted 2026-12-27: ride 219 is PNI charge a31d99e0; check 756290 is PNI deposit 26a57764 (' || v_note || ')'
         where id = v_d4 and coalesce(is_soft_deleted,false) = false;
        get diagnostics n = row_count; if n <> 1 then raise exception 'VN item 4: soft delete hit % rows', n; end if;

        select coalesce(sum(amount),0) into v_paid from public.accounting_payment
         where invoice_id = v_i4 and coalesce(is_soft_deleted,false) = false
           and coalesce(status,'') <> 'reversed' and coalesce(payment_kind,'care') = 'care';
        if v_paid <> 0 then raise exception 'VN item 4: 219-VN still has % in live payments', v_paid; end if;
        update public.accounting_invoice set amount_paid = 0, balance = 0 where id = v_i4 and status = 'void';
        get diagnostics n = row_count; if n <> 1 then raise exception 'VN item 4: 219-VN update hit % rows', n; end if;

        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'Payment', v_d4::text, 'payment_voided', 'is_soft_deleted: false -> true (14.35, check 756290, on void 219-VN)',
                'System', now(), v_note || ': ride 219 lives on the PNI ledger (charge a31d99e0); check 756290 is PNI deposit 26a57764'),
               (v_res::text, 'Invoice', v_i4::text, 'edited', 'amount_paid: 114.35 -> 0.00 (status void, balance 0)',
                'System', now(), v_note || ': recomputed from live payments after ae9e7914 was soft-deleted');
      end if;

      -- 5. PNI check 757059 ($100, 6/5/2026) to the 6/22/2026 $100 mobile deposit (same day as the rent check 756923 deposit)
      if not (
        (select count(*) from public.pni_transaction where id = v_n5 and resident_id = v_res and llc_id = 'LLC-0005' and txn_type = 'deposit'
           and amount = 100 and reference_number = '757059' and transaction_date = '2026-06-05' and bank_transaction_id is null
           and voided_at is null and deleted_at is null and written_off_at is null and coalesce(cash_not_deposited,false) = false) = 1
        and (select count(*) from public.bank_transaction b where b.id = v_b5 and b.llc_id = 'LLC-0005' and b.direction = 'credit'
           and b.amount = 100 and b.transaction_date = '2026-06-22' and b.status = 'pending_coding' and coalesce(b.has_matched_payments,false) = false
           and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
           and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
           and not exists (select 1 from public.pni_transaction t where t.bank_transaction_id = b.id)) = 1
      ) then
        raise warning 'VN item 5: PNI deposit 9224ebc7 or the 6/22 $100 deposit no longer as read on 2026-12-27, skipped';
      else
        v := public.reconcile_deposit_to_payments__impl(v_b5, '{}'::uuid[], array[v_n5]::uuid[]);
        if not coalesce((v->>'ok')::boolean, false) then
          raise exception 'VN item 5: reconcile refused: %', v->>'error';
        end if;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'bank_transaction', v_b5::text, 'reconcile',
                jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'pni', jsonb_build_array(v_n5))::text,
                'System', now(), v_note || ': PNI check 757059 tied to the 6/22/2026 $100 mobile deposit; no amount changed');
      end if;

      raise notice 'VN: block finished';
    end if;
  end;
exception when others then raise warning 'VN skipped: %', sqlerrm;
end;
-- ===== blockF_VN_clearing.sql =====
begin  -- VN LLC-0005 (runs after the VN block above): $583.58 left on account (check 752565 $573.06 + check 751112 $10.52) cleared by a clearing invoice; no refund
  declare
    v_res  constant uuid := '0eae31a0-cdee-441e-9fda-a53241b6b9ab';
    v_p1   constant uuid := 'c850d15a-36d3-4311-85d5-895a6184b720';   -- 573.06, 11/12/2025, check 752565
    v_p2   constant uuid := '50d60ec4-a8d3-4e25-8f5b-0c6582420cfe';   -- 10.52, 12/10/2025, check 751112
    v_fac  constant uuid := 'f1d61413-85e3-4c62-affd-54f7503c799a';
    v_cust constant uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
    v_pa   constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';   -- private_pay
    v_amt  constant numeric := 583.58;
    v_txt  constant text := 'Clears credit balance - we will not be refunding the resident unless requested (per leadership decision 2026-12-26)';
    v_today date := (now() at time zone 'America/Los_Angeles')::date;
    v_num text; v_inv uuid; i record; v_paid numeric; v_bal numeric; v_st text; n int;
  begin
    if not exists (select 1 from public.resident r where r.id = v_res and r.status = 'deceased')
       -- the VN block above must have run: its three duplicate on-account rows are soft-deleted
       or (select count(*) from public.accounting_payment where id in ('2bf1f7ca-0e12-4f92-a2bf-e3c01e656554','c75e891d-e3b4-41fd-8497-7f60f1fc28dd','09cbd7ca-c4dd-479f-ae2a-29066558b995')
            and is_soft_deleted = true and soft_deleted_by = 'System') <> 3
       or (select count(*) from public.accounting_payment p
            where p.resident_id = v_res and p.invoice_id is null and p.llc_id = 'LLC-0005' and p.payer_alias_id = v_pa
              and p.facility_id = v_fac and p.bank_transaction_id is null
              and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
              and coalesce(p.cash_not_deposited, false) = false and coalesce(p.payment_kind, 'care') = 'care'
              and ((p.id = v_p1 and p.amount = 573.06 and p.reference_number = '752565')
                or (p.id = v_p2 and p.amount = 10.52 and p.reference_number = '751112'))) <> 2
       or (select coalesce(sum(p.amount), 0) from public.accounting_payment p
            where p.resident_id = v_res and p.invoice_id is null and coalesce(p.is_soft_deleted, false) = false
              and coalesce(p.status, '') <> 'reversed' and coalesce(p.payment_kind, 'care') = 'care') <> v_amt
       or exists (select 1 from public.accounting_invoice ai where ai.resident_id = v_res and ai.notes = v_txt)
       or exists (select 1 from public.collection_case c where c.resident_id = v_res and c.status <> 'closed') then
      raise warning 'VN clearing: on-account money no longer as read after the VN block, nothing changed';
    else
      v_num := public.claim_invoice_number__impl('LLC-0005'::text, null::integer);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0005', v_fac, v_cust, v_res, v_pa, v_num, v_today, v_today, v_today, v_today,
              v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'manual_charge',
              'not_sent', v_txt, false, false, 'system')
      returning id into v_inv;

      update public.accounting_payment
         set invoice_id = v_inv,
             notes = coalesce(notes || ' | ', '') || 'Applied 2026-12-27 to clearing invoice ' || v_num || ' - ' || v_txt
       where id in (v_p1, v_p2) and invoice_id is null;
      get diagnostics n = row_count; if n <> 2 then raise exception 'moved % payments, expected 2', n; end if;

      select * into i from public.accounting_invoice where id = v_inv;
      select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
       where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
         and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
      v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
      v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
      if v_paid <> v_amt or v_bal <> 0 then raise exception 'clearing invoice would be %/%', v_paid, v_bal; end if;
      update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = v_inv;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
              jsonb_build_object('number', v_num, 'invoice_type', 'manual_charge', 'total', v_amt, 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-26: clearing invoice for the $583.58 credit, no refund unless requested'),
             (v_res::text, 'accounting_payment', v_p1::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: unapplied check 752565 applied to clearing invoice ' || v_num),
             (v_res::text, 'accounting_payment', v_p2::text, 'update',
              jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
              'System', now(), 'per leadership decision 2026-12-26: unapplied check 751112 applied to clearing invoice ' || v_num);
      raise notice 'VN: clearing invoice % (%) for $583.58', v_num, v_inv;
    end if;
  end;
exception when others then raise warning 'VN clearing skipped: %', sqlerrm;
end;
-- ===== blockG_KB_writeoff.sql =====
begin  -- KB LLC-0004 (runs after blockB_KB): write off 434802-KB (Kaiser, March 2025, unpaid $1,096.77) as bad debt; close her Kaiser collection case
  declare
    v_res  constant uuid := '776382f7-fd33-4319-a6dc-1929c9668fd3';
    i802   constant uuid := '84e32701-fb50-4fd4-8709-d2bd14310f80';
    v_case constant uuid := '0fd27661-c32f-4777-8cb0-d80d180695f6';
    v_kaiser constant uuid := '2d94da69-57c0-42bd-a873-bae3f88a132a';
    v_note constant text := 'per leadership decision 2026-12-27: 434802-KB (Kaiser, March 2025, never paid) written off as bad debt, $1,096.77; keep on the bad debt tracker for taxes';
    v_n int;
  begin
    if not (
      (select count(*) from public.accounting_invoice where id = i802 and resident_id = v_res and llc_id = 'LLC-0004' and number = '434802-KB'
         and payer_alias_id = v_kaiser and total = 1096.77 and amount_paid = 0 and credits_applied = 0 and write_offs_applied = 0
         and balance = 1096.77 and status = 'open' and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      and (select count(*) from public.accounting_payment where invoice_id = i802 and coalesce(is_soft_deleted,false) = false
         and coalesce(status,'') <> 'reversed') = 0
      and (select count(*) from public.collection_case where id = v_case and resident_id = v_res and payer_alias_id = v_kaiser
         and llc_id = 'LLC-0004' and status = 'active' and balance_due = 1096.77) = 1
    ) then
      raise warning 'KB write-off: 434802-KB or her Kaiser case not as read on 2026-12-27 (or the KB restore did not run), skipped';
    else
      -- same shape as the existing bad-debt write-offs on live: status write_off, write_offs_applied = the amount, balance 0, voided_at null
      update public.accounting_invoice
         set write_offs_applied = 1096.77, balance = 0, status = 'write_off', updated_at = now(),
             correction_note = coalesce(correction_note || ' | ', '') || 'Bad debt write-off $1,096.77 on 2026-12-27 (Kaiser, March 2025, unpaid; leadership decision 2026-12-27)'
       where id = i802 and status = 'open' and balance = 1096.77 and write_offs_applied = 0;
      if not found then raise exception 'KB: 434802-KB not written off'; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'Invoice', i802::text, 'adjustment',
         'status: open -> write_off; write_offs_applied: 0.00 -> 1096.77; balance: 1096.77 -> 0.00 (bad debt)', 'System', now(), v_note);

      -- no other open Kaiser invoice for her at LLC-0004, so the case closes the way the automation closes one
      select count(*) into v_n from public.accounting_invoice
       where resident_id = v_res and payer_alias_id = v_kaiser and llc_id = 'LLC-0004'
         and status in ('open','overdue') and balance > 0 and coalesce(is_soft_deleted,false) = false;
      if v_n <> 0 then raise exception 'KB: % open Kaiser invoices remain, case left open', v_n; end if;
      update public.collection_case
         set status = 'closed', balance_due = 0, closed_at = now(), updated_at = now(),
             notes = coalesce(notes || E'\n', '') || 'Closed 2026-12-27 - 434802-KB written off as bad debt; no open invoices remaining for this payer (leadership decision 2026-12-27).'
       where id = v_case and status = 'active';
      if not found then raise exception 'KB: case % not closed', v_case; end if;
      update public.collections_worklist_item
         set status = 'done', completed_at = now(), closed_reason = 'system',
             closed_note = 'Case closed: 434802-KB written off as bad debt (leadership decision 2026-12-27)'
       where collection_case_id = v_case and status = 'open';
      get diagnostics v_n = row_count;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'CollectionCase', v_case::text, 'closed',
         format('status: active -> closed; balance_due: 1096.77 -> 0; %s open worklist item(s) marked done', v_n), 'System', now(), v_note);
      raise notice 'KB: 434802-KB written off (1,096.77), Kaiser case closed, % worklist item(s) done', v_n;
    end if;
  end;
exception when others then raise warning 'KB write-off skipped: %', sqlerrm;
end;
-- ===== blockG_CPB_void.sql =====
begin  -- CPB LLC-0005: void 1047-CP ($568.02 private pay, 10/1-10/11/2025; no payment on it); close her private-pay collection case
  declare
    v_res  constant uuid := '6d5a09c3-b1ce-4586-9433-1ba299575627';
    v_inv  constant uuid := '56d9b978-2f26-4571-ba47-b4d871b82f32';
    v_case constant uuid := '4f7e135d-9489-4a21-bdb5-657425e471bc';
    v_pp   constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';
    v_note constant text := 'per leadership decision 2026-12-27: 1047-CP voided (private pay 10/1-10/11/2025, $568.02, nothing paid on it)';
    v_n int;
  begin
    if not (
      (select count(*) from public.accounting_invoice where id = v_inv and resident_id = v_res and llc_id = 'LLC-0005' and number = '1047-CP'
         and payer_alias_id = v_pp and total = 568.02 and amount_paid = 0 and credits_applied = 0 and write_offs_applied = 0
         and balance = 568.02 and status = 'open' and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      -- no payment row of any kind (live, reversed or soft-deleted) points at it, and no credit memo is applied to it
      and (select count(*) from public.accounting_payment where invoice_id = v_inv or applied_to_invoice_id = v_inv) = 0
      and (select count(*) from public.accounting_invoice where applied_to_invoice_id = v_inv) = 0
      and (select count(*) from public.collection_case where id = v_case and resident_id = v_res and payer_alias_id = v_pp
         and llc_id = 'LLC-0005' and status = 'active' and balance_due = 568.02) = 1
    ) then
      raise warning 'CPB: 1047-CP or her case not as read on 2026-12-27 (or a payment now sits on it), skipped';
    else
      update public.accounting_invoice
         set status = 'void', voided_at = now(), voided_by_email = 'system', void_reason = v_note,
             balance = 0, amount_paid = 0, updated_at = now()
       where id = v_inv and status = 'open';
      if not found then raise exception 'CPB: 1047-CP not voided'; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'Invoice', v_inv::text, 'voided', 'status: open -> void; balance: 568.02 -> 0.00', 'System', now(), v_note);

      select count(*) into v_n from public.accounting_invoice
       where resident_id = v_res and payer_alias_id = v_pp and llc_id = 'LLC-0005'
         and status in ('open','overdue') and balance > 0 and coalesce(is_soft_deleted,false) = false;
      if v_n <> 0 then raise exception 'CPB: % open private-pay invoices remain, case left open', v_n; end if;
      update public.collection_case
         set status = 'closed', balance_due = 0, closed_at = now(), updated_at = now(),
             notes = coalesce(notes || E'\n', '') || 'Closed 2026-12-27 - 1047-CP voided; no open invoices remaining for this payer (leadership decision 2026-12-27).'
       where id = v_case and status = 'active';
      if not found then raise exception 'CPB: case % not closed', v_case; end if;
      update public.collections_worklist_item
         set status = 'done', completed_at = now(), closed_reason = 'system',
             closed_note = 'Case closed: 1047-CP voided (leadership decision 2026-12-27)'
       where collection_case_id = v_case and status = 'open';
      get diagnostics v_n = row_count;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'CollectionCase', v_case::text, 'closed',
         format('status: active -> closed; balance_due: 568.02 -> 0; %s open worklist item(s) marked done', v_n), 'System', now(), v_note);
      raise notice 'CPB: 1047-CP voided, private-pay case closed, % worklist item(s) done', v_n;
    end if;
  end;
exception when others then raise warning 'CPB skipped: %', sqlerrm;
end;
-- ===== blockG_JR_delete.sql =====
begin  -- JR LLC-0012: hard delete (leadership gave an explicit yes) of May private-pay invoice 220808304-JR and its 5/20 check payment rows; no bank deposit behind them; bank row 56462705 not touched
  declare
    v_res   constant uuid := '7c088639-7c58-424e-94ea-a2a34860bc24';
    v_inv   constant uuid := 'b2a103c6-ed07-4366-859a-9adc99abac3d';
    p_live  constant uuid := '7a26110a-79f4-454a-b1bb-2b4ccfd2412f';  -- $1,301.00 check 5/20, completed, live
    p_old   constant uuid := '5193face-d101-4311-944a-f55554fddbe6';  -- $119.00 check 5/20, reversed + soft-deleted (the same payment before its amount edit)
    v_note  constant text := 'per leadership decision 2026-12-27: May private-pay invoice 220808304-JR and its 5/20 check payment deleted (no bank deposit behind the payment); old values kept in field_changes';
    v_ids   uuid[] := array['7a26110a-79f4-454a-b1bb-2b4ccfd2412f','5193face-d101-4311-944a-f55554fddbe6']::uuid[];
    v_dep   text := '';
    v_n     bigint;
    t       record;
  begin
    if not (
      (select count(*) from public.accounting_invoice where id = v_inv and resident_id = v_res and llc_id = 'LLC-0012' and number = '220808304-JR'
         and total = 1301 and amount_paid = 1301 and credits_applied = 0 and write_offs_applied = 0 and balance = 0 and status = 'paid'
         and period_start = '2026-05-01' and period_end = '2026-05-31' and coalesce(is_soft_deleted,false) = false) = 1
      and (select count(*) from public.accounting_payment where id = p_live and invoice_id = v_inv and amount = 1301 and payment_date = '2026-05-20'
         and method = 'check' and status = 'completed' and coalesce(is_soft_deleted,false) = false and bank_transaction_id is null) = 1
      and (select count(*) from public.accounting_payment where id = p_old and invoice_id = v_inv and amount = 119 and payment_date = '2026-05-20'
         and status = 'reversed' and is_soft_deleted = true and bank_transaction_id is null) = 1
      -- exactly these two payment rows point at the invoice
      and (select count(*) from public.accounting_payment where invoice_id = v_inv or applied_to_invoice_id = v_inv) = 2
    ) then
      raise warning 'JR: 220808304-JR or its two payment rows not as read on 2026-12-27, skipped';
    else
      -- every table that can reference the invoice or the payments must be empty for them (tables missing here are skipped)
      for t in select * from (values
          ('accounting_invoice','applied_to_invoice_id','i'), ('accounting_payment','cascaded_from_payment_id','p'),
          ('invoice_line_item','invoice_id','i'), ('collection_effort','invoice_id','i'), ('invoice_delivery_log','invoice_id','i'),
          ('mastercare_remittance','matched_invoice_id','i'), ('invoice_pay_link','invoice_id','i'), ('invoice_pending_payment','invoice_id','i'),
          ('collections_worklist_item','invoice_id','i'), ('collections_reminder_log','invoice_id','i'), ('returned_payment_event','invoice_id','i'),
          ('returned_payment_event','payment_id','p'), ('bank_payment_match','payment_id','p'), ('payment_allocation','payment_id','p'),
          ('resident_cash_refund_part','payment_id','p'), ('resident_cash_refund_part','leftover_payment_id','p'),
          ('check_deposit_payment','payment_id','p'), ('check_deposit','first_payment_id','p'), ('check_register','invoice_id','i'),
          ('promise_to_pay','invoice_id','i'), ('intercompany_transfer','invoice_id','i')) x(tbl, col, k) loop
        if to_regclass('public.' || t.tbl) is not null then
          if t.k = 'i' then
            execute format('select count(*) from public.%I where %I = $1', t.tbl, t.col) into v_n using v_inv;
          else
            execute format('select count(*) from public.%I where %I = any($1)', t.tbl, t.col) into v_n using v_ids;
          end if;
          if v_n > 0 then v_dep := v_dep || format('%s.%s=%s ', t.tbl, t.col, v_n); end if;
        end if;
      end loop;
      if v_dep <> '' then
        raise warning 'JR: dependent rows block the delete, skipped: %', v_dep;
      else
        -- old values first, then the rows: payments, then the invoice (payment -> invoice FK is ON DELETE RESTRICT)
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        select v_res::text, 'Payment', p.id::text, 'payment_deleted', 'deleted row: ' || row_to_json(p)::text, 'System', now(), v_note
          from public.accounting_payment p where p.id = any(v_ids);
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        select v_res::text, 'Invoice', a.id::text, 'deleted', 'deleted row: ' || row_to_json(a)::text, 'System', now(), v_note
          from public.accounting_invoice a where a.id = v_inv;
        delete from public.accounting_payment where id = any(v_ids) and invoice_id = v_inv;
        get diagnostics v_n = row_count;
        if v_n <> 2 then raise exception 'JR: % payment rows removed, expected 2', v_n; end if;
        delete from public.accounting_invoice where id = v_inv and number = '220808304-JR';
        get diagnostics v_n = row_count;
        if v_n <> 1 then raise exception 'JR: invoice not removed'; end if;
        raise notice 'JR: 220808304-JR and its two 5/20 payment rows deleted (old values in billing_audit_log)';
      end if;
    end if;
  end;
exception when others then raise warning 'JR skipped: %', sqlerrm;
end;
-- ===== blockH_MM.sql =====
begin  -- MM LLC-0002: remove the $100 late fee from 203-MM and INV-2025-030122-MM (both back to $1,343.54); the $200 she paid toward the fees goes onto LLC0002-INV-2026-0065 (Jan 2027), which ends open at $1,143.54
  declare
    v_res   constant uuid := '3ddc2731-99e2-4b2c-828c-c9ced6212630';
    v_pp    constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';  -- Private Pay (Resident's Portion)
    v_fac   constant uuid := '0d81c832-0670-42ca-9380-7f64c5b2ebb2';
    v_cust  constant uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
    i203    constant uuid := '07e6ec75-3a05-4b8f-90f7-70f2b5e27ebe';  -- 203-MM (Apr 2026)
    i122    constant uuid := '0cca28ed-3159-496d-a5a5-c0fecf475517';  -- INV-2025-030122-MM (Jan 2026)
    i065    constant uuid := 'a98045b0-d0b8-49f6-8530-03f4d1146fb9';  -- LLC0002-INV-2026-0065 (Jan 2027)
    p203    constant uuid := '37d48d04-d66f-4822-b704-9af4d4cecb73';  -- $100 ACH 05/01/2026 on 203-MM (the fee money)
    p122    constant uuid := 'c23103c3-830e-4114-b456-eecb33981926';  -- $1,443.54 check 12/03/2025 on INV-2025-030122-MM
    v_ppcase constant uuid := '3781b372-1f70-4c94-81b1-9f3c4d53651a'; -- her private-pay case (closed 2026-11-04)
    v_note  constant text := 'per leadership decision 2026-12-27: MM late fees removed from 203-MM and INV-2025-030122-MM; the $200 already paid toward them applied to LLC0002-INV-2026-0065';
    v_child uuid;
    v_n int;
    r_inv record;
    v_paid numeric; v_bal numeric; v_status text;
  begin
    if not (
      (select count(*) from public.accounting_invoice where id = i203 and resident_id = v_res and llc_id = 'LLC-0002' and number = '203-MM'
         and payer_alias_id = v_pp and subtotal = 1443.54 and total = 1443.54 and amount_paid = 100.00 and credits_applied = 1343.54
         and write_offs_applied = 0 and balance = 0 and status = 'paid' and late_fee_applied = true
         and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      and (select count(*) from public.accounting_invoice where id = i122 and resident_id = v_res and llc_id = 'LLC-0002' and number = 'INV-2025-030122-MM'
         and payer_alias_id = v_pp and subtotal = 1443.54 and total = 1443.54 and amount_paid = 1443.54 and credits_applied = 0
         and write_offs_applied = 0 and balance = 0 and status = 'paid' and late_fee_applied = true
         and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      and (select count(*) from public.accounting_invoice where id = i065 and resident_id = v_res and llc_id = 'LLC-0002' and number = 'LLC0002-INV-2026-0065'
         and payer_alias_id = v_pp and total = 1343.54 and amount_paid = 0 and credits_applied = 0 and write_offs_applied = 0
         and balance = 1343.54 and status = 'open' and coalesce(is_soft_deleted,false) = false and voided_at is null) = 1
      -- the fees are not line items on either invoice, and no credit memo is applied to any of the three
      and (select count(*) from public.invoice_line_item where invoice_id in (i203, i122)) = 0
      and (select count(*) from public.accounting_invoice where applied_to_invoice_id in (i203, i122, i065)) = 0
      -- exactly one live care payment on each fee invoice, none on 0065, none bank-linked
      and (select count(*) from public.accounting_payment where id = p203 and invoice_id = i203 and resident_id = v_res and payer_alias_id = v_pp
         and amount = 100.00 and payment_date = '2026-05-01' and method = 'ach' and status = 'completed' and payment_kind = 'care'
         and coalesce(is_soft_deleted,false) = false and bank_transaction_id is null and cascaded_from_payment_id is null
         and applied_to_invoice_id is null and coalesce(cascade_reduced,false) = false) = 1
      and (select count(*) from public.accounting_payment where id = p122 and invoice_id = i122 and resident_id = v_res and payer_alias_id = v_pp
         and amount = 1443.54 and payment_date = '2025-12-03' and method = 'check' and status = 'completed' and payment_kind = 'care'
         and coalesce(is_soft_deleted,false) = false and bank_transaction_id is null and cascaded_from_payment_id is null
         and applied_to_invoice_id is null and coalesce(cascade_reduced,false) = false and check_group_id is null) = 1
      and (select count(*) from public.accounting_payment where invoice_id in (i203, i122, i065)
         and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed') = 2
      and (select count(*) from public.accounting_payment where cascaded_from_payment_id in (p203, p122)) = 0
      and (select count(*) from public.collection_case where id = v_ppcase and resident_id = v_res and payer_alias_id = v_pp and status = 'closed') = 1
      and (select count(*) from public.collection_case where resident_id = v_res and payer_alias_id = v_pp and status <> 'closed') = 0
    ) then
      raise warning 'MM: invoices, payments or her private-pay case not as read on 2026-12-27, skipped';
    else
      -- 1. late fee off both invoices (the fee sits only in subtotal/total plus the late_fee_applied flag; no fee line exists)
      update public.accounting_invoice
         set subtotal = 1343.54, total = 1343.54, late_fee_applied = false, last_edited_at = now(), updated_at = now(),
             correction_note = coalesce(correction_note || ' | ', '') || '2026-12-27: $100.00 late fee removed (leadership decision 2026-12-27); the $100 paid toward it moved to LLC0002-INV-2026-0065.'
       where id in (i203, i122) and total = 1443.54 and late_fee_applied = true;
      get diagnostics v_n = row_count;
      if v_n <> 2 then raise exception 'MM: late fee removed from % invoice(s), expected 2', v_n; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'Invoice', i203::text, 'edited',
         jsonb_build_object('subtotal', jsonb_build_object('old', 1443.54, 'new', 1343.54), 'total', jsonb_build_object('old', 1443.54, 'new', 1343.54),
                            'late_fee_applied', jsonb_build_object('old', true, 'new', false))::text, 'System', now(), v_note || ' (203-MM late fee removed)'),
        (v_res::text, 'Invoice', i122::text, 'edited',
         jsonb_build_object('subtotal', jsonb_build_object('old', 1443.54, 'new', 1343.54), 'total', jsonb_build_object('old', 1443.54, 'new', 1343.54),
                            'late_fee_applied', jsonb_build_object('old', true, 'new', false))::text, 'System', now(), v_note || ' (INV-2025-030122-MM late fee removed)');

      -- 2. 203-MM: its credits ($1,343.54) already cover the bill, so the whole $100 ACH is the fee money; move the row to 0065 (no bank link to keep)
      update public.accounting_payment
         set invoice_id = i065, updated_at = now(),
             notes = btrim(coalesce(notes,'') || E'\n' || 'Moved 2026-12-27 from 203-MM to LLC0002-INV-2026-0065: the $100 late fee on 203-MM was removed (leadership decision 2026-12-27).')
       where id = p203 and invoice_id = i203 and amount = 100.00;
      if not found then raise exception 'MM: payment % not moved', p203; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'accounting_payment', p203::text, 'update',
         jsonb_build_object('invoice_id', jsonb_build_array(i203, i065), 'invoice', jsonb_build_array('203-MM', 'LLC0002-INV-2026-0065'), 'amount', 100.00)::text,
         'System', now(), v_note || ': $100 ACH 05/01/2026 moved to 0065');

      -- 3. INV-2025-030122-MM: the one $1,443.54 check keeps $1,343.54; the $100 over the bill becomes a child row on 0065,
      --    the same shape cascade_payment_to_oldest uses (parent reduced + cascade_reduced, child carries cascaded_from_payment_id).
      --    The child is marked as a split, so the check-deposit queue and the collector credit skip it (the check was deposited in 2025).
      update public.accounting_payment
         set amount = 1343.54, cascade_reduced = true, updated_at = now(),
             notes = btrim(coalesce(notes,'') || E'\n' || 'Received 1,443.54; 100.00 of it was the late fee on INV-2025-030122-MM, removed 2026-12-27 (leadership decision 2026-12-27), and was applied to LLC0002-INV-2026-0065. This row keeps 1,343.54.')
       where id = p122 and invoice_id = i122 and amount = 1443.54;
      if not found then raise exception 'MM: payment % not reduced', p122; end if;
      insert into public.accounting_payment
        (llc_id, facility_id, invoice_id, customer_id, resident_id, payer_alias_id, amount, payment_date, method,
         reference_number, status, notes, cascaded_from_payment_id, posted_by_email, payment_kind, is_soft_deleted, cash_not_deposited)
      values ('LLC-0002', v_fac, i065, v_cust, v_res, v_pp, 100.00, '2025-12-03', 'check', null, 'completed',
              'Part of the 1,443.54 payment received on Dec 03 2025. 100.00 of it was the late fee on INV-2025-030122-MM, removed 2026-12-27 (leadership decision 2026-12-27), so this part was applied to LLC0002-INV-2026-0065. Same money, counted once.',
              p122, 'system', 'care', false, false)
      returning id into v_child;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
        (v_res::text, 'accounting_payment', p122::text, 'update',
         jsonb_build_object('amount', jsonb_build_array(1443.54, 1343.54), 'cascade_reduced', jsonb_build_array(false, true), 'invoice', 'INV-2025-030122-MM')::text,
         'System', now(), v_note || ': $1,443.54 check 12/03/2025 split, 1,343.54 stays'),
        (v_res::text, 'accounting_payment', v_child::text, 'create',
         jsonb_build_object('amount', 100.00, 'invoice', 'LLC0002-INV-2026-0065', 'cascaded_from_payment_id', p122, 'payment_date', '2025-12-03', 'method', 'check')::text,
         'System', now(), v_note || ': $100 part of the 12/03/2025 check applied to 0065');

      -- 4. recompute the three invoices from their live care payments
      for r_inv in
        select ai.id, ai.number, ai.total, ai.amount_paid, ai.credits_applied, ai.write_offs_applied, ai.balance, ai.status
          from public.accounting_invoice ai where ai.id in (i203, i122, i065)
      loop
        select coalesce(sum(amount),0) into v_paid from public.accounting_payment
         where invoice_id = r_inv.id and coalesce(is_soft_deleted,false) = false and coalesce(status,'') <> 'reversed'
           and coalesce(payment_kind,'care') = 'care';
        v_bal := round(r_inv.total - v_paid - coalesce(r_inv.credits_applied,0) - coalesce(r_inv.write_offs_applied,0), 2);
        if v_bal < 0 then raise exception 'MM: % would end below 0 (%)', r_inv.number, v_bal; end if;
        v_status := case when v_bal <= 0 then 'paid' when r_inv.status = 'overdue' then 'overdue' else 'open' end;
        update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_status, updated_at = now() where id = r_inv.id;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes) values
          (v_res::text, 'Invoice', r_inv.id::text, 'update',
           jsonb_build_object('amount_paid', jsonb_build_object('old', r_inv.amount_paid, 'new', v_paid),
                              'balance', jsonb_build_object('old', r_inv.balance, 'new', v_bal),
                              'status', jsonb_build_object('old', r_inv.status, 'new', v_status))::text,
           'System', now(), v_note || ' (' || r_inv.number || ' recomputed from its payments)');
      end loop;
      if not (
        (select count(*) from public.accounting_invoice where id = i203 and total = 1343.54 and amount_paid = 0 and credits_applied = 1343.54 and balance = 0 and status = 'paid') = 1
        and (select count(*) from public.accounting_invoice where id = i122 and total = 1343.54 and amount_paid = 1343.54 and balance = 0 and status = 'paid') = 1
        and (select count(*) from public.accounting_invoice where id = i065 and total = 1343.54 and amount_paid = 200.00 and balance = 1143.54 and status = 'open') = 1
      ) then
        raise exception 'MM: invoices did not end at 203-MM 0 / 030122 0 / 0065 1,143.54';
      end if;

      -- 5. collections: her private-pay case stays closed (0065 is not due until 2027-01-04; the automation opens a case if it is
      --    still unpaid after that). Recompute any non-closed private-pay case the way payment_clears_collections_queue does (there is none).
      update public.collection_case cc
         set balance_due = greatest((select coalesce(sum(ai.balance),0) from public.accounting_invoice ai
                                      where ai.resident_id = v_res and ai.payer_alias_id = v_pp and ai.status not in ('paid','void')
                                        and coalesce(ai.is_soft_deleted,false) = false and ai.voided_at is null), 0),
             last_activity_at = now()
       where cc.resident_id = v_res and cc.payer_alias_id = v_pp and cc.status <> 'closed';
      get diagnostics v_n = row_count;
      if v_n <> 0 then raise exception 'MM: an unexpected open private-pay case was recomputed'; end if;

      raise notice 'MM: late fees off 203-MM and INV-2025-030122-MM (1,343.54 each, paid, 0); $100 ACH moved and $100 of the 12/03/2025 check split (%) onto LLC0002-INV-2026-0065, now 1,143.54 open', v_child;
    end if;
  end;
exception when others then raise warning 'MM skipped: %', sqlerrm;
end;
end $mig$;

-- SF (LLC-0010, home #25). Two guarded blocks; each changes nothing unless every row is exactly as read on 2026-12-29.
-- Block A (private pay): three private-pay checks ($1,444.07 each) sit unapplied as cash on account because the
--   CRM has no private-pay invoice before July 2026. QuickBooks has no private-pay invoices for this resident at all
--   (its checks were left unapplied there too), so the missing months are taken as April, May and June 2026.
--   Creates three $1,444.07 invoices (Apr/May/Jun 2026) and applies checks 60091670, 60103567, 60106064 to them.
--   The $50.00 remainder of check 60087546 stays as cash on account. Invoices are written paid with
--   delivery_status 'not_sent', so nothing is emailed; no collection case is opened.
-- Block B (MasterCare Long-Term July): MasterCare paid a full July ($7,055.93, bank deposit 8/13/2026, unposted),
--   but the CRM billed only 7/16-7/31 (LLC0010-INV-2026-0049, $3,641.77, open). Adds a 7/1-7/15 invoice
--   ($3,414.16 = 15/31 of $7,055.93), posts the deposit as two payments (3,414.16 + 3,641.77) and reconciles it.
--   The open MasterCare collection case is left to the payment trigger, which re-totals it from open invoices.
do $mig$
begin
-- ===== Block A =====
begin
  declare
    v_res  constant uuid := '86548f8f-12a7-41d4-8b00-af7aac30fc3f';
    v_fac  constant uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
    v_cust constant uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
    v_pa   constant uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';   -- private_pay
    v_amt  constant numeric := 1444.07;
    v_plan jsonb := $plan$[
{"pay":"4bcabadb-7a32-4121-bd48-fc33e7e2e0f5","ref":"60091670","ps":"2026-04-01","pe":"2026-04-30","mon":"April 2026"},
{"pay":"6fda0937-ea0c-4fb9-9969-bd3570900f38","ref":"60103567","ps":"2026-05-01","pe":"2026-05-31","mon":"May 2026"},
{"pay":"658c61a0-99ba-47af-8f1a-c776174bee57","ref":"60106064","ps":"2026-06-01","pe":"2026-06-30","mon":"June 2026"}
]$plan$::jsonb;
    e jsonb; n_ok int; v_num text; v_inv uuid; v_paid numeric; v_bal numeric; v_txt text; i record;
  begin
    select count(*) into n_ok from jsonb_array_elements(v_plan) x
      join public.accounting_payment p on p.id = (x->>'pay')::uuid
     where p.resident_id = v_res and p.invoice_id is null and p.amount = v_amt and p.reference_number = x->>'ref'
       and p.llc_id = 'LLC-0010' and p.payer_alias_id = v_pa and p.facility_id = v_fac and p.method = 'check'
       and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') = 'completed'
       and coalesce(p.payment_kind, 'care') = 'care' and coalesce(p.cash_not_deposited, false) = false;
    if n_ok <> 3
       or exists (select 1 from public.accounting_invoice ai
                   where ai.resident_id = v_res and ai.payer_alias_id = v_pa and coalesce(ai.is_soft_deleted, false) = false
                     and ai.status <> 'void' and ai.period_start <= '2026-06-30' and ai.period_end >= '2026-04-01')
       or not exists (select 1 from public.resident r where r.id = v_res and r.status = 'active') then
      raise warning 'SF A: payments or invoices no longer as read (% of 3 payments matched), nothing changed', n_ok;
    else
      for e in select * from jsonb_array_elements(v_plan) loop
        v_txt := 'Private pay (resident portion) ' || (e->>'mon') || '. Created 2026-12-29 per leadership decision: check '
                 || (e->>'ref') || ' was held as cash on account with no invoice for this month.';
        v_num := public.claim_invoice_number__impl('LLC-0010'::text, 2026);
        insert into public.accounting_invoice
          (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
           subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
           delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
        values ('LLC-0010', v_fac, v_cust, v_res, v_pa, v_num, (e->>'ps')::date, (e->>'ps')::date, (e->>'ps')::date, (e->>'pe')::date,
                v_amt, 0, v_amt, v_amt, 0, 0, 0, 'open', 'standard',
                'not_sent', v_txt, false, false, 'system')
        returning id into v_inv;

        update public.accounting_payment
           set invoice_id = v_inv, customer_id = coalesce(customer_id, v_cust),
               notes = coalesce(notes || ' | ', '') || 'Applied 2026-12-29 to ' || v_num || ' (' || (e->>'mon') || ')'
         where id = (e->>'pay')::uuid and invoice_id is null;
        if not found then raise exception 'payment % moved under us', e->>'pay'; end if;

        select * into i from public.accounting_invoice where id = v_inv;
        select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
         where invoice_id = v_inv and coalesce(is_soft_deleted, false) = false
           and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
        v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
        if v_paid <> v_amt or v_bal <> 0 then raise exception 'invoice % would be %/%', v_num, v_paid, v_bal; end if;
        update public.accounting_invoice set amount_paid = v_paid, balance = 0, status = 'paid' where id = v_inv;

        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'accounting_invoice', v_inv::text, 'create',
                jsonb_build_object('number', v_num, 'period_start', e->>'ps', 'period_end', e->>'pe', 'total', v_amt,
                                   'status', 'paid', 'delivery_status', 'not_sent')::text,
                'System', now(), 'per leadership decision 2026-12-29: private-pay month ' || (e->>'mon') || ' billed to use cash on account'),
               (v_res::text, 'accounting_payment', e->>'pay', 'update',
                jsonb_build_object('invoice_id', jsonb_build_array(null, v_inv))::text,
                'System', now(), 'per leadership decision 2026-12-29: unapplied check ' || (e->>'ref') || ' applied to ' || v_num);
        raise notice 'SF A: % % created and paid by check %', v_num, e->>'mon', e->>'ref';
      end loop;
    end if;
  end;
exception when others then raise warning 'SF A skipped: %', sqlerrm;
end;
-- ===== Block B =====
begin
  declare
    v_res   constant uuid := '86548f8f-12a7-41d4-8b00-af7aac30fc3f';
    v_fac   constant uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
    v_cust  constant uuid := '0b4438f5-5836-47b0-b36d-77da6baf5bc8';
    v_pa    constant uuid := '70391de7-21d5-4c81-b4b4-7f87b6a7b02b';   -- mastercare_long_term
    v_i49   constant uuid := '5cf48e9e-076e-4128-bbea-2bd705f772b0';   -- LLC0010-INV-2026-0049, 7/16-7/31
    v_bank  constant uuid := 'd7eac58b-deb8-4ea8-81cf-472b339c7b74';
    v_first constant numeric := 3414.16;
    v_second constant numeric := 3641.77;
    v_num text; v_new uuid; v_p1 uuid; v_ref text; inv record; v_amt numeric; v_bal numeric; v jsonb;
  begin
    if not exists (select 1 from public.accounting_invoice ai
                    where ai.id = v_i49 and ai.number = 'LLC0010-INV-2026-0049' and ai.resident_id = v_res
                      and ai.payer_alias_id = v_pa and ai.llc_id = 'LLC-0010' and ai.facility_id = v_fac
                      and ai.period_start = '2026-07-16' and ai.period_end = '2026-07-31'
                      and ai.total = v_second and ai.amount_paid = 0 and ai.balance = v_second and ai.status in ('open','overdue')
                      and coalesce(ai.credits_applied, 0) = 0 and coalesce(ai.write_offs_applied, 0) = 0
                      and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null)
       or exists (select 1 from public.accounting_payment where invoice_id = v_i49 and coalesce(is_soft_deleted, false) = false)
       or exists (select 1 from public.accounting_invoice ai
                   where ai.resident_id = v_res and ai.payer_alias_id = v_pa and ai.id <> v_i49
                     and coalesce(ai.is_soft_deleted, false) = false and ai.status <> 'void'
                     and ai.period_start <= '2026-07-15' and ai.period_end >= '2026-07-01')
       or not exists (select 1 from public.bank_transaction b
                       where b.id = v_bank and b.llc_id = 'LLC-0010' and b.direction = 'credit' and b.amount = v_first + v_second
                         and b.transaction_date = '2026-08-13' and b.status = 'pending_coding'
                         and coalesce(b.has_matched_payments, false) = false)
       or exists (select 1 from public.accounting_payment where bank_transaction_id = v_bank)
       or exists (select 1 from public.pni_transaction where bank_transaction_id = v_bank)
       or exists (select 1 from public.transaction_allocation where bank_transaction_id = v_bank)
       then
      raise warning 'SF B: July invoice or 8/13 deposit no longer as read, nothing changed';
    else
      v_ref := coalesce(public.mc_deposit_memo_parse((select description from public.bank_transaction where id = v_bank))->>'billcom_id',
                        'BANK-' || left(v_bank::text, 8));
      v_num := public.claim_invoice_number__impl('LLC-0010'::text, 2026);
      insert into public.accounting_invoice
        (llc_id, facility_id, customer_id, resident_id, payer_alias_id, number, date, due_date, period_start, period_end,
         subtotal, tax, total, balance, amount_paid, credits_applied, write_offs_applied, status, invoice_type,
         delivery_status, notes, is_soft_deleted, is_legacy_import, created_by_email)
      values ('LLC-0010', v_fac, v_cust, v_res, v_pa, v_num, '2026-07-31', '2026-07-31', '2026-07-01', '2026-07-15',
              v_first, 0, v_first, v_first, 0, 0, 0, 'open', 'standard', 'not_sent',
              'MasterCare Long-Term 7/1-7/15/2026 (15 of 31 days of $7,055.93). Created 2026-12-29 per leadership decision: MasterCare paid a full July on 8/13/2026; the CRM had billed only 7/16-7/31 (LLC0010-INV-2026-0049).',
              false, false, 'system')
      returning id into v_new;

      for inv in select * from public.accounting_invoice where id in (v_new, v_i49) order by period_start for update loop
        v_amt := case when inv.id = v_new then v_first else v_second end;
        insert into public.accounting_payment
          (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
           reference_number, status, notes, posted_by_email, created_by_id, payment_kind, bank_transaction_id)
        values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, v_amt,
                '2026-08-13', 'ach', v_ref, 'completed',
                'MasterCare deposit 08/13/26 (bank import), $7055.93 split over 2 invoices (full July). Posted by System 2026-12-29 per leadership decision.',
                'system', null, 'care', null)
        returning id into v_p1;
        select amount into v_amt from public.accounting_payment where id = v_p1;
        v_bal := round(inv.total - v_amt - coalesce(inv.credits_applied, 0) - coalesce(inv.write_offs_applied, 0), 2);
        if v_bal <> 0 then raise exception 'invoice % would have balance %', inv.number, v_bal; end if;
        update public.accounting_invoice set amount_paid = v_amt, balance = 0, status = 'paid' where id = inv.id;
        insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (v_res::text, 'accounting_payment', v_p1::text, 'create',
                jsonb_build_object('invoice_id', inv.id, 'amount', v_amt, 'bank_transaction_id', v_bank)::text,
                'System', now(), 'per leadership decision 2026-12-29: 8/13/2026 MasterCare deposit posted to ' || inv.number);
      end loop;

      v := public.reconcile_deposit_to_payments__impl(v_bank,
             array(select id from public.accounting_payment where invoice_id in (v_new, v_i49) and coalesce(is_soft_deleted, false) = false),
             '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile refused: %', v->>'error'; end if;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_invoice', v_new::text, 'create',
              jsonb_build_object('number', v_num, 'period_start', '2026-07-01', 'period_end', '2026-07-15', 'total', v_first,
                                 'status', 'paid', 'delivery_status', 'not_sent')::text,
              'System', now(), 'per leadership decision 2026-12-29: unbilled MasterCare Long-Term 7/1-7/15/2026'),
             (v_res::text, 'bank_transaction', v_bank::text, 'reconcile',
              jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'))::text,
              'System', now(), 'per leadership decision 2026-12-29: 8/13/2026 $7,055.93 MasterCare deposit tied to full July');
      raise notice 'SF B: % created, July paid in full, deposit reconciled', v_num;
    end if;
  end;
exception when others then raise warning 'SF B skipped: %', sqlerrm;
end;
end
$mig$;

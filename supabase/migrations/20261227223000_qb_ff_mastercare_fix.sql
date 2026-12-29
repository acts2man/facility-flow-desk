-- QuickBooks corrections: FF (LLC-0001) MasterCare-only fix, per leadership decision 2026-12-27.
-- Private pay invoices and their payment rows are not touched. Guarded: if any guarded row differs from
-- what was reviewed, the block raises a WARNING and changes nothing. Reviewed dry run v8 (blockD_FF_mc).
do $mig$
begin
-- ===== blockD_FF_mc.sql =====
begin  -- FF LLC-0001 (MasterCare only, per leadership decision 2026-12-27; private pay invoices and their payment rows not touched): soft-delete the 11/24 cascade copy on 368-FF and the 7/7 $3,239.03 copy on 0204, move the 11/24 $5,301.60 from 318-FF to 0204 (Oct), tie five MasterCare deposits
  declare
    v_res   constant uuid := '805ce282-1249-48e5-9904-82be7d1e294d';
    v_mc    constant uuid := '70391de7-21d5-4c81-b4b4-7f87b6a7b02b';   -- MasterCare long term
    v_i318  constant uuid := 'e578307c-91ed-4389-9a30-45ba7190f0c0';   -- 318-FF Apr 2026 (MC)
    v_i368  constant uuid := 'e8b5ccdf-9899-413f-b5af-df47f9356741';   -- 368-FF May 2026 (MC)
    v_i0036 constant uuid := '912d13d2-7eef-414c-b072-0dce13ac9362';   -- LLC0001-INV-2026-0036 Jun (MC)
    v_i0083 constant uuid := '501482dc-db6b-41f7-a40d-e52b8e9231e4';   -- LLC0001-INV-2026-0083 Jul (MC)
    v_i0157 constant uuid := 'f9868d12-6523-4ed9-a1ea-743fafcc5666';   -- LLC0001-INV-2026-0157 Sep (MC)
    v_i0204 constant uuid := '8db1b30b-8286-4507-8ddb-5ad582f17dc5';   -- LLC0001-INV-2026-0204 Oct (MC)
    v_i0248 constant uuid := 'c32e6d64-9240-47b1-a26d-dcb37c82b2f1';   -- LLC0001-INV-2026-0248 Nov (MC)
    v_pcc   constant uuid := 'cc9a433f-1d52-485c-a288-79c38a480dbd';   -- 11/24 $5,301.60 cascade copy on 368 (cascaded from 5a398aa5)
    v_p0707 constant uuid := '4df044f4-fbfa-4fdd-995a-98cce062ad28';   -- 7/7 $3,239.03 "ac\h" piece on 0204 (second copy of QB 8188)
    v_p1124 constant uuid := '5a398aa5-6ac8-42bd-9e7f-4c0e5d356142';   -- 11/24 $5,301.60 on 318 -> 0204
    v_p318  constant uuid := 'cf2b515f-834c-4995-bf92-4e426467d2fa';   -- 7/6 $5,301.60 QB 8188 on 318, bank 5e0bbef8 (kept)
    v_p368  constant uuid := '8310f029-2846-4a43-a7b0-89edb138ddc5';   -- 8/10 $5,301.60 on 368
    v_p0036 constant uuid := '5ea38135-a1a8-4436-9750-07d03238a57a';   -- 8/10 $5,301.60 on 0036
    v_p0083 constant uuid := 'e6949da1-32ac-4389-8647-ee839a4c5801';   -- 8/10 $5,301.60 on 0083
    v_p0157 constant uuid := 'd606ea0f-466a-4f09-a7ba-cda6e3010ce2';   -- 11/24 $5,301.60 on 0157
    v_b0706  constant uuid := '5e0bbef8-5933-4c19-b03f-54eaea498f4a';
    v_b0810a constant uuid := 'caf6e6cc-6e27-475a-9f85-530b0171815a';
    v_b0810b constant uuid := 'ee528219-9979-4c36-8acc-656b000c8d7a';
    v_b0810c constant uuid := 'c4dc126f-3abd-4f04-b3f3-33119e25afa3';
    v_b1124a constant uuid := '802b0cdb-abfc-42eb-809c-e1b03e6bf24a';
    v_b1124b constant uuid := '224f1dd2-92f2-4ed4-a28e-60eec02a015e';
    v_case  constant uuid := '67e76a8e-3de5-424c-818f-b21dbc0b5008';   -- FF MasterCare long-term collection case
    v_touched constant uuid[] := array['e578307c-91ed-4389-9a30-45ba7190f0c0','e8b5ccdf-9899-413f-b5af-df47f9356741','8db1b30b-8286-4507-8ddb-5ad582f17dc5']::uuid[];
    v_note  constant text := 'per leadership decision 2026-12-27 (FF MasterCare fix only, private pay stays paid)';
    v jsonb; v_n int; i record; v_paid numeric; v_bal numeric; v_st text; v_open numeric; v_open_before numeric;
  begin
    ---------------------------------------------------------------- guards: every row exactly as read on live 2026-12-27
    select count(*) into v_n
      from (values
        ('cc9a433f-1d52-485c-a288-79c38a480dbd'::uuid, 5301.60::numeric, 'e8b5ccdf-9899-413f-b5af-df47f9356741'::uuid, null::uuid, '2026-11-24'::date),
        ('4df044f4-fbfa-4fdd-995a-98cce062ad28', 3239.03, '8db1b30b-8286-4507-8ddb-5ad582f17dc5', null, '2026-07-07'),
        ('5a398aa5-6ac8-42bd-9e7f-4c0e5d356142', 5301.60, 'e578307c-91ed-4389-9a30-45ba7190f0c0', null, '2026-11-24'),
        ('cf2b515f-834c-4995-bf92-4e426467d2fa', 5301.60, 'e578307c-91ed-4389-9a30-45ba7190f0c0', '5e0bbef8-5933-4c19-b03f-54eaea498f4a', '2026-07-06'),
        ('8310f029-2846-4a43-a7b0-89edb138ddc5', 5301.60, 'e8b5ccdf-9899-413f-b5af-df47f9356741', null, '2026-08-10'),
        ('5ea38135-a1a8-4436-9750-07d03238a57a', 5301.60, '912d13d2-7eef-414c-b072-0dce13ac9362', null, '2026-08-10'),
        ('e6949da1-32ac-4389-8647-ee839a4c5801', 5301.60, '501482dc-db6b-41f7-a40d-e52b8e9231e4', null, '2026-08-10'),
        ('d606ea0f-466a-4f09-a7ba-cda6e3010ce2', 5301.60, 'f9868d12-6523-4ed9-a1ea-743fafcc5666', null, '2026-11-24')
      ) g(id, amt, inv, bank, dt)
      join public.accounting_payment p
        on p.id = g.id and p.amount = g.amt and p.invoice_id = g.inv and p.bank_transaction_id is not distinct from g.bank
       and p.payment_date = g.dt and p.payer_alias_id = v_mc
       and p.resident_id = v_res and p.llc_id = 'LLC-0001' and p.status = 'completed'
       and coalesce(p.is_soft_deleted, false) = false
       and coalesce(p.cash_not_deposited, false) = false and coalesce(p.payment_kind, 'care') = 'care';

    if v_n <> 8
       or not exists (select 1 from public.accounting_payment where id = v_pcc and cascaded_from_payment_id = v_p1124)
       -- the three invoices this block recomputes, and the five it relies on, are MasterCare invoices with the stored state read 2026-12-27
       or (select count(*) from public.accounting_invoice ai
            where ai.id = any(v_touched || array[v_i0036, v_i0083, v_i0157, v_i0248]) and ai.resident_id = v_res and ai.llc_id = 'LLC-0001'
              and ai.payer_alias_id = v_mc and ai.total = 5301.60 and ai.voided_at is null and coalesce(ai.is_soft_deleted, false) = false
              and coalesce(ai.credits_applied, 0) = 0 and coalesce(ai.write_offs_applied, 0) = 0) <> 7
       or not exists (select 1 from public.accounting_invoice where id = v_i318  and status = 'paid' and amount_paid = 5301.60 and balance = 0)
       or not exists (select 1 from public.accounting_invoice where id = v_i368  and status = 'open' and amount_paid = 0 and balance = 5301.60)
       or not exists (select 1 from public.accounting_invoice where id = v_i0204 and status = 'open' and amount_paid = 3239.03 and balance = 2062.57)
       or not exists (select 1 from public.accounting_invoice where id = v_i0248 and status = 'open' and amount_paid = 0 and balance = 5301.60)
       or (select count(*) from public.accounting_invoice where id in (v_i0036, v_i0083, v_i0157) and status = 'paid' and amount_paid = 5301.60 and balance = 0) <> 3
       -- no other live row on the three recomputed invoices or on 0036 / 0083 / 0157
       or exists (select 1 from public.accounting_payment p
                   where p.invoice_id = any(v_touched || array[v_i0036, v_i0083, v_i0157, v_i0248])
                     and coalesce(p.is_soft_deleted, false) = false and coalesce(p.status, '') <> 'reversed'
                     and p.id not in (v_pcc, v_p0707, v_p1124, v_p318, v_p368, v_p0036, v_p0083, v_p0157))
       or exists (select 1 from public.bed_lease_payout_obligation where mc_invoice_id = any(v_touched))
       -- the five deposits: still pending, empty, MasterCare $5,301.60 on the dates read
       or (select count(*) from public.bank_transaction b
            where b.id in (v_b0810a, v_b0810b, v_b0810c, v_b1124a, v_b1124b)
              and b.llc_id = 'LLC-0001' and b.direction = 'credit' and b.status = 'pending_coding' and b.amount = 5301.60
              and coalesce(b.has_matched_payments, false) = false
              and b.transaction_date = case when b.id in (v_b1124a, v_b1124b) then date '2026-11-24' else date '2026-08-10' end) <> 5
       or exists (select 1 from public.accounting_payment where bank_transaction_id in (v_b0810a, v_b0810b, v_b0810c, v_b1124a, v_b1124b))
       or exists (select 1 from public.pni_transaction where bank_transaction_id in (v_b0810a, v_b0810b, v_b0810c, v_b1124a, v_b1124b))
       or exists (select 1 from public.transaction_allocation where bank_transaction_id in (v_b0810a, v_b0810b, v_b0810c, v_b1124a, v_b1124b))
       or exists (select 1 from public.bank_payment_match where bank_transaction_id in (v_b0810a, v_b0810b, v_b0810c, v_b1124a, v_b1124b))
       or not exists (select 1 from public.collection_case c
                       where c.id = v_case and c.resident_id = v_res and c.payer_alias_id = v_mc
                         and c.status = 'active' and c.balance_due = 7364.17) then
      raise warning 'FF: MasterCare invoices, payments or deposits no longer as read, nothing changed';
    else
      ---------------------------------------------------------------- 1. soft-delete the two MasterCare copies
      update public.accounting_payment
         set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System',
             soft_deleted_reason = case when id = v_pcc
               then '11/24/2026 cascade copy of 5a398aa5 on 368-FF; 368-FF is paid by the 8/10/2026 deposit row 8310f029; ' || v_note
               else '7/7/2026 "ac\h" piece of a second copy of QB 8188 (QB 8188 is already on 318-FF as cf2b515f); ' || v_note end,
             notes = coalesce(notes || ' | ', '') || 'Soft-deleted 2026-12-27 ' || v_note
       where id in (v_pcc, v_p0707) and resident_id = v_res and bank_transaction_id is null and coalesce(is_soft_deleted, false) = false;
      get diagnostics v_n = row_count;
      if v_n <> 2 then raise exception 'soft-delete touched % rows, expected 2', v_n; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      select v_res::text, 'accounting_payment', p.id::text, 'update',
             jsonb_build_object('is_soft_deleted', jsonb_build_array(false, true), 'amount', p.amount, 'invoice_id', p.invoice_id, 'payment_date', p.payment_date)::text,
             'System', now(), v_note || case when p.id = v_pcc then ': 11/24 cascade copy on 368-FF soft-deleted' else ': 7/7 $3,239.03 copy on 0204 soft-deleted' end
        from public.accounting_payment p where p.id in (v_pcc, v_p0707);

      ---------------------------------------------------------------- 2. 11/24 $5,301.60: 318-FF (already paid by QB 8188, 7/6) -> 0204 (Oct 2026). An UPDATE, so no cascade fires.
      update public.accounting_payment
         set invoice_id = v_i0204, applied_to_invoice_id = v_i0204,
             notes = coalesce(notes || ' | ', '') || 'Moved 318-FF -> LLC0001-INV-2026-0204 (Oct 2026) 2026-12-27 (318-FF already paid by QB 8188, 7/6/2026) ' || v_note
       where id = v_p1124 and invoice_id = v_i318 and bank_transaction_id is null and payer_alias_id = v_mc;
      if not found then raise exception '11/24 row moved'; end if;
      if exists (select 1 from public.accounting_payment where invoice_id = v_i0204 and id <> v_p1124
                  and coalesce(is_soft_deleted, false) = false and coalesce(status, '') <> 'reversed') then
        raise exception '0204 has another live payment';
      end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'accounting_payment', v_p1124::text, 'update',
              jsonb_build_object('invoice', jsonb_build_array('318-FF', 'LLC0001-INV-2026-0204'), 'invoice_id', jsonb_build_array(v_i318, v_i0204), 'applied_to_invoice_id', jsonb_build_array(null, v_i0204))::text,
              'System', now(), v_note || ': 11/24 MasterCare $5,301.60 applied to 0204 (Oct 2026)');

      ---------------------------------------------------------------- 3. bank links (MasterCare rows only)
      v := public.reconcile_deposit_to_payments__impl(v_b1124a, array[v_p1124]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 11/24 a refused: %', v->>'error'; end if;
      v := public.reconcile_deposit_to_payments__impl(v_b1124b, array[v_p0157]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 11/24 b refused: %', v->>'error'; end if;
      v := public.reconcile_deposit_to_payments__impl(v_b0810a, array[v_p368]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 8/10 a refused: %', v->>'error'; end if;
      v := public.reconcile_deposit_to_payments__impl(v_b0810b, array[v_p0036]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 8/10 b refused: %', v->>'error'; end if;
      v := public.reconcile_deposit_to_payments__impl(v_b0810c, array[v_p0083]::uuid[], '{}'::uuid[]);
      if not coalesce((v->>'ok')::boolean, false) then raise exception 'reconcile 8/10 c refused: %', v->>'error'; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      select v_res::text, 'bank_transaction', x.b::text, 'reconcile',
             jsonb_build_object('status', jsonb_build_array('pending_coding', 'reconciled'), 'payments', jsonb_build_array(x.p))::text,
             'System', now(), v_note || ': MasterCare deposit tied to its payment'
        from (values (v_b1124a, v_p1124), (v_b1124b, v_p0157), (v_b0810a, v_p368), (v_b0810b, v_p0036), (v_b0810c, v_p0083)) x(b, p);

      ---------------------------------------------------------------- 4. recompute 318-FF, 368-FF, 0204 from their live care rows
      for i in select * from public.accounting_invoice where id = any(v_touched) loop
        select coalesce(sum(amount), 0) into v_paid from public.accounting_payment
         where invoice_id = i.id and coalesce(is_soft_deleted, false) = false
           and coalesce(status, '') <> 'reversed' and coalesce(payment_kind, 'care') = 'care';
        v_bal := round(i.total - v_paid - coalesce(i.credits_applied, 0) - coalesce(i.write_offs_applied, 0), 2);
        v_st := case when v_bal <= 0 then 'paid' when i.status = 'overdue' then 'overdue' else 'open' end;
        if i.amount_paid is distinct from v_paid or i.balance is distinct from v_bal or i.status is distinct from v_st then
          update public.accounting_invoice set amount_paid = v_paid, balance = v_bal, status = v_st where id = i.id;
          insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
          values (v_res::text, 'accounting_invoice', i.id::text, 'update',
                  jsonb_build_object('amount_paid', jsonb_build_array(i.amount_paid, v_paid), 'balance', jsonb_build_array(i.balance, v_bal), 'status', jsonb_build_array(i.status, v_st))::text,
                  'System', now(), v_note || ': ' || i.number || ' recomputed from live payments');
        end if;
      end loop;

      -- expected end state; anything else undoes the whole block
      if (select count(*) from public.accounting_invoice
           where id = any(v_touched) and status = 'paid' and amount_paid = 5301.60 and balance = 0) <> 3
         or exists (select 1 from public.accounting_invoice ai
                     where ai.id = any(v_touched)
                       and ai.amount_paid <> (select coalesce(sum(amount), 0) from public.accounting_payment p
                                               where p.invoice_id = ai.id and coalesce(p.is_soft_deleted, false) = false
                                                 and coalesce(p.status, '') <> 'reversed' and coalesce(p.payment_kind, 'care') = 'care'))
         or not exists (select 1 from public.accounting_payment where id = v_p1124 and invoice_id = v_i0204 and bank_transaction_id = v_b1124a)
         or (select count(*) from public.accounting_payment where id in (v_pcc, v_p0707) and is_soft_deleted) <> 2
         or (select count(*) from public.bank_transaction b
              where b.id in (v_b0810a, v_b0810b, v_b0810c, v_b1124a, v_b1124b) and b.status = 'reconciled'
                and (select sum(amount) from public.accounting_payment p where p.bank_transaction_id = b.id and coalesce(p.is_soft_deleted, false) = false) = 5301.60) <> 5
         or not exists (select 1 from public.accounting_invoice where id = v_i0248 and status = 'open' and balance = 5301.60)
         or exists (select 1 from public.accounting_invoice where resident_id = v_res and balance < 0 and status <> 'void' and coalesce(is_soft_deleted, false) = false) then
        raise exception 'FF end state not as expected';
      end if;

      ---------------------------------------------------------------- 5. MasterCare collection case, same rule as payment_clears_collections_queue
      select coalesce(sum(ai.balance), 0) into v_open from public.accounting_invoice ai
       where ai.resident_id = v_res and ai.payer_alias_id = v_mc and ai.status not in ('paid', 'void')
         and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null;
      if v_open <> 5301.60 then raise exception 'MC open % expected 5301.60 (0248 only)', v_open; end if;
      update public.collection_case set balance_due = greatest(v_open, 0), last_activity_at = now() where id = v_case and status = 'active';
      if not found then raise exception 'MC case not updated'; end if;
      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
      values (v_res::text, 'collection_case', v_case::text, 'update',
              jsonb_build_object('balance_due', jsonb_build_array(7364.17, v_open))::text,
              'System', now(), v_note || ': recomputed (0248 $5,301.60 open; 368-FF and 0204 paid)');

      raise notice 'FF (MasterCare only): 2 rows soft-deleted, 1 moved 318-FF -> 0204, 5 deposits tied, 318-FF/368-FF/0204 paid, MC case %', v_open;
    end if;
  end;
exception when others then raise warning 'FF skipped: %', sqlerrm;
end;
end $mig$;

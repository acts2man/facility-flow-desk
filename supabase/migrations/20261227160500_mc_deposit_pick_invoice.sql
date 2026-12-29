-- MasterCare deposits: a person can post a held deposit to one of the invoices it could be.
--
-- 20261227153100 holds a deposit when several open invoices for the resident have exactly its balance and the memo
-- does not say which month, and lists them as candidate_invoices. This adds the button behind that list:
--   * mc_deposit_apply_pick(deposit, invoice, dry_run default true): a person, never the automatic run. The deposit's
--     plan is worked out again; it must still be that hold and the invoice must still be in its list. Then it posts
--     exactly like the "Post payment" button (same checks: open, balance equal to the deposit, same company).
--   * Only that hold lists candidate_invoices. A wrong-account hold (money in the other company) never does, so it
--     can never be posted from here: it still needs an intercompany transfer.
--   * mc_deposit_apply__impl gains a fifth argument (the picked invoice). The four-argument version stays, as a thin
--     wrapper passing null, so mc_deposit_apply and mc_deposit_autopost_run are unchanged. Body copied from
--     20261225211700 (md5 92036c3bf0c6a181a56c48a44ba310ef, the live body) plus the pick block and audit wording.

create or replace function public.mc_deposit_apply__impl(p_bank_transaction_id uuid, p_plan_key text,
                                                         p_dry_run boolean, p_auto boolean, p_pick_invoice_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_plan jsonb; d bank_transaction%rowtype; inv accounting_invoice%rowtype;
  v_pid uuid; v_amt numeric; v_bal numeric; v_res jsonb; c record; v_open numeric;
  v_actor uuid; v_actor_email text; v_who text;
begin
  select * into d from bank_transaction where id = p_bank_transaction_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'Deposit not found.'); end if;
  perform pg_advisory_xact_lock(hashtext('mc_deposit_apply'));

  v_plan := public.mc_deposit_plan(p_bank_transaction_id);
  -- A person picked one of the invoices a held deposit could be (several open invoices with exactly this balance
  -- and no month in the memo). Only that kind of hold lists candidate_invoices; a wrong-account hold never does,
  -- so it can never be posted from here. Never automatic.
  if p_pick_invoice_id is not null then
    if p_auto then
      return jsonb_build_object('ok', false, 'error', 'A pick is never automatic.', 'plan', v_plan);
    end if;
    if v_plan->>'action' <> 'hold' or jsonb_typeof(v_plan->'candidate_invoices') is distinct from 'array'
       or not exists (select 1 from jsonb_array_elements(v_plan->'candidate_invoices') e
                       where e->>'invoice_id' = p_pick_invoice_id::text) then
      return jsonb_build_object('ok', false,
        'error', 'This deposit changed since it was shown, or that invoice is not one it could be. Reload and look again.',
        'plan', v_plan);
    end if;
    v_plan := v_plan || jsonb_build_object('action', 'post_new', 'confidence', 'staff_pick',
      'invoice_id', p_pick_invoice_id,
      'invoice_number', (select e->>'invoice_number' from jsonb_array_elements(v_plan->'candidate_invoices') e
                          where e->>'invoice_id' = p_pick_invoice_id::text limit 1),
      'reason', 'Picked by staff from ' || jsonb_array_length(v_plan->'candidate_invoices') || ' possible invoices.',
      'plan_key', p_plan_key);
  end if;
  if v_plan->>'action' not in ('link_existing', 'post_new') then
    return jsonb_build_object('ok', false, 'error', coalesce(v_plan->>'reason', 'Nothing to do.'), 'plan', v_plan);
  end if;
  if p_plan_key is distinct from v_plan->>'plan_key' then
    return jsonb_build_object('ok', false, 'error', 'This deposit changed since it was shown. Reload and look again.',
                              'plan', v_plan);
  end if;
  if p_auto and v_plan->>'confidence' <> 'high' then
    return jsonb_build_object('ok', false, 'error', 'Not high confidence; left for a person.', 'plan', v_plan);
  end if;

  if p_auto then
    v_actor := null; v_actor_email := 'system'; v_who := 'System (automatic)';
  else
    v_actor := public.effective_actor_uuid(auth.uid());
    select up.email into v_actor_email from user_profile up where up.id = v_actor;
    v_who := 'CRM user';
  end if;

  if v_plan->>'action' = 'link_existing' then
    v_res := public.reconcile_deposit_to_payments__impl(
      p_bank_transaction_id,
      array(select jsonb_array_elements_text(v_plan->'payment_ids')::uuid), null);
    if not coalesce((v_res->>'ok')::boolean, false) then
      raise exception 'link failed: %', v_res->>'error';
    end if;
    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                   performed_by_email, performed_by_id, notes)
    values (v_plan->>'resident_id', 'bank_transaction', d.id::text, 'mc_deposit_linked', v_plan::text, v_who,
            v_actor_email, v_actor, 'MasterCare deposit tied to the payment already posted.');
  else
    select * into inv from accounting_invoice where id = (v_plan->>'invoice_id')::uuid for update;
    if inv.status not in ('open', 'overdue') or abs(inv.balance - d.amount) >= 0.005
       or inv.llc_id is distinct from d.llc_id then
      raise exception 'invoice % no longer matches', inv.number;
    end if;

    insert into accounting_payment
      (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
       reference_number, status, notes, posted_by_email, created_by_id, payment_kind, bank_transaction_id)
    values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, d.amount,
            d.transaction_date, 'ach',
            coalesce(v_plan->'memo'->>'billcom_id', 'BANK-' || left(d.id::text, 8)), 'completed',
            'MasterCare deposit ' || to_char(d.transaction_date, 'MM/DD/YY') || ' (bank feed), memo "Inv '
              || coalesce(v_plan->'memo'->>'initial', '') || ' ' || coalesce(v_plan->'memo'->>'surname', '')
              || '". Posted by ' || case when p_auto then 'System' else 'staff' end || ' from the bank deposit.',
            v_actor_email, v_actor::text, 'care', d.id)
    returning id into v_pid;

    select amount into v_amt from accounting_payment where id = v_pid;   -- re-read: the cascade must move nothing
    if abs(v_amt - d.amount) >= 0.005 then
      raise exception 'the overpayment cascade moved money off invoice %', inv.number;
    end if;

    v_bal := round(inv.total - (coalesce(inv.amount_paid, 0) + v_amt) - coalesce(inv.credits_applied, 0)
                   - coalesce(inv.write_offs_applied, 0), 2);
    update accounting_invoice
       set amount_paid = round(coalesce(amount_paid, 0) + v_amt, 2),
           balance = v_bal,
           status = case when v_bal <= 0 then 'paid' when status = 'overdue' then 'overdue' else 'open' end
     where id = inv.id;

    for c in
      select cc.id from collection_case cc
       where cc.resident_id = inv.resident_id and cc.payer_alias_id = inv.payer_alias_id and cc.status <> 'closed'
    loop
      select coalesce(sum(ai.balance), 0) into v_open from accounting_invoice ai
       where ai.resident_id = inv.resident_id and ai.payer_alias_id = inv.payer_alias_id
         and ai.status not in ('paid', 'void') and coalesce(ai.is_soft_deleted, false) = false and ai.voided_at is null;
      update collection_case set balance_due = greatest(v_open, 0), last_activity_at = now() where id = c.id;
      if v_open <= 0 then
        update collection_case set status = 'closed', closed_at = now(), balance_due = 0,
          notes = coalesce(notes || ' | ', '') || 'Closed automatically on '
                  || to_char(d.transaction_date, 'Mon DD YYYY') || ' - balance paid in full.'
         where id = c.id;
        update collection_payment_plan set status = 'completed', updated_at = now()
         where collection_case_id = c.id and status = 'active';
        update collections_worklist_item set status = 'done', completed_at = now()
         where collection_case_id = c.id and status = 'open';
      end if;
    end loop;

    update bank_transaction set status = 'reconciled', updated_at = now() where id = d.id;

    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by,
                                   performed_by_email, performed_by_id, notes)
    values (inv.resident_id::text, 'accounting_payment', v_pid::text,
            case when p_auto then 'mc_deposit_autopost' when p_pick_invoice_id is not null then 'mc_deposit_posted_pick' else 'mc_deposit_posted' end, v_plan::text, v_who,
            v_actor_email, v_actor,
            'MasterCare deposit posted to invoice ' || inv.number || ' from the bank deposit.'
              || case when p_pick_invoice_id is not null then ' Invoice picked by staff; the memo did not say which month.' else '' end);
  end if;

  if p_dry_run then
    raise exception using errcode = 'P0001', message = 'mc_deposit_dry_run',
      detail = jsonb_build_object('plan', v_plan, 'payment_id', v_pid)::text;
  end if;
  return jsonb_build_object('ok', true, 'action', v_plan->>'action', 'payment_id', v_pid, 'plan', v_plan);
end $$;

revoke all on function public.mc_deposit_apply__impl(uuid, text, boolean, boolean, uuid) from public, anon, authenticated;

create or replace function public.mc_deposit_apply__impl(p_bank_transaction_id uuid, p_plan_key text,
                                                         p_dry_run boolean, p_auto boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.mc_deposit_apply__impl(p_bank_transaction_id, p_plan_key, p_dry_run, p_auto, null::uuid);
end $$;

revoke all on function public.mc_deposit_apply__impl(uuid, text, boolean, boolean) from public, anon, authenticated;

-- Screen entry point for a pick. A dry run does every write, then rolls them back and returns what would happen.
create or replace function public.mc_deposit_apply_pick(p_bank_transaction_id uuid, p_invoice_id uuid,
                                                        p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_detail text;
begin
  if not public.money_rpc_caller_ok('money') then
    raise exception 'not authorized to post deposits' using errcode = '42501';
  end if;
  if p_invoice_id is null then
    return jsonb_build_object('ok', false, 'error', 'Pick an invoice.');
  end if;
  begin
    return public.mc_deposit_apply__impl(p_bank_transaction_id, 'pick|' || p_invoice_id, p_dry_run, false, p_invoice_id);
  exception when sqlstate 'P0001' then
    get stacked diagnostics v_detail = pg_exception_detail;
    if sqlerrm = 'mc_deposit_dry_run' then
      return jsonb_build_object('ok', true, 'dry_run', true) || v_detail::jsonb;
    end if;
    return jsonb_build_object('ok', false, 'error', sqlerrm);
  end;
end $$;

revoke all on function public.mc_deposit_apply_pick(uuid, uuid, boolean) from public, anon;
grant execute on function public.mc_deposit_apply_pick(uuid, uuid, boolean) to authenticated;

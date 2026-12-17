-- Billing-side payments are credited to the collector who last worked the account.
-- Troy (2026-12-17): the window is 21 days. MasterCare is never credited.
--
-- This is the SECOND half of the old "Promise to Pay Error" chat: when a payment is posted
-- from the billing side (not through the queue's "Post the payment" button), the collector
-- who worked the account must not lose credit. A new AFTER INSERT trigger on
-- accounting_payment writes ONE payment_received collection_effort per payment event,
-- performed_by = the collector whose latest real attempt on that case is within 21 days
-- before the payment date. It changes no invoice, balance, payment or billing setup, and a
-- fault in it only raises a WARNING (the payment still posts).
-- log_collection_effort gains one dedupe block so the queue's own post-then-log path does
-- not double-count the same payment.

create or replace function public.collections_credit_window_days()
returns int language sql immutable
as $$ select 21 $$;
revoke all on function public.collections_credit_window_days() from public, anon;
grant execute on function public.collections_credit_window_days() to authenticated, service_role;

create or replace function public.credit_collector_for_payment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv record; v_case uuid; v_collector text; v_key text; v_win int := public.collections_credit_window_days();
begin
  begin
    if coalesce(new.is_soft_deleted,false) or new.cascaded_from_payment_id is not null
       or coalesce(new.amount,0) <= 0 or new.invoice_id is null then
      return new;
    end if;
    select ai.resident_id, ai.payer_alias_id, pa.collections_track, pa.canonical
      into v_inv
      from accounting_invoice ai left join payer_alias pa on pa.id = ai.payer_alias_id
     where ai.id = new.invoice_id;
    if not found or v_inv.resident_id is null then return new; end if;
    -- MasterCare is never credited to the collector.
    if coalesce(v_inv.collections_track,'') = 'mastercare' or coalesce(v_inv.canonical,'') ilike '%mastercare%' then
      return new;
    end if;

    select cc.id into v_case
      from collection_case cc
     where cc.resident_id = v_inv.resident_id
       and cc.payer_alias_id is not distinct from v_inv.payer_alias_id
       and (cc.status <> 'closed' or cc.closed_at >= now() - interval '1 day')
     order by (cc.status = 'closed'), cc.opened_at desc limit 1;
    if v_case is null then return new; end if;

    -- The collector who last really worked this case within the window.
    select e.performed_by into v_collector
      from collection_effort e
     where e.collection_case_id = v_case
       and nullif(btrim(coalesce(e.performed_by,'')),'') is not null
       and lower(e.performed_by) not in ('system','automated')
       and coalesce(e.contact_method,'') <> 'system'
       and coalesce(e.outcome,'') not in ('payment_received','statement_sent','reminder_resent')
       and not public.collection_effort_is_resend(e.outcome, e.notes)
       and e.contact_date between new.payment_date - v_win and new.payment_date
     order by e.contact_date desc, e.created_at desc limit 1;
    if v_collector is null then return new; end if;

    -- One effort per payment event: rows that share a reference number are one payment.
    v_key := coalesce(nullif(btrim(new.reference_number),''), new.id::text) || ' on ' || new.payment_date::text;
    if exists (select 1 from collection_effort e
                where e.collection_case_id = v_case and e.outcome = 'payment_received'
                  and e.notes like 'Auto-credited from posted payment%' and e.notes like '%[' || v_key || ']%') then
      return new;
    end if;
    -- The collector already logged this payment herself (queue path logs after posting).
    if exists (select 1 from collection_effort e
                where e.collection_case_id = v_case and e.outcome = 'payment_received'
                  and e.contact_date = new.payment_date and e.created_at > now() - interval '1 day'
                  and coalesce(e.amount_collected,0) = new.amount) then
      return new;
    end if;

    insert into collection_effort (collection_case_id, resident_id, llc_id, payer_alias_id,
      contact_date, contact_method, outcome, amount_collected, performed_by, notes)
    values (v_case, v_inv.resident_id, new.llc_id, v_inv.payer_alias_id,
      new.payment_date, 'other', 'payment_received', new.amount, v_collector,
      'Auto-credited from posted payment [' || v_key || '] - credited to the collector who last worked this account within ' || v_win || ' days.');
  exception when others then
    raise warning 'credit_collector_for_payment failed for payment %: %', new.id, sqlerrm;
  end;
  return new;
end $$;
revoke all on function public.credit_collector_for_payment() from public, anon;

create or replace trigger trg_payment_credits_collector
  after insert on public.accounting_payment
  for each row execute function public.credit_collector_for_payment();

create or replace function public.log_collection_effort(
  p_collection_case_id uuid,
  p_contact_method text default null,
  p_outcome text default null,
  p_amount_collected numeric default null,
  p_promised_amount numeric default null,
  p_follow_up_date date default null,
  p_contact_name text default null,
  p_performed_by text default null,
  p_invoice_id uuid default null,
  p_notes text default null,
  p_contact_date date default null,
  p_dry_run boolean default true)
returns jsonb
language plpgsql
as $function$
declare
  cc collection_case%rowtype;
  v_date date := coalesce(p_contact_date, (now() at time zone 'America/Los_Angeles')::date);
  v_new_status text;
  v_effort_id uuid;
  v_method text;
  v_outcome text;
  v_payer uuid;
  v_payer_count int;
  v_resend boolean;
  v_final_status text;
  n text;
begin
  select * into cc from collection_case where id = p_collection_case_id;
  if not found then return jsonb_build_object('ok',false,'error','collection_case not found'); end if;

  n := nullif(replace(replace(lower(btrim(coalesce(p_contact_method,''))),' ','_'),'-','_'),'');
  v_method := case
    when n is null then null
    when n in ('phone','text','email','in_person','mail','other','system') then n
    when n in ('call','called','phone_call','phonecall','voicemail','vm','left_voicemail') then 'phone'
    when n in ('sms','text_message','texted') then 'text'
    when n in ('e_mail','emailed') then 'email'
    when n in ('inperson','face_to_face','visit') then 'in_person'
    when n in ('letter','sent_letter','postal','postal_mail','usps','mailed') then 'mail'
    when n in ('system_generated','automated') then 'system'
    else 'other'
  end;

  n := nullif(replace(replace(lower(btrim(coalesce(p_outcome,''))),' ','_'),'-','_'),'');
  v_outcome := case
    when n is null then null
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received','disputed','refused','escalated','bad_contact','reminder_resent','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    when n in ('reminder','resent','resend','invoice_resent','reminder_sent') then 'reminder_resent'
    else 'other'
  end;
  v_resend := public.collection_effort_is_resend(v_outcome, p_notes);

  -- payer attribution: only record it when it is actually known
  if p_invoice_id is not null then
    select ai.payer_alias_id into v_payer
    from accounting_invoice ai where ai.id = p_invoice_id;
  else
    select count(distinct x.payer_alias_id) into v_payer_count
    from (
      select ai.payer_alias_id
      from accounting_invoice ai
      left join payer_alias pa on pa.id = ai.payer_alias_id
      where ai.resident_id = cc.resident_id
        and ai.date is not null
        and (ai.status is null or ai.status not in ('paid','void','voided'))
        and ai.invoice_type is distinct from 'credit_memo'
        and coalesce(ai.balance,0) > 0
        and coalesce(ai.is_soft_deleted,false) = false
        and (ai.date::date + (
              case
                when ai.terms ilike 'net_15' then 15
                when ai.terms ilike 'net_30' then 30
                when ai.terms ilike 'net_45' then 45
                else case
                       when pa.canonical ilike '%recuperative%' then 45
                       when pa.payment_terms_days is not null then pa.payment_terms_days
                       else 30
                     end
              end + coalesce(pa.grace_period_days,5))) < v_date
    ) x;
    v_payer := case when v_payer_count = 1 then cc.payer_alias_id else null end;
  end if;

  -- One effort per payment (owner rule). When the posting trigger already credited
  -- this payment to the collector, a second "Payment received" for the same case,
  -- day and amount is the same payment: return that effort, write nothing.
  if v_outcome = 'payment_received' and not p_dry_run then
    select e.id into v_effort_id
    from collection_effort e
    where e.collection_case_id = p_collection_case_id
      and e.outcome = 'payment_received'
      and e.contact_date = v_date
      and coalesce(e.amount_collected,0) = coalesce(p_amount_collected,0)
      and e.notes like 'Auto-credited from posted payment%'
      and e.created_at > now() - interval '1 day'
    order by e.created_at desc limit 1;
    if found then
      return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
        'case_id',p_collection_case_id,'new_status',cc.status,'deduped',true,
        'attempt_count',cc.attempt_count);
    end if;
  end if;

  v_new_status := case
    when v_outcome = 'payment_promised' then 'promise_to_pay'
    when v_outcome = 'escalated'        then 'sent_to_collections'
    else cc.status end;

  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,'case_id',p_collection_case_id,
      'payer_attributed', v_payer, 'is_resend', v_resend,
      'would_log', jsonb_build_object('contact_date',v_date,'method',v_method,'outcome',v_outcome,
        'amount_collected',p_amount_collected,'promised_amount',p_promised_amount,'follow_up_date',p_follow_up_date),
      'case_after', case when v_resend then jsonb_build_object('attempt_count',cc.attempt_count,
          'last_attempt_date',cc.last_attempt_date,'last_attempt_method',cc.last_attempt_method,
          'next_follow_up_date',cc.next_follow_up_date,'status',cc.status)
        else jsonb_build_object('attempt_count',cc.attempt_count+1,'last_attempt_date',v_date,
        'last_attempt_method',v_method,'next_follow_up_date',coalesce(p_follow_up_date,cc.next_follow_up_date),
        'status',v_new_status) end);
  end if;

  insert into collection_effort (collection_case_id, resident_id, llc_id, payer_alias_id, invoice_id,
    contact_date, contact_method, outcome, amount_collected, promised_amount, follow_up_date,
    contact_name, performed_by, notes)
  values (p_collection_case_id, cc.resident_id, cc.llc_id, v_payer, p_invoice_id,
    v_date, v_method, v_outcome, coalesce(p_amount_collected,0), p_promised_amount, p_follow_up_date,
    p_contact_name, p_performed_by, p_notes)
  returning id into v_effort_id;

  if v_resend then
    -- Recorded on the case's history only. Not an attempt.
    update collection_case set last_activity_at = now() where id = p_collection_case_id;
    return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
      'case_id',p_collection_case_id,'new_status',cc.status,'is_resend',true,
      'payer_attributed',v_payer,'attempt_count',cc.attempt_count);
  end if;

  -- The follow-up trigger may have closed the case during the insert above.
  -- Never write the stale pre-insert status back over that.
  update collection_case set
    attempt_count       = attempt_count + 1,
    last_attempt_date   = v_date,
    last_attempt_method = case when v_method in ('phone','text','email','in_person','mail','other')
                               then v_method else last_attempt_method end,
    last_activity_at    = now(),
    next_follow_up_date = case when status = 'closed' then next_follow_up_date
                               else coalesce(p_follow_up_date, next_follow_up_date) end,
    status              = case when status = 'closed' then status else v_new_status end
  where id = p_collection_case_id
  returning status into v_final_status;

  return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
    'case_id',p_collection_case_id,'new_status',coalesce(v_final_status, v_new_status),
    'payer_attributed',v_payer,'attempt_count',cc.attempt_count+1);
end
$function$;

revoke all on function public.log_collection_effort(uuid, text, text, numeric, numeric, date, text, text, uuid, text, date, boolean) from public, anon;
grant execute on function public.log_collection_effort(uuid, text, text, numeric, numeric, date, text, text, uuid, text, date, boolean) to authenticated, service_role;

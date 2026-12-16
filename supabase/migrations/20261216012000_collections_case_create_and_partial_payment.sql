-- Collections: Log Activity crash, "closed but still open" cases, and partial payments.
--
-- Three live defects, one file. Each section keeps the live body and changes only
-- what is described.
--
-- 1. ensure_collection_case crashed (42P10) for any resident with no open case.
--    Its ON CONFLICT named (resident_id, coalesce(llc_id,'')) WHERE status <> 'closed',
--    but the only partial unique index is uq_open_case_per_resident_payer, which also
--    keys on payer_alias_id. Every call that reached the INSERT failed with
--    "there is no unique or exclusion constraint matching the ON CONFLICT
--    specification" (first reported 2026-10-06 from Collections > Log Activity).
--    The 2026-10-06 fix (branch claude/confident-johnson-6xivo4) never got a PR,
--    so live kept the broken body. Now: the target matches the index exactly, the
--    reuse lookups are newest-first, and the new case carries the payer when the
--    resident's open invoices (in that LLC) have exactly ONE payer, so the payment
--    trigger (which matches cases by payer) can update and close it. Two or more
--    payers, or none: payer stays NULL, as before.
--
-- 2. Cases left "closed but open" (status <> 'closed' AND closed_at set; 15 on live
--    2026-12-15, newest 2026-12-09). Logging "Payment received" fires the AFTER INSERT
--    trigger apply_collection_effort_followup, which closed the case; then
--    log_collection_effort's own UPDATE wrote back the status it had read BEFORE the
--    insert, reopening it with closed_at still set. log_collection_effort now leaves a
--    case the trigger closed as closed.
--
-- 3. "Payment received" closed the case no matter what was still owed. Owner rule
--    (2026-10-07): a full payment closes the case, a partial payment keeps it open and
--    the cadence continues; "paid in full" means the OVERDUE balance for the case's
--    payer is zero (invoices not yet due do not keep a case open). The trigger now
--    closes only when that overdue balance is zero, using the SAME overdue test
--    log_collection_effort already uses (invoice date + terms + payer grace before
--    today, Pacific). Otherwise it follows the normal cadence path, with the next
--    follow-up set like "Spoke to them" (3 days) instead of being wiped.
--
-- 4. Data repair: the 15 stuck cases all still owe money (checked 2026-12-15), so
--    open is their correct state; only closed_at is wrong. It is cleared for open cases
--    whose notes carry the "Closed on a logged payment" stamp. Status, balances,
--    efforts and notes are untouched (the note keeps the old date as history).
--
-- payment_clears_collections_queue (the payment-posting trigger) is NOT changed.
-- Grants: PUBLIC/anon revoked on the two invoker functions; authenticated and
-- service_role keep EXECUTE. Nothing here touches invoices, payments or billing.

-- ---------------------------------------------------------------------------
-- Overdue balance for one case's payer (one definition, read by section 3).
-- ---------------------------------------------------------------------------
create or replace function public.collections_case_overdue_balance(p_case_id uuid, p_as_of date default null)
returns numeric
language sql
stable
set search_path = public
as $$
  select coalesce(sum(ai.balance), 0)
  from collection_case cc
  join accounting_invoice ai
    on ai.resident_id = cc.resident_id
   and ai.payer_alias_id is not distinct from cc.payer_alias_id
  left join payer_alias pa on pa.id = ai.payer_alias_id
  where cc.id = p_case_id
    and ai.date is not null
    and (ai.status is null or ai.status not in ('paid','void','voided'))
    and ai.invoice_type is distinct from 'credit_memo'
    and coalesce(ai.balance,0) > 0
    and coalesce(ai.is_soft_deleted,false) = false
    and ai.voided_at is null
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
          end + coalesce(pa.grace_period_days,5)))
        < coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date)
$$;

revoke all on function public.collections_case_overdue_balance(uuid, date) from public, anon;
grant execute on function public.collections_case_overdue_balance(uuid, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. ensure_collection_case
-- ---------------------------------------------------------------------------
create or replace function public.ensure_collection_case(p_resident_id uuid, p_llc_id text default null)
returns uuid
language plpgsql
as $function$
declare
  v_case_id uuid;
  v_payer uuid;
  v_payer_count int;
begin
  -- reuse the resident's existing open case if there is one (newest first)
  select id into v_case_id
  from collection_case
  where resident_id = p_resident_id
    and coalesce(llc_id,'') = coalesce(p_llc_id,'')
    and status <> 'closed'
  order by created_at desc nulls last, id desc
  limit 1;

  if v_case_id is not null then
    return v_case_id;
  end if;

  -- attribute the payer only when it is unambiguous
  select count(distinct ai.payer_alias_id), min(ai.payer_alias_id::text)::uuid
    into v_payer_count, v_payer
  from accounting_invoice ai
  where ai.resident_id = p_resident_id
    and (nullif(p_llc_id,'') is null or ai.llc_id = p_llc_id)
    and ai.payer_alias_id is not null
    and (ai.status is null or ai.status not in ('paid','void','voided'))
    and ai.invoice_type is distinct from 'credit_memo'
    and coalesce(ai.balance,0) > 0
    and coalesce(ai.is_soft_deleted,false) = false
    and ai.voided_at is null;
  if v_payer_count <> 1 then
    v_payer := null;
  end if;

  -- otherwise create exactly one; immune to double-fire / races.
  -- Target must match uq_open_case_per_resident_payer exactly.
  insert into collection_case (resident_id, llc_id, payer_alias_id)
  values (p_resident_id, nullif(p_llc_id,''), v_payer)
  on conflict (resident_id, coalesce(llc_id,''), coalesce(payer_alias_id,'00000000-0000-0000-0000-000000000000'::uuid))
    where status <> 'closed'
  do nothing
  returning id into v_case_id;

  -- if a concurrent insert won the race, fetch the surviving case
  if v_case_id is null then
    select id into v_case_id
    from collection_case
    where resident_id = p_resident_id
      and coalesce(llc_id,'') = coalesce(p_llc_id,'')
      and status <> 'closed'
    order by created_at desc nulls last, id desc
    limit 1;
  end if;

  return v_case_id;
end;
$function$;

revoke all on function public.ensure_collection_case(uuid, text) from public, anon;
grant execute on function public.ensure_collection_case(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. log_collection_effort: live body; only the final UPDATE's status changes.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 3. apply_collection_effort_followup: live body; only the closes_case block changes.
-- ---------------------------------------------------------------------------
create or replace function public.apply_collection_effort_followup()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int;
  v_case record; v_who text; v_batch_lane boolean; v_overdue numeric; v_days int;
begin
  if public.collection_effort_is_resend(new.outcome, new.notes) then
    return new;
  end if;

  select * into v_case from collection_case where id = new.collection_case_id;
  if not found then return new; end if;

  select nullif(btrim(coalesce(r2.first_name,'')||' '||coalesce(r2.last_name,'')),'')
    into v_who from resident r2 where r2.id = v_case.resident_id;
  v_who := coalesce(v_who, v_case.payer_name, 'a case');

  -- Is this payer worked as a weekly batch rather than by phone?
  select (cad.weekly_report_dow is not null) into v_batch_lane
  from payer_alias pa join collections_cadence cad on cad.track = pa.collections_track
  where pa.id = v_case.payer_alias_id;

  v_kind := collections_payer_kind(new.collection_case_id);

  select * into r from collections_followup_rule fr
   where fr.outcome = coalesce(new.outcome,'other')
     and (fr.contact_method is null or fr.contact_method = new.contact_method)
     and (fr.payer_kind = 'any' or fr.payer_kind = v_kind)
   order by (fr.contact_method is not null) desc, (fr.payer_kind <> 'any') desc
   limit 1;
  if not found then
    select * into r from collections_followup_rule
     where outcome='other' and contact_method is null and payer_kind='any';
  end if;

  update collection_case set last_attempt_date = new.contact_date
   where id = new.collection_case_id;

  if coalesce(r.closes_case,false) then
    -- Full payment closes the case; a partial payment keeps it open and the cadence
    -- continues. "Paid in full" = nothing OVERDUE is left for this case's payer.
    v_overdue := public.collections_case_overdue_balance(new.collection_case_id);
    if v_overdue <= 0 then
      update collection_case set status='closed', closed_at=now(),
        notes = coalesce(notes||' | ','')||'Closed on a logged payment, '||to_char(new.contact_date,'Mon DD YYYY')||'.'
       where id = new.collection_case_id;
      update collections_worklist_item set status='done', completed_at=now()
       where collection_case_id = new.collection_case_id and status='open';
      return new;
    end if;
    -- Partial: schedule the next follow-up like "Spoke to them".
    select fr.days_until_next into v_days from collections_followup_rule fr
     where fr.outcome = 'spoke_to_rp' and fr.contact_method is null and fr.payer_kind = 'any'
     limit 1;
    v_next := new.contact_date + coalesce(v_days, 3);
  elsif coalesce(r.also_day_after_promise,false) then
    select min(promise_date) into v_next from promise_to_pay
     where collection_case_id = new.collection_case_id and status='pending';
    if v_next is not null then v_next := v_next - 1; end if;
  elsif r.days_until_next is not null then
    v_next := new.contact_date + r.days_until_next;
  end if;

  if not coalesce(v_batch_lane,false) and coalesce(new.outcome,'') <> 'statement_sent' then
    select coalesce(attempt_count,0),
           (select count(*) from collection_effort e2
             where e2.collection_case_id = new.collection_case_id
               and e2.outcome in ('spoke_to_rp','payment_promised','payment_received'))
      into v_attempts, v_reached
      from collection_case where id = new.collection_case_id;

    if v_attempts >= 3 and v_reached = 0 then
      insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at, source_entity_type, escalation_status)
      values ('collections_no_contact','finance','high', array['executive_director','accounting_manager'],
        'no_contact:'||new.collection_case_id::text,
        'Three attempts, nobody reached - '||v_who,
        v_attempts||' attempts logged and no one has ever answered. $'
          ||to_char(coalesce(v_case.balance_due,0),'FM999,999,990.00')||' outstanding. '
          ||'Another voicemail will not fix this - it needs a different number, a different person, or a visit. '
          ||'Bring it to the collections meeting.',
        '/finance-collections', now(), 'collection_case','none')
      on conflict do nothing;
      v_next := new.contact_date + 7;
    end if;
  end if;

  if coalesce(r.escalates,false) then
    insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
      title, description, action_url, triggered_at, source_entity_type, escalation_status)
    values ('collections_escalation','finance','high', array['executive_director','accounting_manager'],
      'collections_escalation:'||new.id::text,
      coalesce(r.label,'Escalation')||' - '||v_who,
      coalesce(nullif(btrim(new.notes),''),'No note was left.')||' $'
        ||to_char(coalesce(v_case.balance_due,0),'FM999,999,990.00')||' outstanding.',
      '/finance-collections', now(), 'collection_effort','none')
    on conflict do nothing;
  end if;

  update collection_case set next_follow_up_date = v_next where id = new.collection_case_id;

  update collections_worklist_item set status='done', completed_at=now()
   where collection_case_id = new.collection_case_id and status='open'
     and work_date <= (now() at time zone 'America/Los_Angeles')::date;

  return new;
end
$function$;

revoke all on function public.apply_collection_effort_followup() from public, anon;

-- ---------------------------------------------------------------------------
-- 4. Data repair: open cases that still carry a stale closed_at from the bug.
-- ---------------------------------------------------------------------------
update collection_case
   set closed_at = null
 where status <> 'closed'
   and closed_at is not null
   and notes like '%Closed on a logged payment%';

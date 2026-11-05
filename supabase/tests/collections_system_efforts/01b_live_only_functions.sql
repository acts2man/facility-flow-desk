-- LIVE text (pg_get_functiondef, 2026-11-02) of three functions whose live
-- version is NOT in any committed migration (live drifted from the repo). The
-- suite installs these over the repo versions so the baseline equals live;
-- 03_live_md5.sql proves it.

CREATE OR REPLACE FUNCTION public.apply_collection_effort_followup()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int;
  v_case record; v_who text; v_batch_lane boolean;
begin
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
    update collection_case set status='closed', closed_at=now(),
      notes = coalesce(notes||' | ','')||'Closed on a logged payment, '||to_char(new.contact_date,'Mon DD YYYY')||'.'
     where id = new.collection_case_id;
    update collections_worklist_item set status='done', completed_at=now()
     where collection_case_id = new.collection_case_id and status='open';
    return new;
  end if;

  if coalesce(r.also_day_after_promise,false) then
    select min(promise_date) into v_next from promise_to_pay
     where collection_case_id = new.collection_case_id and status='pending';
    if v_next is not null then v_next := v_next - 1; end if;
  elsif r.days_until_next is not null then
    v_next := new.contact_date + r.days_until_next;
  end if;

  -- THE THREE-ATTEMPTS ESCALATION IS ABOUT NOBODY ANSWERING.
  -- It does not apply to a lane worked as a weekly batch: MasterCare is never
  -- going to "answer" a statement, and counting each report as a failed attempt
  -- would escalate every case on the third Friday. Nor does a statement itself
  -- count as an attempt anywhere — it is a document, not a call.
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
end $function$;

CREATE OR REPLACE FUNCTION public.normalize_collection_effort_values()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare n text;
begin
  n := nullif(replace(replace(lower(btrim(coalesce(NEW.contact_method,''))),' ','_'),'-','_'),'');
  NEW.contact_method := case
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
  n := nullif(replace(replace(lower(btrim(coalesce(NEW.outcome,''))),' ','_'),'-','_'),'');
  NEW.outcome := case
    when n is null then null
    -- 'statement_sent' added: the MasterCare weekly report IS the contact for
    -- that lane. Without it here the normaliser silently rewrote it to 'other',
    -- which made it indistinguishable from every other note and broke the
    -- duplicate guard that depends on reading it back.
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received',
               'disputed','refused','escalated','bad_contact','statement_sent','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    when n in ('statement','report_sent','weekly_report','statement_emailed') then 'statement_sent'
    else 'other'
  end;
  return NEW;
end $function$;

CREATE OR REPLACE FUNCTION public.payment_clears_collections_queue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_case record; v_open numeric;
begin
  if coalesce(new.is_soft_deleted,false) then return new; end if;

  -- Cascade FIRST, so the balances the queue reads are already correct.
  -- Skipped for rows that are themselves a cascade, or the split would recurse.
  if new.cascaded_from_payment_id is null then
    perform cascade_payment_to_oldest(new.id, false);
  end if;

  for v_case in
    select cc.id, cc.resident_id, cc.payer_alias_id
    from collection_case cc
    join accounting_invoice ai on ai.id = new.invoice_id
    where cc.resident_id = ai.resident_id and cc.payer_alias_id = ai.payer_alias_id
      and cc.status <> 'closed'
  loop
    select coalesce(sum(ai.balance),0) into v_open
    from accounting_invoice ai
    where ai.resident_id = v_case.resident_id and ai.payer_alias_id = v_case.payer_alias_id
      and ai.status not in ('paid','void')
      and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null;

    update collection_case set balance_due = greatest(v_open,0), last_activity_at = now()
     where id = v_case.id;

    if v_open <= 0 then
      update collection_case set status='closed', closed_at=now(), balance_due=0,
        notes = coalesce(notes||' | ','')||'Closed automatically on '
             ||to_char(new.payment_date,'Mon DD YYYY')||' - balance paid in full.'
       where id = v_case.id;
      update collection_payment_plan set status='completed', updated_at=now()
       where collection_case_id = v_case.id and status='active';
      update collections_worklist_item set status='done', completed_at=now()
       where collection_case_id = v_case.id and status='open';
    elsif exists (select 1 from collection_payment_plan
                   where collection_case_id = v_case.id and status='active')
          and collections_case_stood_down(v_case.id) then
      update collections_worklist_item set status='deferred'
       where collection_case_id = v_case.id and status='open';
    end if;
  end loop;

  return new;
end $function$;

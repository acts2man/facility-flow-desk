-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- An organisation is a payer we know is on a processing cycle: anything in
-- billing_org, or any non-private-pay track. Everyone else is a family.
create or replace function collections_payer_kind(p_case_id uuid)
returns text language sql stable security definer set search_path to 'public' as $$
  select case
    when exists (
      select 1 from collection_case cc
      join payer_alias pa on pa.id = cc.payer_alias_id
      where cc.id = p_case_id and pa.collections_track <> 'private_pay'
    ) then 'organization'
    when exists (
      select 1 from collection_case cc
      join billing_profile bp on bp.resident_id = cc.resident_id and bp.payer_alias_id = cc.payer_alias_id
      join billing_org bo on bo.domain = split_part(lower(trim(coalesce(
             nullif(trim(bp.billing_contact_email),''), bp.payer_email, ''))), '@', 2)
      where cc.id = p_case_id
    ) then 'organization'
    else 'family' end;
$$;

create or replace function apply_collection_effort_followup()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int; v_case record;
begin
  select * into v_case from collection_case where id = new.collection_case_id;
  if not found then return new; end if;

  v_kind := collections_payer_kind(new.collection_case_id);

  -- Most specific rule wins: method + payer kind, then method, then outcome.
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

  update collection_case
     set last_attempt_date = new.contact_date,
         attempt_count     = coalesce(attempt_count,0) + 1
   where id = new.collection_case_id;

  -- Payment received closes the case outright.
  if coalesce(r.closes_case,false) then
    update collection_case set status='closed', closed_at=now(),
      notes = coalesce(notes||' | ','')||'Closed on a logged payment, '||to_char(new.contact_date,'Mon DD YYYY')||'.'
     where id = new.collection_case_id;
    update collections_worklist_item set status='done', completed_at=now()
     where collection_case_id = new.collection_case_id and status='open';
    return new;
  end if;

  -- A promise is scheduled off the PROMISED date, not off today: one day before
  -- to remind, and the day after is written by resolve_promises_to_pay when it
  -- finds the promise broken.
  if coalesce(r.also_day_after_promise,false) then
    select min(promise_date) into v_next from promise_to_pay
     where collection_case_id = new.collection_case_id and status='pending';
    if v_next is not null then v_next := v_next - 1; end if;
  elsif r.days_until_next is not null then
    v_next := new.contact_date + r.days_until_next;
  end if;

  -- Three attempts and nobody has ever answered: stop the ladder. A fourth
  -- voicemail is not a plan. Per the Roles Charter this goes to the collections
  -- meeting for a human to find another angle.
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
      'Three attempts, nobody reached - '||coalesce(v_case.resident_name, v_case.payer_name, 'a case'),
      v_attempts||' attempts logged and no one has ever answered. $'
        ||to_char(coalesce(v_case.balance_due,0),'FM999,999,990.00')||' outstanding. '
        ||'Another voicemail will not fix this - it needs a different number, a different person, or a visit. '
        ||'Bring it to the collections meeting.',
      '/finance-collections', now(), 'collection_case','none')
    on conflict do nothing;
    v_next := new.contact_date + 7;
  end if;

  if coalesce(r.escalates,false) then
    insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
      title, description, action_url, triggered_at, source_entity_type, escalation_status)
    values ('collections_escalation','finance','high', array['executive_director','accounting_manager'],
      'collections_escalation:'||new.id::text,
      coalesce(r.label,'Escalation')||' - '||coalesce(v_case.resident_name, v_case.payer_name,'a case'),
      coalesce(nullif(btrim(new.notes),''),'No note was left.')||' $'
        ||to_char(coalesce(v_case.balance_due,0),'FM999,999,990.00')||' outstanding.',
      '/finance-collections', now(), 'collection_effort','none')
    on conflict do nothing;
  end if;

  update collection_case set next_follow_up_date = v_next where id = new.collection_case_id;

  -- The item is answered. It leaves today's list and returns on the follow-up date.
  update collections_worklist_item set status='done', completed_at=now()
   where collection_case_id = new.collection_case_id and status='open'
     and work_date <= (now() at time zone 'America/Los_Angeles')::date;

  return new;
end $$;

drop trigger if exists collection_effort_followup on collection_effort;
create trigger collection_effort_followup
  after insert on collection_effort
  for each row execute function apply_collection_effort_followup();

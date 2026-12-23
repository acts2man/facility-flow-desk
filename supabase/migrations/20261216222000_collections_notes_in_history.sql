-- Billing - Collections notes post to collections history (2026-12-16).
--
-- From the 2026-12-16 collections meeting (decided by Leadership): a resident
-- note saved with type "Billing - Collections" must ALSO appear in that
-- resident's collections history, credited to the person who wrote it.
--
-- What changes:
--   * collection_effort.source_note_id (new, nullable, no FK: collection_effort
--     is append-only, so an ON DELETE action could never run). One history row
--     per note (partial unique index).
--   * New outcome 'note' (CHECK + normalize trigger). A note is HISTORY, not a
--     collection attempt: collection_effort_is_attempt() returns false for it,
--     so it never counts as work in the Collector Report, My Day, the weekly
--     owner summary, Done-needs-an-attempt or the performance page, and
--     apply_collection_effort_followup() returns before touching the case
--     (no last_attempt_date, no next follow-up, no queue item closed).
--   * AFTER INSERT trigger on resident_note: a billing_collections note writes
--     one collection_effort (outcome 'note', method 'other', notes = the note,
--     performed_by = the author's name, contact_date = the Pacific day it was
--     written) on the resident's collection case: an open case first (same
--     company first, non-MasterCare first, largest balance, newest), else the
--     newest case. No case: nothing is written. A fault never stops the note
--     saving (WARNING only).
--   * Not backfilled: notes written before this change stay notes (the
--     Collections Review report already shows them).
--
-- Nothing here touches invoices, payments, billing profiles or the billing
-- engine. Every body restated below is the live body (md5 checked) plus the
-- stated change.

alter table public.collection_effort add column if not exists source_note_id uuid;

comment on column public.collection_effort.source_note_id is
  'The resident_note (Billing - Collections) this history row was written from. Set only by resident_note_to_collections_history().';

create unique index if not exists collection_effort_source_note_once
  on public.collection_effort (source_note_id) where source_note_id is not null;

alter table public.collection_effort drop constraint if exists collection_effort_outcome_check;
alter table public.collection_effort add constraint collection_effort_outcome_check
  check (outcome = any (array['no_answer','left_voicemail','spoke_to_rp','payment_promised',
    'payment_received','refused','bad_contact','disputed','escalated','statement_sent',
    'reminder_resent','note','other']));

create or replace function public.normalize_collection_effort_values()
 returns trigger
 language plpgsql
as $function$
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
    -- 'statement_sent': the MasterCare weekly report. 'reminder_resent': an invoice
    -- emailed again. 'note': a Billing - Collections note. None is a collection attempt.
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received',
               'disputed','refused','escalated','bad_contact','statement_sent','reminder_resent','note','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    when n in ('statement','report_sent','weekly_report','statement_emailed') then 'statement_sent'
    when n in ('reminder','resent','resend','invoice_resent','reminder_sent') then 'reminder_resent'
    else 'other'
  end;
  return NEW;
end $function$;

-- A collection ATTEMPT: a person-made effort. Not a resend, not the MasterCare
-- statement, not a system note, not a Billing - Collections note.
create or replace function public.collection_effort_is_attempt(p_outcome text, p_method text, p_notes text)
 returns boolean
 language sql
 immutable
 set search_path = public, pg_temp
as $$
  select not public.collection_effort_is_resend(p_outcome, p_notes)
     and coalesce(p_outcome,'') <> 'statement_sent'
     and coalesce(p_outcome,'') <> 'note'
     and coalesce(p_method,'') <> 'system';
$$;

create or replace function public.apply_collection_effort_followup()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int;
  v_case record; v_who text; v_batch_lane boolean; v_overdue numeric; v_days int;
begin
  -- A note is history, not an attempt (2026-12-16): it never moves the
  -- case's dates, counters or queue items.
  if public.collection_effort_is_resend(new.outcome, new.notes)
     or coalesce(new.outcome, '') = 'note' then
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

create or replace function public.resident_note_to_collections_history()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_case record;
  v_who text;
  v_body text := nullif(btrim(coalesce(new.body, '')), '');
begin
  if new.note_type is distinct from 'billing_collections' or new.resident_id is null
     or new.deleted_at is not null or v_body is null then
    return new;
  end if;

  begin
    select cc.id, cc.llc_id, cc.payer_alias_id into v_case
      from public.collection_case cc
      left join public.payer_alias pa on pa.id = cc.payer_alias_id
     where cc.resident_id = new.resident_id
     order by (cc.status <> 'closed') desc,
              (cc.llc_id is not distinct from new.llc_id) desc,
              (coalesce(pa.collections_track, '') <> 'mastercare') desc,
              coalesce(cc.balance_due, 0) desc,
              cc.created_at desc nulls last
     limit 1;
    if v_case.id is null then
      return new;
    end if;

    select coalesce(nullif(trim(up.display_name), ''),
                    nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                    up.email)
      into v_who
      from public.user_profile up where up.id = new.author_user_id;

    insert into public.collection_effort
      (collection_case_id, resident_id, llc_id, payer_alias_id, contact_date,
       contact_method, outcome, amount_collected, notes, performed_by, source_note_id)
    values
      (v_case.id, new.resident_id, coalesce(v_case.llc_id, new.llc_id), v_case.payer_alias_id,
       (coalesce(new.created_at, now()) at time zone 'America/Los_Angeles')::date,
       'other', 'note', 0, v_body, coalesce(v_who, 'Unattributed'), new.id)
    on conflict (source_note_id) where source_note_id is not null do nothing;
  exception when others then
    raise warning 'resident_note_to_collections_history: note % not posted to collections history: %',
      new.id, sqlerrm;
  end;
  return new;
end
$fn$;

revoke all on function public.resident_note_to_collections_history() from public, anon, authenticated;

create trigger trg_resident_note_collections_history
  after insert on public.resident_note
  for each row execute function public.resident_note_to_collections_history();

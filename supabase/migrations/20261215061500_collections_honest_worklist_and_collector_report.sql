-- Collections: honest worklist + collector report (owner request, 2026-12-15).
--
-- WHY. Recon on live (2026-12-15) found the queue could be cleared without any
-- collection attempt, in two ways:
--   1. An invoice RESEND logged an email effort, and apply_collection_effort_followup
--      treats every effort alike: it closed the day's worklist rows, moved the
--      follow-up date and counted an attempt. Only the Collections Review report
--      ignored resends (isResendEffort). Draft PR #994 tried to fix this on Nov 2 and
--      was never tested or merged; this replaces it.
--   2. The worklist's Done / Mark all done / group done / Mark done buttons closed rows
--      with a direct UPDATE and no attempt. Last 30 days: 162 of 228 account-days the
--      collector closed had no attempt logged.
--
-- WHAT CHANGES (no billing object is touched: no invoice, payment, billing profile,
-- payer alias, late fee or billing schedule).
--   a. New effort outcome 'reminder_resent'. A resend (that outcome, or a legacy
--      email whose note starts "Invoice reminder resent") is RECORDED but is not work:
--      it does not count an attempt, move a follow-up date or close a queue item.
--      MasterCare 'statement_sent' keeps its current queue behaviour (that lane is a
--      weekly batch), but gives nobody credit in any report.
--   b. A worklist item can only be closed by a signed-in person when an attempt was
--      logged on that account on or after the item's day, or through
--      collections_worklist_close() with a stated reason ("paid already", "on a plan",
--      ...). Each resident is still clicked one by one; one call to a shared contact
--      (CEPS, Kaiser) is logged per resident the call covered.
--   c. collections_worklist_item.closed_reason / closed_note record HOW each item closed.
--   d. collections_daily_review: the collector's own end-of-day review note.
--   e. get_collector_report(start, end): one read for the Collector Report screen.
--      MasterCare is reported separately and never credited.
--   f. get_collections_performance: resends and MasterCare no longer count as effort or
--      recovery for anyone.
--   g. collections_weekly_owner_summary(): one in-app alert to the owners every Friday.

-- ─────────────────────────────────────────────────────────────────────────────
-- a. 'reminder_resent' outcome
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.collection_effort drop constraint if exists collection_effort_outcome_check;
alter table public.collection_effort add constraint collection_effort_outcome_check
  check (outcome = any (array['no_answer','left_voicemail','spoke_to_rp','payment_promised',
    'payment_received','refused','bad_contact','disputed','escalated','statement_sent',
    'reminder_resent','other']));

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
    -- emailed again. Both are recorded, neither is a collection attempt.
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received',
               'disputed','refused','escalated','bad_contact','statement_sent','reminder_resent','other') then n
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

-- ONE definition of "this effort is a resend, not an attempt". Legacy resends
-- (before 'reminder_resent' existed) are recognised by the note the two reminder
-- dialogs always wrote, the same rule as isResendEffort() in collectionsReview.js.
create or replace function public.collection_effort_is_resend(p_outcome text, p_notes text)
 returns boolean
 language sql
 immutable
 set search_path = public
as $$
  select coalesce(p_outcome,'') = 'reminder_resent'
      or lower(btrim(coalesce(p_notes,''))) like 'invoice reminder resent%';
$$;

-- A collection ATTEMPT: a person-made effort. Not a resend, not the MasterCare
-- statement, not a system note.
create or replace function public.collection_effort_is_attempt(p_outcome text, p_method text, p_notes text)
 returns boolean
 language sql
 immutable
 set search_path = public
as $$
  select not public.collection_effort_is_resend(p_outcome, p_notes)
     and coalesce(p_outcome,'') <> 'statement_sent'
     and coalesce(p_method,'') <> 'system';
$$;

-- Was an attempt logged on this case on or after this day (Pacific, by when it
-- was ENTERED, so a back-dated contact date cannot satisfy a later item)?
create or replace function public.collections_case_attempted_since(p_case_id uuid, p_day date)
 returns boolean
 language sql
 stable
 security definer
 set search_path = public
as $$
  select exists (
    select 1 from public.collection_effort e
    where e.collection_case_id = p_case_id
      and (e.created_at at time zone 'America/Los_Angeles')::date >= p_day
      and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes));
$$;
revoke all on function public.collections_case_attempted_since(uuid, date) from public, anon;
grant execute on function public.collections_case_attempted_since(uuid, date) to authenticated, service_role;

-- log_collection_effort: live body, plus 'reminder_resent' in the outcome mapping
-- and a resend no longer bumps the attempt count, last attempt or follow-up date.
create or replace function public.log_collection_effort(p_collection_case_id uuid, p_contact_method text DEFAULT NULL::text, p_outcome text DEFAULT NULL::text, p_amount_collected numeric DEFAULT 0, p_promised_amount numeric DEFAULT NULL::numeric, p_follow_up_date date DEFAULT NULL::date, p_contact_name text DEFAULT NULL::text, p_performed_by text DEFAULT NULL::text, p_invoice_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_contact_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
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

  update collection_case set
    attempt_count       = attempt_count + 1,
    last_attempt_date   = v_date,
    last_attempt_method = case when v_method in ('phone','text','email','in_person','mail','other')
                               then v_method else last_attempt_method end,
    last_activity_at    = now(),
    next_follow_up_date = coalesce(p_follow_up_date, next_follow_up_date),
    status              = v_new_status
  where id = p_collection_case_id;

  return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
    'case_id',p_collection_case_id,'new_status',v_new_status,
    'payer_attributed',v_payer,'attempt_count',cc.attempt_count+1);
end $function$;

-- apply_collection_effort_followup: live body with ONE addition at the top: a
-- resend changes nothing (no last attempt, no follow-up date, no alert, and it
-- does not close the queue item).
create or replace function public.apply_collection_effort_followup()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int;
  v_case record; v_who text; v_batch_lane boolean;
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

-- ─────────────────────────────────────────────────────────────────────────────
-- b + c. How each worklist item closed, and a closed item needs an attempt.
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.collections_worklist_item
  add column if not exists closed_reason text,
  add column if not exists closed_note text;

alter table public.collections_worklist_item drop constraint if exists cwi_closed_reason_check;
alter table public.collections_worklist_item add constraint cwi_closed_reason_check
  check (closed_reason is null or closed_reason in (
    'worked',             -- a person closed it after logging an attempt
    'effort',             -- closed by the system the moment an attempt was logged
    'skip_paid',          -- the collector: paid already
    'skip_plan',          -- the collector: on a promise or payment plan
    'skip_hold',          -- the collector: disputed / on hold / being corrected
    'skip_other_person',  -- the collector: someone else is handling it
    'skip_other',         -- the collector: other, with a note
    'batch',              -- a batch action or a MasterCare / remittance row
    'system'));           -- closed by the system (payment, carry-forward)

-- The reasons a collector may pick when nothing was done. Kept in ONE place;
-- src/lib/collectorReport.js mirrors it (drift test).
create or replace function public.collections_skip_reasons()
 returns text[]
 language sql
 immutable
 set search_path = public
as $$ select array['skip_paid','skip_plan','skip_hold','skip_other_person','skip_other']::text[] $$;

-- May this login work the collections queue? Same predicate as the cwi_write policy.
create or replace function public.can_work_collections_queue()
 returns boolean
 language sql
 stable
 security definer
 set search_path = public
as $$
  select coalesce(public.has_finance_access(), false)
      or coalesce(public._has_functional_role(array['executive_director','app_manager','accounting_manager']), false);
$$;
revoke all on function public.can_work_collections_queue() from public, anon;
grant execute on function public.can_work_collections_queue() to authenticated, service_role;

-- SECURITY INVOKER on purpose: the guard must see who is really writing
-- (current_user). Inside a definer function current_user is always the owner.
create or replace function public.collections_worklist_close_guard()
 returns trigger
 language plpgsql
 security invoker
 set search_path = public
as $function$
declare
  v_is_batch boolean;
begin
  v_is_batch := new.collection_case_id is null and new.invoice_id is null
             or coalesce(new.section,'') in ('mastercare','remittance');

  -- System writers (SECURITY DEFINER functions, pg_cron, service role) run as
  -- their owner, never as 'authenticated'. They keep working exactly as before;
  -- the guard only labels how the row closed.
  if current_user <> 'authenticated' then
    if new.status = 'done' and coalesce(old.status,'') <> 'done' and new.closed_reason is null then
      new.closed_reason := case
        when v_is_batch then 'batch'
        when new.collection_case_id is not null
             and public.collections_case_attempted_since(new.collection_case_id, new.work_date) then 'effort'
        else 'system' end;
    elsif new.status <> 'done' and coalesce(old.status,'') = 'done' then
      new.closed_reason := null;
      new.closed_note := null;
    end if;
    return new;
  end if;

  -- A signed-in person, writing the table directly (the screen's reopen, or an
  -- old browser tab's Done). They never choose the label themselves.
  if new.status = 'done' and coalesce(old.status,'') <> 'done' then
    if v_is_batch then
      new.closed_reason := 'batch';
    elsif new.collection_case_id is not null
          and public.collections_case_attempted_since(new.collection_case_id, new.work_date) then
      new.closed_reason := 'worked';
    else
      raise exception 'Log what you did on this account first, or close it with a reason.'
        using errcode = '42501', hint = 'needs_attempt';
    end if;
    new.closed_note := null;
  elsif new.status <> 'done' and coalesce(old.status,'') = 'done' then
    new.closed_reason := null;
    new.closed_note := null;
    new.completed_at := null;
    new.completed_by := null;
  else
    new.closed_reason := old.closed_reason;
    new.closed_note := old.closed_note;
  end if;
  return new;
end $function$;
revoke all on function public.collections_worklist_close_guard() from public, anon;

drop trigger if exists collections_worklist_close_guard on public.collections_worklist_item;
create trigger collections_worklist_close_guard
  before update on public.collections_worklist_item
  for each row execute function public.collections_worklist_close_guard();

-- The screen's one way to close items.
--   p_reason null  -> closes every item that already has an attempt (or is a batch
--                     row); returns the rest as needs_attempt, untouched.
--   p_reason set   -> closes the rest with that reason. 'skip_other' needs a note.
create or replace function public.collections_worklist_close(p_row_ids uuid[], p_reason text default null, p_note text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public
as $function$
declare
  r record;
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note,'')),'');
  v_worked int := 0; v_skipped int := 0;
  v_needs uuid[] := '{}';
begin
  if v_uid is null or not public.can_work_collections_queue() then
    raise exception 'Not allowed to work the collections queue.' using errcode = '42501';
  end if;
  if p_reason is not null and not (p_reason = any (public.collections_skip_reasons())) then
    raise exception 'Unknown reason %.', p_reason using errcode = '22023';
  end if;
  if p_reason = 'skip_other' and (v_note is null or length(v_note) < 5) then
    raise exception 'Say in a few words why nothing was needed.' using errcode = '22023';
  end if;
  if coalesce(array_length(p_row_ids,1),0) > 1000 then
    raise exception 'Too many items at once.' using errcode = '22023';
  end if;

  for r in
    select w.* from public.collections_worklist_item w
    where w.id = any (coalesce(p_row_ids,'{}')) and w.status = 'open'
    for update
  loop
    if (r.collection_case_id is null and r.invoice_id is null)
       or coalesce(r.section,'') in ('mastercare','remittance') then
      update public.collections_worklist_item set status='done', completed_at=now(),
        completed_by=v_uid, closed_reason='batch', closed_note=null where id = r.id;
      v_worked := v_worked + 1;
    elsif r.collection_case_id is not null
          and public.collections_case_attempted_since(r.collection_case_id, r.work_date) then
      update public.collections_worklist_item set status='done', completed_at=now(),
        completed_by=v_uid, closed_reason='worked', closed_note=null where id = r.id;
      v_worked := v_worked + 1;
    elsif p_reason is not null then
      update public.collections_worklist_item set status='done', completed_at=now(),
        completed_by=v_uid, closed_reason=p_reason, closed_note=v_note where id = r.id;
      v_skipped := v_skipped + 1;
    else
      v_needs := v_needs || r.id;
    end if;
  end loop;

  return jsonb_build_object('closed_worked', v_worked, 'closed_with_reason', v_skipped,
                            'needs_attempt', to_jsonb(v_needs));
end $function$;
revoke all on function public.collections_worklist_close(uuid[], text, text) from public, anon;
grant execute on function public.collections_worklist_close(uuid[], text, text) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- d. The collector's end-of-day review
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.collections_daily_review (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profile(id),
  review_date date not null,
  note text,
  attempts_count int not null default 0,
  reviewed_at timestamptz not null default now(),
  constraint collections_daily_review_once unique (user_id, review_date),
  constraint collections_daily_review_note_len check (note is null or length(note) <= 2000)
);
alter table public.collections_daily_review enable row level security;
revoke all on public.collections_daily_review from public, anon;
revoke truncate, references, trigger, insert, update, delete on public.collections_daily_review from authenticated;
grant select on public.collections_daily_review to authenticated;
drop policy if exists collections_daily_review_select on public.collections_daily_review;
create policy collections_daily_review_select on public.collections_daily_review
  for select to authenticated using ((select public.can_work_collections_queue()));

create or replace function public.collections_daily_review_save(p_date date default null, p_note text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public
as $function$
declare
  v_uid uuid := auth.uid();
  v_date date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_name text;
  v_attempts int;
  v_id uuid;
begin
  if v_uid is null or not public.can_work_collections_queue() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if v_date > v_today or v_date < v_today - 7 then
    raise exception 'A day review can be saved for the last 7 days only.' using errcode = '22023';
  end if;
  select coalesce(nullif(trim(up.display_name),''),
                  nullif(trim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''), up.email)
    into v_name from public.user_profile up where up.id = v_uid;
  select count(*) into v_attempts from public.collection_effort e
   where e.contact_date = v_date and e.performed_by = v_name
     and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes);
  insert into public.collections_daily_review (user_id, review_date, note, attempts_count)
  values (v_uid, v_date, nullif(btrim(coalesce(p_note,'')),''), v_attempts)
  on conflict (user_id, review_date) do update
    set note = coalesce(excluded.note, collections_daily_review.note),
        attempts_count = excluded.attempts_count, reviewed_at = now()
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'attempts', v_attempts);
end $function$;
revoke all on function public.collections_daily_review_save(date, text) from public, anon;
grant execute on function public.collections_daily_review_save(date, text) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- e. Collector report
-- ─────────────────────────────────────────────────────────────────────────────
-- Past-due balance as it stood at the end of a day, rebuilt from invoices and
-- dated payments. Credits and write-offs carry no date, so they are subtracted
-- in full (the figure is marked approximate on screen). p_mastercare picks the lane.
create or replace function public._collections_past_due_asof(p_day date, p_mastercare boolean)
 returns numeric
 language sql
 stable
 security definer
 set search_path = public
as $$
  select coalesce(sum(greatest(
           i.total
           - coalesce((select sum(p.amount) from public.accounting_payment p
                        where p.invoice_id = i.id and not coalesce(p.is_soft_deleted,false)
                          and coalesce(p.status,'') not in ('reversed','void','voided')
                          and p.payment_date <= p_day),0)
           - coalesce(i.credits_applied,0) - coalesce(i.write_offs_applied,0), 0)), 0)
  from public.accounting_invoice i
  left join public.payer_alias pa on pa.id = i.payer_alias_id
  where not coalesce(i.is_soft_deleted,false)
    and coalesce(i.status,'') not in ('void','voided','draft','credit_memo','write_off')
    and coalesce(i.invoice_type,'') <> 'credit_memo'
    and i.voided_at is null
    and i.date <= p_day
    and i.due_date < p_day
    and (coalesce(pa.collections_track,'') = 'mastercare') = p_mastercare;
$$;
revoke all on function public._collections_past_due_asof(date, boolean) from public, anon, authenticated;

create or replace function public._collector_report(p_start date, p_end date)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path = public
as $function$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_end date := least(p_end, v_today);
  v_result jsonb;
begin
  with
  mc_case as (
    select cc.id from collection_case cc join payer_alias pa on pa.id = cc.payer_alias_id
    where pa.collections_track = 'mastercare'
  ),
  eff as (
    select e.*, (e.collection_case_id in (select id from mc_case)) as is_mc,
           public.collection_effort_is_resend(e.outcome, e.notes) as is_resend,
           public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes) as is_attempt
    from collection_effort e
    where e.contact_date between p_start and v_end
  ),
  att as (select * from eff where is_attempt and not is_mc),
  items as (
    select w.*, (w.collection_case_id in (select id from mc_case) or w.section = 'mastercare') as is_mc,
           (w.collection_case_id is null and w.invoice_id is null) as is_batch,
           case
             when w.status = 'deferred' then 'deferred'
             when w.status = 'open' then 'open'
             when w.closed_reason in ('worked','effort') then 'worked'
             when w.closed_reason like 'skip_%' then 'skipped'
             when w.closed_reason in ('batch') then 'batch'
             when w.closed_reason = 'system' then 'system'
             -- before closed_reason existed: carried forward = same instant as a later copy
             when exists (select 1 from collections_worklist_item w2
                          where w2.collection_case_id = w.collection_case_id
                            and w2.work_date > w.work_date and w2.created_at = w.completed_at) then 'carried'
             when w.collection_case_id is not null
                  and exists (select 1 from collection_effort e
                              where e.collection_case_id = w.collection_case_id
                                and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes)
                                and e.contact_date between w.work_date - 1
                                    and coalesce((w.completed_at at time zone 'America/Los_Angeles')::date, w.work_date)) then 'worked'
             when w.completed_by is not null then 'no_attempt'
             else 'system'
           end as how
    from collections_worklist_item w
    where w.work_date between p_start and v_end
  ),
  items_nc as (select * from items where not is_mc and not is_batch),
  days as (select d::date as d from generate_series(p_start, v_end, interval '1 day') d
           where extract(isodow from d) < 6
              or exists (select 1 from att where att.contact_date = d::date)),
  daily as (
    select dd.d,
      (select count(distinct collection_case_id) from items_nc i where i.work_date = dd.d and i.how <> 'deferred') as due,
      (select count(distinct collection_case_id) from items_nc i where i.work_date = dd.d and i.how = 'worked') as worked,
      (select count(distinct collection_case_id) from items_nc i where i.work_date = dd.d and i.how = 'skipped') as skipped,
      (select count(distinct collection_case_id) from items_nc i where i.work_date = dd.d and i.how = 'no_attempt') as closed_no_attempt,
      (select count(distinct collection_case_id) from items_nc i where i.work_date = dd.d and i.how in ('open','carried')) as not_worked,
      (select count(distinct collection_case_id) from items_nc i where i.work_date = dd.d and i.how = 'system') as closed_by_system,
      (select count(*) from att where att.contact_date = dd.d) as attempts,
      (select count(*) from att where att.contact_date = dd.d and att.contact_method = 'phone') as calls,
      (select count(*) from att where att.contact_date = dd.d and att.contact_method in ('email','text','mail')) as written,
      (select count(*) from att where att.contact_date = dd.d and att.outcome in ('spoke_to_rp','payment_promised','payment_received','disputed','refused')) as reached,
      (select count(*) from att where att.contact_date = dd.d and att.outcome = 'payment_promised') as promises,
      (select count(distinct collection_case_id) from att where att.contact_date = dd.d) as accounts,
      (select count(*) from eff where eff.contact_date = dd.d and eff.is_resend and not eff.is_mc) as resends,
      (select string_agg(r.note, ' | ') from collections_daily_review r where r.review_date = dd.d and r.note is not null) as review_note,
      (select count(*) > 0 from collections_daily_review r where r.review_date = dd.d) as reviewed
    from days dd
  ),
  people as (
    select coalesce(nullif(trim(performed_by),''),'Unattributed') as person, count(*) as attempts,
           count(distinct collection_case_id) as accounts,
           count(*) filter (where contact_method = 'phone') as calls,
           count(*) filter (where outcome = 'payment_promised') as promises
    from att group by 1
  ),
  -- Money in: non-MasterCare payments in the window, and the part of it that came
  -- in within 30 days after an attempt on that resident's account.
  pay as (
    select p.id, p.amount, p.payment_date, p.resident_id, i.due_date,
           exists (select 1 from collection_effort e join collection_case cc on cc.id = e.collection_case_id
                   where cc.resident_id = p.resident_id
                     and cc.id not in (select id from mc_case)
                     and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes)
                     and coalesce(e.outcome,'') <> 'payment_received'
                     and e.contact_date between p.payment_date - 30 and p.payment_date) as after_attempt,
           (coalesce(pa.collections_track,'') = 'mastercare') as is_mc
    from accounting_payment p
    join accounting_invoice i on i.id = p.invoice_id
    left join payer_alias pa on pa.id = i.payer_alias_id
    where not coalesce(p.is_soft_deleted,false)
      and coalesce(p.status,'') not in ('reversed','void','voided')
      and p.cascaded_from_payment_id is null
      and p.payment_date between p_start and v_end
  ),
  accts as (
    select att.collection_case_id, max(att.contact_date) as last_contact
    from att group by 1
  ),
  effort_rows as (
    select e.id, e.contact_date, e.contact_method, e.outcome, e.notes, e.performed_by,
           e.promised_amount, e.amount_collected, e.contact_name, e.collection_case_id,
           e.is_resend, e.created_at,
           nullif(btrim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'') as resident_name,
           coalesce(cc.payer_name, pa.alias) as payer_name,
           cc.balance_due
    from eff e
    join collection_case cc on cc.id = e.collection_case_id
    left join resident r on r.id = cc.resident_id
    left join payer_alias pa on pa.id = cc.payer_alias_id
    where not e.is_mc and (e.is_attempt or e.is_resend)
  ),
  skip_rows as (
    select i.work_date, i.closed_reason, i.closed_note, i.amount, i.collection_case_id,
           nullif(btrim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'') as resident_name,
           coalesce(cc.payer_name, pa.alias) as payer_name
    from items_nc i
    left join collection_case cc on cc.id = i.collection_case_id
    left join resident r on r.id = cc.resident_id
    left join payer_alias pa on pa.id = cc.payer_alias_id
    where i.how in ('skipped','no_attempt')
  )
  select jsonb_build_object(
    'start', p_start, 'end', v_end, 'today', v_today,
    'totals', jsonb_build_object(
      'workdays', (select count(*) from days where extract(isodow from d) < 6),
      'days_with_attempts', (select count(distinct contact_date) from att),
      'attempts', (select count(*) from att),
      'calls', (select count(*) from att where contact_method = 'phone'),
      'written', (select count(*) from att where contact_method in ('email','text','mail')),
      'reached', (select count(*) from att where outcome in ('spoke_to_rp','payment_promised','payment_received','disputed','refused')),
      'promises', (select count(*) from att where outcome = 'payment_promised'),
      'accounts', (select count(distinct collection_case_id) from att),
      'resends', (select count(*) from eff where is_resend and not is_mc),
      'items_due', (select coalesce(sum(due),0) from daily),
      'items_worked', (select coalesce(sum(worked),0) from daily),
      'items_skipped', (select coalesce(sum(skipped),0) from daily),
      'items_closed_no_attempt', (select coalesce(sum(closed_no_attempt),0) from daily),
      'items_not_worked', (select coalesce(sum(not_worked),0) from daily),
      'items_closed_by_system', (select coalesce(sum(closed_by_system),0) from daily),
      'days_reviewed', (select count(*) from daily where reviewed)
    ),
    'results', jsonb_build_object(
      'past_due_start', public._collections_past_due_asof(p_start - 1, false),
      'past_due_end', public._collections_past_due_asof(v_end, false),
      'collected', coalesce((select sum(amount) from pay where not is_mc),0),
      'collected_past_due', coalesce((select sum(amount) from pay where not is_mc and due_date < payment_date),0),
      'collected_after_attempt', coalesce((select sum(amount) from pay where not is_mc and due_date < payment_date and after_attempt),0),
      'residents_paid_after_attempt', (select count(distinct resident_id) from pay where not is_mc and due_date < payment_date and after_attempt),
      'approximate', true
    ),
    'mastercare', jsonb_build_object(
      'statements_sent', (select count(*) from eff where is_mc and outcome = 'statement_sent'),
      'other_efforts', (select count(*) from eff where is_mc and is_attempt),
      'past_due_start', public._collections_past_due_asof(p_start - 1, true),
      'past_due_end', public._collections_past_due_asof(v_end, true),
      'collected', coalesce((select sum(amount) from pay where is_mc),0)
    ),
    'daily', coalesce((select jsonb_agg(to_jsonb(daily) order by d) from daily), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(to_jsonb(people) order by attempts desc) from people), '[]'::jsonb),
    'efforts', coalesce((select jsonb_agg(to_jsonb(effort_rows) order by resident_name nulls last, contact_date, created_at) from effort_rows), '[]'::jsonb),
    'closed_without_attempt', coalesce((select jsonb_agg(to_jsonb(skip_rows) order by work_date, resident_name) from skip_rows), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $function$;
revoke all on function public._collector_report(date, date) from public, anon, authenticated;

create or replace function public.get_collector_report(p_start date, p_end date)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path = public
as $function$
begin
  if auth.uid() is null or not public.can_work_collections_queue() then
    raise exception 'Not allowed to read the collector report.' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 186 then
    raise exception 'Pick a range of up to six months.' using errcode = '22023';
  end if;
  return public._collector_report(p_start, p_end);
end $function$;
revoke all on function public.get_collector_report(date, date) from public, anon;
grant execute on function public.get_collector_report(date, date) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- f. Performance tab: no credit for resends or MasterCare
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.get_collections_performance(p_start date, p_end date, p_llc text DEFAULT NULL::text)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare v_window int; v_result jsonb;
begin
  select coalesce(nullif(value,'')::int, 21) into v_window
    from app_config where key = 'collections_attribution_days';
  if v_window is null then v_window := 21; end if;

  with case_scope as (
    select cc.*, (pa.collections_track = 'mastercare') as is_mc
    from collection_case cc left join payer_alias pa on pa.id = cc.payer_alias_id
    where (p_llc is null or cc.llc_id = p_llc)
  ),
  -- RECOVERED = money somebody actually went and got: the invoice was past due +
  -- grace when paid, and a real attempt (not a statement, not a resend) was logged
  -- in the N days before. MasterCare is never counted (it pays on its own timeline).
  recovered as (
    select distinct p.id, p.payment_date, p.amount
    from accounting_payment p
    join accounting_invoice ai on ai.id = p.invoice_id
    join case_scope cc on cc.resident_id = ai.resident_id and cc.payer_alias_id = ai.payer_alias_id
                      and not coalesce(cc.is_mc,false)
    join collection_effort e on e.collection_case_id = cc.id
      and e.contact_date <= p.payment_date
      and e.contact_date >= p.payment_date - v_window
      and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes)
    join payer_alias pa on pa.id = ai.payer_alias_id
    left join billing_profile bp on bp.id = ai.billing_profile_id
    where coalesce(p.is_soft_deleted,false) = false
      and p.payment_date between p_start and p_end
      and ai.due_date is not null
      and p.payment_date > ai.due_date + coalesce(bp.grace_period_days, pa.grace_period_days, 5)
  ),
  all_efforts as (
    select ce.*, cc.is_mc from collection_effort ce
    join case_scope cc on cc.id = ce.collection_case_id
    where ce.contact_date between p_start and p_end
  ),
  -- Credit: person-made attempts on non-MasterCare accounts only.
  efforts as (
    select * from all_efforts
    where not coalesce(is_mc,false)
      and public.collection_effort_is_attempt(outcome, contact_method, notes)
  ),
  weekly as (select to_char(date_trunc('week', payment_date),'YYYY-MM-DD') as wk, sum(amount) as amt
             from recovered group by 1),
  outc as (select coalesce(outcome,'unrecorded') as oc, count(*) as n from efforts group by 1),
  lb as (
    select coalesce(nullif(trim(e.performed_by),''),'Unattributed') as person,
           count(*) filter (where not coalesce(e.is_mc,false)
                              and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes))::int as efforts_n,
           count(distinct e.collection_case_id) filter (where not coalesce(e.is_mc,false)
                              and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes))::int as cases_n,
           count(*) filter (where not coalesce(e.is_mc,false) and e.contact_method='phone'
                              and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes))::int as calls_n,
           count(*) filter (where not coalesce(e.is_mc,false) and e.contact_method='email'
                              and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes))::int as emails_n,
           count(*) filter (where e.outcome='statement_sent')::int as statements_n,
           count(*) filter (where public.collection_effort_is_resend(e.outcome, e.notes))::int as resends_n,
           count(*) filter (where not coalesce(e.is_mc,false) and e.outcome='payment_promised')::int as promises_n
    from all_efforts e group by 1
  ),
  pc as (
    select cad.label as track_label, count(*)::int as n, sum(cc.balance_due) as bal
    from case_scope cc
    join payer_alias pa on pa.id = cc.payer_alias_id
    join collections_cadence cad on cad.track = pa.collections_track
    where cc.status <> 'closed' and cc.oldest_due_date is not null
      and (current_date - cc.oldest_due_date) >= cad.contact_floor_days
      and (cc.last_attempt_date is null
           or (current_date - cc.last_attempt_date) > coalesce(cad.repeat_interval_days,14))
      and not collections_case_stood_down(cc.id)
    group by 1
  ),
  aging as (
    select coalesce(aging_bucket,'unknown') as bucket, count(*)::int as n, sum(balance_due) as bal
    from case_scope where status<>'closed' group by 1
  ),
  prom as (
    select count(*) filter (where status='kept')::int as kept,
           count(*) filter (where status='kept_late')::int as kept_late,
           count(*) filter (where status='partial')::int as partial,
           count(*) filter (where status='broken')::int as broken,
           count(*) filter (where status='pending')::int as pending,
           coalesce(sum(amount) filter (where status='broken'),0) as broken_amount,
           coalesce(sum(amount) filter (where status='pending'),0) as pending_amount
    from promise_to_pay
    where coalesce(created_by,'') <> 'mastercare_remittance_import'
      and status <> 'recorded' and (p_llc is null or llc_id = p_llc)
  )
  select jsonb_build_object(
    'attribution_days',    v_window,
    'total_recovered',     coalesce((select sum(amount) from recovered),0),
    'recovered_count',     (select count(*) from recovered),
    'active_cases',        (select count(*) from case_scope where status='active'),
    'closed_cases',        (select count(*) from case_scope where status='closed'),
    'outstanding_balance', coalesce((select sum(balance_due) from case_scope
                                     where status<>'closed' and coalesce(aging_bucket,'')<>'current'),0),
    'not_yet_due_balance', coalesce((select sum(balance_due) from case_scope
                                     where status<>'closed' and aging_bucket='current'),0),
    'not_yet_due_cases',   (select count(*) from case_scope where status<>'closed' and aging_bucket='current'),
    'total_efforts',       (select count(*) from efforts),
    'cases_touched',       (select count(distinct collection_case_id) from efforts),
    'weekly_recovery', coalesce((select jsonb_agg(jsonb_build_object('week',wk,'amount',amt) order by wk) from weekly),'[]'::jsonb),
    'outcomes',        coalesce((select jsonb_agg(jsonb_build_object('outcome',oc,'count',n) order by n desc) from outc),'[]'::jsonb),
    'aging',           coalesce((select jsonb_agg(jsonb_build_object('bucket',bucket,'cases',n,'balance',bal)) from aging),'[]'::jsonb),
    'leaderboard',     coalesce((select jsonb_agg(jsonb_build_object(
                          'person',person,'efforts',efforts_n,'cases_touched',cases_n,
                          'calls',calls_n,'emails',emails_n,'statements',statements_n,
                          'resends',resends_n,'promises',promises_n)
                          order by efforts_n desc) from lb),'[]'::jsonb),
    'past_cadence',    coalesce((select jsonb_agg(jsonb_build_object(
                          'track',track_label,'cases',n,'balance',bal) order by bal desc) from pc),'[]'::jsonb),
    'promises', (select jsonb_build_object(
                   'kept',kept,'kept_late',kept_late,'partial',partial,'broken',broken,'pending',pending,
                   'broken_amount',broken_amount,'pending_amount',pending_amount,
                   'keep_rate', case when (kept+kept_late+partial+broken)=0 then null
                                else round(100.0*(kept+kept_late)/(kept+kept_late+partial+broken),1) end)
                 from prom)
  ) into v_result;

  return v_result;
end $function$;
revoke all on function public.get_collections_performance(date, date, text) from public, anon;
grant execute on function public.get_collections_performance(date, date, text) to authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- g. Friday owner summary (in-app alert, one per week)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.collections_weekly_owner_summary(p_dry_run boolean default true, p_week_end date default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path = public
as $function$
declare
  v_end date := coalesce(p_week_end, (now() at time zone 'America/Los_Angeles')::date);
  v_start date := v_end - ((extract(isodow from v_end)::int + 6) % 7); -- that week's Monday
  v_rep jsonb; v_t jsonb; v_r jsonb;
  v_key text; v_title text; v_desc text;
  money text;
begin
  v_rep := public._collector_report(v_start, v_end);
  v_t := v_rep->'totals'; v_r := v_rep->'results';
  v_key := 'collections_weekly_summary:' || v_start::text;
  v_title := 'Collections week of ' || to_char(v_start,'Mon DD') || ': '
             || (v_t->>'attempts') || ' attempts on ' || (v_t->>'accounts') || ' accounts';
  v_desc := (v_t->>'attempts') || ' collection attempts (' || (v_t->>'calls') || ' calls), '
         || (v_t->>'promises') || ' promises to pay, on ' || (v_t->>'days_with_attempts') || ' of '
         || (v_t->>'workdays') || ' workdays. Queue: ' || (v_t->>'items_worked') || ' of '
         || (v_t->>'items_due') || ' items worked, ' || (v_t->>'items_skipped') || ' closed with a reason, '
         || (v_t->>'items_not_worked') || ' not worked. Collected $'
         || to_char((v_r->>'collected')::numeric,'FM999,999,990') || ' (non-MasterCare), $'
         || to_char((v_r->>'collected_after_attempt')::numeric,'FM999,999,990')
         || ' of it after an attempt. Past due $'
         || to_char((v_r->>'past_due_start')::numeric,'FM999,999,990') || ' -> $'
         || to_char((v_r->>'past_due_end')::numeric,'FM999,999,990') || '. MasterCare is reported separately.';

  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'context_key', v_key, 'title', v_title, 'description', v_desc);
  end if;
  if exists (select 1 from system_alert where context_key = v_key) then
    return jsonb_build_object('dry_run', false, 'created', false, 'reason', 'already sent for this week');
  end if;

  insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, triggered_at, source_entity_type, escalation_status)
  values ('collections_weekly_summary', 'finance', 'low', array['executive_director','app_manager'],
    v_key, v_title, v_desc,
    '/collector-report?start=' || v_start::text || '&end=' || v_end::text,
    now(), 'collections_report', 'none');
  return jsonb_build_object('dry_run', false, 'created', true, 'context_key', v_key);
end $function$;
revoke all on function public.collections_weekly_owner_summary(boolean, date) from public, anon, authenticated;

-- Fridays 23:30 UTC = 3:30pm PST / 4:30pm PDT.
select cron.schedule('collections-weekly-owner-summary', '30 23 * * 5',
  $$select public.collections_weekly_owner_summary(false)$$);

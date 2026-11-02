-- Live scenario dry run (test 2): the full migration + a resend, a call, a payment and the
-- carry-forward on real cases, inside BEGIN ... ROLLBACK. Contains DDL, so the Supabase MCP
-- asks for confirmation. Nothing persists.
begin;
set local lock_timeout = '5s';
-- Collections: tell system-generated efforts and system closures apart from
-- work a person did.
--
-- WHY
--   1. carry_forward_collections_worklist() (cron 14:44 UTC) marks every
--      unworked item 'done' when it copies it to the next day. 104 of the 111
--      'done' items with no completed_by on Oct 17-31 were this. A carried row
--      and a worked row looked the same.
--   2. apply_collection_effort_followup() (AFTER INSERT on collection_effort)
--      set collection_case.last_attempt_date and closed open worklist items for
--      EVERY effort, including an invoice-reminder resend; log_collection_effort()
--      added to attempt_count for it, and attempt_count drives the "three
--      attempts, nobody reached" alert. build_collections_worklist()'s "repeat"
--      rule only reads last_attempt_date, so a resend kept a private-pay case
--      off the list for 14 days as if somebody had called.
--
-- WHAT CHANGES
--   A. collections_worklist_item.closed_reason (new, nullable):
--        worked          a person marked it done (the screen), stamped by trigger
--        effort_trigger  a logged contact closed it
--        payment         a payment closed it (payment_clears_collections_queue)
--        carried_forward the daily carry-forward rolled it to the next day
--        plan_deferred   stood down because the case is on a current plan
--      Historical rows are NOT updated. collections_worklist_item_closed_reason()
--      classifies them at read time (see its comment).
--   B. A "system-generated" effort is classified at READ time by
--      collection_effort_is_system(); no collection_effort row is updated (the
--      table stays append-only, its guards untouched). For a NON-MasterCare case
--      a system effort no longer: sets last_attempt_date / last_attempt_method,
--      adds to attempt_count, closes open worklist items, moves
--      next_follow_up_date, or counts toward the three-attempts alert.
--      build_collections_worklist()'s repeat rule reads the last date a PERSON
--      contacted a non-MasterCare case (collections_case_last_worked_date()).
--      New outcome value 'reminder_resent', written by SendReminderDialog and
--      SendGroupReminderDialog.
--   C. MasterCare (payer_alias.collections_track = 'mastercare') takes the
--      exact code path it took before in every function touched here. The
--      weekly report trigger (log_mastercare_report_as_efforts) is not changed.
--   D. get_collections_performance(): the leaderboard shows the MasterCare
--      weekly report rows (outcome 'statement_sent') under "System" instead of
--      the sender's name. Nothing else in that function changes.
--
-- NOT CHANGED: log_collection_effort's signature (same 12 args, CREATE OR
-- REPLACE), the collection_effort no-update / no-delete guards, worklist status
-- values ('open','done','deferred'), log_mastercare_report_as_efforts(),
-- get_collections_worklist_groups(), notify_collections_worklist(), cron jobs.

-- ── A1. closed_reason column + its allowed values ───────────────────────────
alter table public.collections_worklist_item
  add column if not exists closed_reason text;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'cwi_closed_reason_check'
                    and conrelid = 'public.collections_worklist_item'::regclass) then
    alter table public.collections_worklist_item
      add constraint cwi_closed_reason_check check (
        closed_reason is null or closed_reason in
          ('worked','effort_trigger','payment','carried_forward','plan_deferred'));
  end if;
end $$;

comment on column public.collections_worklist_item.closed_reason is
  'Why the row left the open list: worked (a person), effort_trigger (a logged contact), payment, carried_forward (daily carry-forward), plan_deferred. NULL on rows closed before 2026-11 (see collections_worklist_item_closed_reason()) and on open rows.';

-- A2. A row a person ticks done on the screen arrives with no closed_reason;
-- every server-side closer below sets its own. Reopening clears it.
create or replace function public.stamp_collections_worklist_closed_reason()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if new.status = 'open' then
    new.closed_reason := null;
  elsif new.status = 'done' and new.closed_reason is null then
    new.closed_reason := 'worked';
  end if;
  return new;
end $function$;

create or replace trigger trg_cwi_stamp_closed_reason
  before update of status on public.collections_worklist_item
  for each row execute function public.stamp_collections_worklist_closed_reason();

-- A3. Read-time classification, for rows closed before closed_reason existed.
-- A carry-forward run closes yesterday's row and inserts its successor in one
-- transaction, so the closed row's completed_at (now()) equals the created_at
-- of a row written for a LATER work_date. No other writer closes a row and
-- inserts a later-dated row in the same transaction. Oct 17-31: 104 of 111
-- null-completed_by 'done' rows match.
create or replace function public.collections_worklist_item_closed_reason(w public.collections_worklist_item)
returns text
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case
    when w.closed_reason is not null then w.closed_reason
    when w.status <> 'done' then null
    when exists (select 1 from collections_worklist_item s
                  where s.created_at = w.completed_at and s.work_date > w.work_date)
      then 'carried_forward'
    when w.completed_by is not null then 'worked'
    else 'effort_or_payment'   -- legacy: a contact or a payment closed it; not told apart
  end
$function$;

-- ── B1. The new outcome value ───────────────────────────────────────────────
alter table public.collection_effort drop constraint if exists collection_effort_outcome_check;
alter table public.collection_effort add constraint collection_effort_outcome_check
  check (outcome = any (array['no_answer','left_voicemail','spoke_to_rp','payment_promised',
    'payment_received','refused','bad_contact','disputed','escalated','statement_sent',
    'reminder_resent','other']));

-- Live text + 'reminder_resent' (and two aliases). Everything else verbatim.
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
    -- 'statement_sent' added: the MasterCare weekly report IS the contact for
    -- that lane. Without it here the normaliser silently rewrote it to 'other',
    -- which made it indistinguishable from every other note and broke the
    -- duplicate guard that depends on reading it back.
    -- 'reminder_resent': an invoice reminder resent from the collections
    -- screens. System-generated (collection_effort_is_system()).
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received',
               'disputed','refused','escalated','bad_contact','statement_sent','reminder_resent','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    when n in ('statement','report_sent','weekly_report','statement_emailed') then 'statement_sent'
    when n in ('resend','invoice_resent') then 'reminder_resent'
    else 'other'
  end;
  return NEW;
end $function$;

-- ── B2. What counts as system-generated ─────────────────────────────────────
-- An effort is system-generated when:
--   * outcome 'reminder_resent' (set by the two resend dialogs from now on), or
--   * outcome 'statement_sent' (the MasterCare weekly report rows), or
--   * contact_method 'system', or
--   * LEGACY RESENDS (before 'reminder_resent' existed): method 'email' and
--     outcome 'other', AND a user-initiated invoice email for one of the case
--     resident's invoices was logged in invoice_delivery_log (no error, not a
--     forced first send, caller_source 'user') in the 10 minutes before the
--     effort was written. This is a structural match on the delivery log, not
--     on the effort's note text. On live (2026-11-02) it matches all 83 rows
--     the resend dialogs wrote, plus 5 hand-logged email/other rows that were
--     each written within 10 minutes of a user-initiated resend.
create or replace function public.collection_effort_is_system(e public.collection_effort)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce(e.outcome,'') in ('reminder_resent','statement_sent')
      or coalesce(e.contact_method,'') = 'system'
      or (e.contact_method = 'email' and e.outcome = 'other' and exists (
            select 1
              from collection_case cc
              join accounting_invoice ai on ai.resident_id = cc.resident_id
              join invoice_delivery_log l on l.invoice_id = ai.id
             where cc.id = e.collection_case_id
               and l.error is null
               and coalesce(l.forced_real,false) = false
               and l.caller_source = 'user'
               and l.sent_at between e.created_at - interval '10 minutes' and e.created_at))
$function$;

create or replace function public.collections_case_is_mastercare(p_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce((select pa.collections_track = 'mastercare'
                     from collection_case cc join payer_alias pa on pa.id = cc.payer_alias_id
                    where cc.id = p_case_id), false)
$function$;

-- The last date a PERSON contacted the case. The stored last_attempt_date is
-- kept unless a system effort is what put it there; the latest person-made
-- effort date wins when later. Used for NON-MasterCare cases only.
create or replace function public.collections_case_last_worked_date(p_case_id uuid, p_stored date)
returns date
language sql
stable
security definer
set search_path to 'public'
as $function$
  select greatest(
    (select max(e.contact_date) from collection_effort e
      where e.collection_case_id = p_case_id and not collection_effort_is_system(e)),
    case when p_stored is not null and not exists (
           select 1 from collection_effort e
            where e.collection_case_id = p_case_id and e.contact_date = p_stored
              and collection_effort_is_system(e))
         then p_stored end)
$function$;

revoke all on function public.collection_effort_is_system(public.collection_effort) from public, anon;
revoke all on function public.collections_case_is_mastercare(uuid) from public, anon;
revoke all on function public.collections_case_last_worked_date(uuid, date) from public, anon;
revoke all on function public.collections_worklist_item_closed_reason(public.collections_worklist_item) from public, anon;
grant execute on function public.collection_effort_is_system(public.collection_effort) to authenticated, service_role;
grant execute on function public.collections_case_is_mastercare(uuid) to authenticated, service_role;
grant execute on function public.collections_case_last_worked_date(uuid, date) to authenticated, service_role;
grant execute on function public.collections_worklist_item_closed_reason(public.collections_worklist_item) to authenticated, service_role;

-- ── B3. log_collection_effort: same signature. Changes marked [CHANGED]. ────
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
  n text;
  v_system boolean;   -- [CHANGED] system-generated effort on a non-MasterCare case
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
    -- [CHANGED] 'reminder_resent' accepted (was rewritten to 'other').
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received','disputed','refused','escalated','bad_contact','reminder_resent','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    when n in ('resend','invoice_resent') then 'reminder_resent'
    else 'other'
  end;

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
    -- [CHANGED] the preview reflects a system effort leaving the counters alone.
    -- (The preview has no row yet, so it reads the explicit markers only; the
    -- commit path below also applies the legacy delivery-log rule.)
    v_system := not collections_case_is_mastercare(p_collection_case_id)
                and (coalesce(v_outcome,'') = 'reminder_resent' or coalesce(v_method,'') = 'system');
    return jsonb_build_object('ok',true,'dry_run',true,'case_id',p_collection_case_id,
      'payer_attributed', v_payer,
      'system_generated', v_system,
      'would_log', jsonb_build_object('contact_date',v_date,'method',v_method,'outcome',v_outcome,
        'amount_collected',p_amount_collected,'promised_amount',p_promised_amount,'follow_up_date',p_follow_up_date),
      'case_after', jsonb_build_object(
        'attempt_count',     case when v_system then cc.attempt_count else cc.attempt_count+1 end,
        'last_attempt_date', case when v_system then cc.last_attempt_date else v_date end,
        'last_attempt_method',v_method,'next_follow_up_date',coalesce(p_follow_up_date,cc.next_follow_up_date),
        'status',v_new_status));
  end if;

  insert into collection_effort (collection_case_id, resident_id, llc_id, payer_alias_id, invoice_id,
    contact_date, contact_method, outcome, amount_collected, promised_amount, follow_up_date,
    contact_name, performed_by, notes)
  values (p_collection_case_id, cc.resident_id, cc.llc_id, v_payer, p_invoice_id,
    v_date, v_method, v_outcome, coalesce(p_amount_collected,0), p_promised_amount, p_follow_up_date,
    p_contact_name, p_performed_by, p_notes)
  returning id into v_effort_id;

  -- [CHANGED] A system-generated effort on a non-MasterCare case is recorded
  -- (above) but is not an attempt: attempt_count, last_attempt_date and
  -- last_attempt_method stay as they were. A follow-up date the person typed
  -- into the dialog is still honoured. MasterCare: the else branch, unchanged.
  select not collections_case_is_mastercare(p_collection_case_id)
         and collection_effort_is_system(e)
    into v_system
    from collection_effort e where e.id = v_effort_id;

  if coalesce(v_system,false) then
    update collection_case set
      last_activity_at    = now(),
      next_follow_up_date = coalesce(p_follow_up_date, next_follow_up_date),
      status              = v_new_status
    where id = p_collection_case_id;

    return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
      'case_id',p_collection_case_id,'new_status',v_new_status,
      'payer_attributed',v_payer,'attempt_count',cc.attempt_count,'system_generated',true);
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

-- ── B4. apply_collection_effort_followup. Changes marked [CHANGED]. ─────────
create or replace function public.apply_collection_effort_followup()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int;
  v_case record; v_who text; v_batch_lane boolean;
  v_mastercare boolean;  -- [CHANGED]
begin
  select * into v_case from collection_case where id = new.collection_case_id;
  if not found then return new; end if;

  -- [CHANGED] A SYSTEM-GENERATED EFFORT IS NOT A CONTACT (non-MasterCare).
  -- A resend, a statement or a contact_method 'system' row on a non-MasterCare
  -- case is kept in the timeline but does nothing here: no last_attempt_date,
  -- no next_follow_up_date, no worklist item closed, no alert. MasterCare runs
  -- the original code below untouched, so its weekly report keeps acting as
  -- the contact for that lane.
  v_mastercare := collections_case_is_mastercare(new.collection_case_id);
  if not v_mastercare and collection_effort_is_system(new) then
    return new;
  end if;

  select nullif(btrim(coalesce(r2.first_name,'')||' '||coalesce(r2.last_name,'')),'')
    into v_who from resident r2 where r2.id = v_case.resident_id;
  v_who := coalesce(v_who, v_case.payer_name, 'a case');

  -- Is this payer worked as a weekly batch rather than by phone?
  select (cad.weekly_report_dow is not null) into v_batch_lane
  from payer_alias pa join collections_cadence cad on cad.track = pa.collections_track
  where pa.id = v_case.payer_alias_id;

  v_kind := collections_payer_kind(new.collection_case_id);

  -- [CHANGED] 'reminder_resent' looks up the rules as 'other', which is what the
  -- dialogs wrote before it existed. Only a MasterCare case gets here with one
  -- (non-MasterCare returned above), so its follow-up date is unchanged.
  select * into r from collections_followup_rule fr
   where fr.outcome = case when coalesce(new.outcome,'other') = 'reminder_resent' then 'other'
                           else coalesce(new.outcome,'other') end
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
    update collections_worklist_item set status='done', completed_at=now(),
           closed_reason='effort_trigger'                       -- [CHANGED]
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
    if v_mastercare then
      -- MasterCare: original source (attempt_count before this effort).
      select coalesce(attempt_count,0) into v_attempts
        from collection_case where id = new.collection_case_id;
    else
      -- [CHANGED] Non-MasterCare: the attempts a PERSON made before this one.
      -- attempt_count still carries every historical resend, so it is not read
      -- here; the effort rows are, with system-generated ones left out.
      select count(*) into v_attempts
        from collection_effort e2
       where e2.collection_case_id = new.collection_case_id
         and e2.id <> new.id
         and coalesce(e2.outcome,'') <> 'statement_sent'
         and not collection_effort_is_system(e2);
    end if;
    select count(*) into v_reached
      from collection_effort e2
     where e2.collection_case_id = new.collection_case_id
       and e2.outcome in ('spoke_to_rp','payment_promised','payment_received');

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

  update collections_worklist_item set status='done', completed_at=now(),
         closed_reason='effort_trigger'                         -- [CHANGED]
   where collection_case_id = new.collection_case_id and status='open'
     and work_date <= (now() at time zone 'America/Los_Angeles')::date;

  return new;
end $function$;

-- ── A4. carry_forward_collections_worklist: tag the closures. ───────────────
-- Live text; the one change is closed_reason on the 'done' update.
create or replace function public.carry_forward_collections_worklist(p_work_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_dow  int  := extract(dow from coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date));
  v_moved int := 0; v_deferred int := 0; v_expired int := 0; v_wrong_day int := 0;
begin
  if p_dry_run then
    select count(*) into v_moved
    from collections_worklist_item w
    join collection_case cc on cc.id = w.collection_case_id
    where w.work_date < v_date and w.status = 'open'
      and w.reason not in ('pre_due_manual','pre_due_email_batch','pre_due_email_auto');
    return jsonb_build_object('work_date', v_date, 'dry_run', true, 'would_carry_forward', v_moved);
  end if;

  create temp table _stale on commit drop as
  select w.id, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
         w.days_offset, w.amount, w.section, w.work_date,
         cc.next_follow_up_date, cc.status as case_status,
         cad.weekly_report_dow
  from collections_worklist_item w
  join collection_case cc on cc.id = w.collection_case_id
  left join payer_alias pa on pa.id = cc.payer_alias_id
  left join collections_cadence cad on cad.track = pa.collections_track
  where w.work_date < v_date and w.status = 'open'
    and w.reason not in ('pre_due_manual','pre_due_email_batch','pre_due_email_auto');

  -- A TRACK WORKED AS A WEEKLY BATCH IS NOT CARRIED ON OTHER DAYS.
  -- MasterCare is a Friday lane on purpose: they pay on their own timeline and
  -- we follow up once a week when the report goes out. Carrying an unworked
  -- Friday item into Saturday, Sunday and every day after turns the weekly
  -- batch back into a daily one — which is the exact noise the lane exists to
  -- remove. If it was not worked on Friday it comes back NEXT Friday.
  insert into collections_worklist_item
    (work_date, collection_case_id, invoice_id, track, reason, reason_detail, days_offset, amount, section)
  select v_date, s.collection_case_id, s.invoice_id, s.track, s.reason,
         s.reason_detail || ' (carried from ' || to_char(s.work_date,'Mon DD') || ')',
         s.days_offset, s.amount, s.section
  from _stale s
  where s.case_status <> 'closed'
    and (s.next_follow_up_date is null or s.next_follow_up_date <= v_date)
    and (s.weekly_report_dow is null or s.weekly_report_dow = v_dow)
  on conflict do nothing;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  update collections_worklist_item t set status='deferred'
  from _stale s where t.id = s.id
    and s.weekly_report_dow is not null and s.weekly_report_dow <> v_dow;
  GET DIAGNOSTICS v_wrong_day = ROW_COUNT;

  update collections_worklist_item t set status='deferred'
  from _stale s where t.id = s.id and t.status = 'open'
    and (s.case_status = 'closed' or (s.next_follow_up_date is not null and s.next_follow_up_date > v_date));
  GET DIAGNOSTICS v_deferred = ROW_COUNT;

  -- Rolled to today, not worked. closed_reason says so.
  update collections_worklist_item t set status='done', completed_at=now(),
         closed_reason='carried_forward'
  from _stale s where t.id = s.id and t.status = 'open';

  update collections_worklist_item set status='deferred'
   where work_date < v_date and status='open';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  delete from collections_worklist_item a
  using collections_worklist_item b
  where a.work_date = v_date and b.work_date = v_date
    and a.status='open' and b.status='open'
    and a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
    and a.id <> b.id
    and ( (case a.section when 'broken_promise' then 1 when 'overdue' then 2
                          when 'due_now' then 3 else 4 end)
        > (case b.section when 'broken_promise' then 1 when 'overdue' then 2
                          when 'due_now' then 3 else 4 end)
       or ( a.section = b.section and a.ctid > b.ctid ) );

  return jsonb_build_object('work_date', v_date, 'dry_run', false,
    'carried_forward', v_moved, 'held_for_batch_day', v_wrong_day,
    'stood_down', v_deferred, 'expired', v_expired);
end $function$;

-- ── A5. payment_clears_collections_queue: tag the closures. ─────────────────
-- Live text; the changes are closed_reason on the two worklist updates.
create or replace function public.payment_clears_collections_queue()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
      update collections_worklist_item set status='done', completed_at=now(),
             closed_reason='payment'
       where collection_case_id = v_case.id and status='open';
    elsif exists (select 1 from collection_payment_plan
                   where collection_case_id = v_case.id and status='active')
          and collections_case_stood_down(v_case.id) then
      update collections_worklist_item set status='deferred', closed_reason='plan_deferred'
       where collection_case_id = v_case.id and status='open';
    end if;
  end loop;

  return new;
end $function$;

-- ── B5. build_collections_worklist: the repeat rule reads the last date a
-- PERSON contacted a non-MasterCare case. Live text; the one change is the
-- lateral `la` in the 'repeat' insert. MasterCare reads cc.last_attempt_date
-- exactly as before.
create or replace function public.build_collections_worklist(p_work_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 returns table(out_section text, out_track text, out_reason text, out_items integer, out_amount numeric)
 language plpgsql
 security definer
as $function$
declare
  v_date date := coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date);
  v_dow  int  := extract(dow from coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date));
begin
  create temp table _wl (
    collection_case_id uuid, invoice_id uuid, track text, reason text,
    reason_detail text, days_offset int, amt numeric, section text
  ) on commit drop;

  -- A. MISSED PAYMENT PLAN. Ranks with broken promises: an arrangement that
  -- stopped being honoured is a conversation, not another dunning letter.
  insert into _wl
  select cc.id, null, pa.collections_track, 'plan_missed',
         case when pl.expected_amount is null
              then 'Payment plan - nothing received this month'
              else 'Payment plan - $'||to_char(pl.expected_amount,'FM999,990.00')
                   ||' expected by '||to_char((st->>'expected_by')::date,'Mon DD')
                   ||', $'||to_char((st->>'received_this_period')::numeric,'FM999,990.00')||' received' end,
         (v_date - (st->>'expected_by')::date), cc.balance_due, 'broken_promise'
  from collection_payment_plan pl
  join collection_case cc on cc.id = pl.collection_case_id and cc.status <> 'closed'
  join payer_alias pa on pa.id = cc.payer_alias_id
  cross join lateral payment_plan_period_status(pl.id, v_date) st
  where pl.status = 'active'
    and not (st->>'met')::boolean
    and (st->>'overdue_in_period')::boolean;

  insert into _wl
  select cc.id, ptp.invoice_id, pa.collections_track, 'broken_promise',
         'Promised $'||to_char(ptp.amount,'FM999,999,990.00')||' by '
           ||to_char(ptp.promise_date,'Mon DD')||' - not received',
         (v_date - ptp.promise_date), ptp.amount, 'broken_promise'
  from promise_to_pay ptp
  join collection_case cc on cc.id = ptp.collection_case_id and cc.status <> 'closed'
  join payer_alias pa on pa.id = cc.payer_alias_id
  where ptp.status in ('broken','partial')
    and coalesce(ptp.created_by,'') <> 'mastercare_remittance_import'
    and (v_date - ptp.promise_date) % 7 = 0
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date);

  insert into _wl
  select cc.id, ai.id, pa.collections_track, 'pre_due_manual',
         'Hand-delivered - due in '||d.n||' day'||case when d.n=1 then '' else 's' end,
         -d.n, ai.balance, 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days_manual,'{}')) as d(n)
  left join collection_case cc on cc.resident_id = ai.resident_id
        and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date = v_date + d.n and ai.delivery_status = 'manual_delivered'
    and coalesce(ai.collections_hold_until, v_date) <= v_date;

  insert into _wl
  select null, null, pa.collections_track,
         case when cad.pre_due_auto_send and cad.pre_due_auto_send_from is not null
               and v_date >= cad.pre_due_auto_send_from then 'pre_due_email_auto'
              else 'pre_due_email_batch' end,
         count(*)||' emailed payer'||case when count(*)=1 then '' else 's' end||
           ' - due in '||d.n||' day'||case when d.n=1 then '' else 's' end,
         -d.n, sum(ai.balance), 'due_soon'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.pre_due_days,'{}')) as d(n)
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date = v_date + d.n
    and coalesce(ai.delivery_status,'') <> 'manual_delivered'
    and coalesce(ai.collections_hold_until, v_date) <= v_date
  group by pa.collections_track, cad.pre_due_auto_send, cad.pre_due_auto_send_from, d.n;

  insert into _wl
  select cc.id, ai.id, pa.collections_track, 'due_now',
         case when (v_date - ai.due_date) = 1 then 'Due yesterday - grace ends '||to_char(ai.due_date + coalesce(pa.grace_period_days,5),'Mon DD')
              else (v_date - ai.due_date)||' days past due - grace ends '||to_char(ai.due_date + coalesce(pa.grace_period_days,5),'Mon DD') end,
         (v_date - ai.due_date), ai.balance, 'due_now'
  from accounting_invoice ai
  join payer_alias pa on pa.id = ai.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  left join collection_case cc on cc.resident_id = ai.resident_id
        and cc.payer_alias_id = ai.payer_alias_id and cc.status <> 'closed'
  where coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    and ai.status not in ('paid','void') and ai.balance > 0
    and ai.due_date < v_date
    and v_date <= ai.due_date + coalesce(pa.grace_period_days,5)
    and coalesce(ai.collections_hold_until, v_date) <= v_date
    and cad.contact_floor_days = 0;

  insert into _wl
  select cc.id, null, pa.collections_track, 'post_due', d.n||' days past due', d.n, cc.balance_due,
         case when pa.collections_track='mastercare' then 'mastercare' else 'overdue' end
  from collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral unnest(coalesce(cad.post_due_days,'{}')) as d(n)
  where cc.status <> 'closed' and cc.oldest_due_date is not null
    and cc.oldest_due_date = v_date - d.n
    and (v_date - cc.oldest_due_date) >= cad.contact_floor_days
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = v_dow);

  -- [CHANGED] la.last_dt: MasterCare = cc.last_attempt_date (as before);
  -- everyone else = the last date a person contacted the case.
  insert into _wl
  select cc.id, null, pa.collections_track, 'repeat',
         case when la.last_dt is null then 'Never contacted'
              else 'No contact in '||(v_date - la.last_dt)||' days' end,
         v_date - cc.oldest_due_date, cc.balance_due,
         case when pa.collections_track='mastercare' then 'mastercare' else 'overdue' end
  from collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  join collections_cadence cad on cad.track = pa.collections_track and cad.enabled
  cross join lateral (
    select case when pa.collections_track = 'mastercare' then cc.last_attempt_date
                else collections_case_last_worked_date(cc.id, cc.last_attempt_date) end as last_dt
  ) la
  where cc.status <> 'closed' and cad.repeat_interval_days is not null
    and cc.oldest_due_date is not null
    and (v_date - cc.oldest_due_date) >= cad.contact_floor_days
    and (v_date - cc.oldest_due_date) > coalesce((select max(x) from unnest(cad.post_due_days) x),0)
    and (cad.weekly_report_dow is null or cad.weekly_report_dow = v_dow)
    and (la.last_dt is null or (v_date - la.last_dt) >= cad.repeat_interval_days)
    and (cc.next_follow_up_date is null or cc.next_follow_up_date <= v_date);

  insert into _wl
  select null, null, 'mastercare', 'remittance_unmatched',
         count(*)||' unmatched remittance lines', null, sum(r.amount), 'remittance'
  from mastercare_remittance r where r.match_status='unmatched' having count(*)>0;

  -- STAND-DOWN. A case on a current payment plan, or a payer whose agreed day
  -- has not arrived, is removed from EVERY section except plan_missed.
  delete from _wl w
   where w.collection_case_id is not null
     and w.reason <> 'plan_missed'
     and collections_case_stood_down(w.collection_case_id, v_date);

  delete from _wl a using _wl b
  where a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
    and (case a.section when 'broken_promise' then 1 when 'overdue' then 2
                        when 'due_now' then 3 else 4 end)
      > (case b.section when 'broken_promise' then 1 when 'overdue' then 2
                        when 'due_now' then 3 else 4 end);
  delete from _wl a using _wl b
  where a.collection_case_id is not null and a.collection_case_id = b.collection_case_id
    and a.section = b.section and a.ctid > b.ctid;

  if not p_dry_run then
    insert into collections_worklist_item
      (work_date, collection_case_id, invoice_id, track, reason, reason_detail, days_offset, amount, section)
    select v_date, w.collection_case_id, w.invoice_id, w.track, w.reason, w.reason_detail,
           w.days_offset, w.amt, w.section
    from _wl w on conflict do nothing;
  end if;

  return query select w.section, w.track, w.reason, count(*)::int, sum(w.amt)
               from _wl w group by 1,2,3 order by 1,2,3;
end $function$;

-- ── D. get_collections_performance: the MasterCare weekly report rows are
-- shown as "System" on the leaderboard. Live text; the one change is the
-- `person` expression in `lb`. The rows are tagged at read time by their
-- outcome ('statement_sent'); none is updated. Every other figure (recovered,
-- efforts, outcomes, aging, past_cadence, promises) is computed exactly as
-- before.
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
    select cc.* from collection_case cc where (p_llc is null or cc.llc_id = p_llc)
  ),
  -- RECOVERED = money somebody actually went and got.
  --
  -- Three conditions, all required:
  --   1. the invoice was genuinely delinquent when it was paid (past due + grace)
  --   2. a contact was logged on that case in the N days before the payment
  --   3. that contact was a real approach, not the MasterCare weekly statement
  --
  -- The old definition was "any payment after the case opened", which counted
  -- every routine monthly payment by anyone with an open case. For Sep 1-9 that
  -- read $127,848 when 64 of the payments were simply the September billing
  -- cycle being paid on time. A recovery figure that includes money which was
  -- always going to arrive tells you nothing and cannot survive being asked
  -- about.
  --
  -- DISTINCT on the payment: a payment preceded by three contacts is one
  -- recovery, not three.
  recovered as (
    select distinct p.id, p.payment_date, p.amount
    from accounting_payment p
    join accounting_invoice ai on ai.id = p.invoice_id
    join case_scope cc on cc.resident_id = ai.resident_id and cc.payer_alias_id = ai.payer_alias_id
    join collection_effort e on e.collection_case_id = cc.id
      and e.contact_date <= p.payment_date
      and e.contact_date >= p.payment_date - v_window
      and coalesce(e.outcome,'') <> 'statement_sent'
    join payer_alias pa on pa.id = ai.payer_alias_id
    left join billing_profile bp on bp.id = ai.billing_profile_id
    where coalesce(p.is_soft_deleted,false) = false
      and p.payment_date between p_start and p_end
      and ai.due_date is not null
      and p.payment_date > ai.due_date + coalesce(bp.grace_period_days, pa.grace_period_days, 5)
  ),
  efforts as (
    select ce.* from collection_effort ce
    join case_scope cc on cc.id = ce.collection_case_id
    where ce.contact_date between p_start and p_end
  ),
  weekly as (select to_char(date_trunc('week', payment_date),'YYYY-MM-DD') as wk, sum(amount) as amt
             from recovered group by 1),
  outc as (select coalesce(outcome,'unrecorded') as oc, count(*) as n from efforts group by 1),
  lb as (
    -- [CHANGED] the weekly MasterCare report is the system, not its sender.
    select case when e.outcome = 'statement_sent' then 'System'
                else coalesce(nullif(trim(e.performed_by),''),'Unattributed') end as person,
           count(*)::int as efforts_n,
           count(distinct e.collection_case_id)::int as cases_n,
           count(*) filter (where e.contact_method='phone')::int as calls_n,
           count(*) filter (where e.contact_method='email')::int as emails_n,
           count(*) filter (where e.outcome='statement_sent')::int as statements_n,
           count(*) filter (where e.outcome='payment_promised')::int as promises_n
    from efforts e group by 1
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
                          'calls',calls_n,'emails',emails_n,'statements',statements_n,'promises',promises_n)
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


create temp table zz_s (seq serial, who text, step text, last_attempt_date date, attempt_count int,
  next_follow_up date, case_status text, item text, alerts int) on commit drop;
create function pg_temp.snap(p_who text, p_step text, p_case uuid) returns void language sql as $f$
  insert into zz_s (who, step, last_attempt_date, attempt_count, next_follow_up, case_status, item, alerts)
  select p_who, p_step, cc.last_attempt_date, cc.attempt_count, cc.next_follow_up_date, cc.status,
         (select string_agg(w.work_date||':'||w.reason||'='||w.status||'/'||coalesce(w.closed_reason,'null'), '; ' order by w.work_date, w.reason)
            from collections_worklist_item w where w.collection_case_id = cc.id and w.work_date >= '2026-11-02'),
         (select count(*) from system_alert a where a.context_key = 'no_contact:'||cc.id::text and a.resolved_at is null)
    from collection_case cc where cc.id = p_case
$f$;

-- 1. resend, Walter Tweedie (private pay)
select pg_temp.snap('Walter Tweedie','1a before resend','f2ba46b5-ab8b-49e8-8fb6-1b605f4d2910');
select log_collection_effort('f2ba46b5-ab8b-49e8-8fb6-1b605f4d2910','email','reminder_resent',0,null,null,null,'DRY RUN',null,'dry run resend',null,false);
select pg_temp.snap('Walter Tweedie','1b after resend','f2ba46b5-ab8b-49e8-8fb6-1b605f4d2910');
-- 2. phone call, same case
select log_collection_effort('f2ba46b5-ab8b-49e8-8fb6-1b605f4d2910','phone','no_answer',0,null,null,null,'DRY RUN',null,'dry run call',null,false);
select pg_temp.snap('Walter Tweedie','2 after phone call','f2ba46b5-ab8b-49e8-8fb6-1b605f4d2910');
-- 3. payment in full, Clem Peterson Brinkley (one open invoice, $568.02)
select pg_temp.snap('Clem Peterson Brinkley','3a before payment','4f7e135d-9489-4a21-bdb5-657425e471bc');
update accounting_invoice set balance = 0, status = 'paid' where id = '56d9b978-2f26-4571-ba47-b4d871b82f32';
insert into accounting_payment (invoice_id, resident_id, llc_id, facility_id, amount, payment_date)
values ('56d9b978-2f26-4571-ba47-b4d871b82f32','6d5a09c3-b1ce-4586-9433-1ba299575627','LLC-0005','007b37f7-b48d-4602-b690-d558a4fffca4',568.02,'2026-11-02');
select pg_temp.snap('Clem Peterson Brinkley','3b after payment','4f7e135d-9489-4a21-bdb5-657425e471bc');
-- 4. carry-forward of today's open items to Nov 03, Ernest Pepper
select pg_temp.snap('Ernest Pepper','4a before carry-forward','2d4994c3-f03f-4ec1-9631-d2d3e63d4d20');
create temp table zz_cf on commit drop as select carry_forward_collections_worklist('2026-11-03'::date, false) as r;
select pg_temp.snap('Ernest Pepper','4b after carry-forward','2d4994c3-f03f-4ec1-9631-d2d3e63d4d20');
insert into zz_s (who, step, item)
select 'ALL Nov 02 rows', 'after carry-forward', string_agg(k||'='||n, ', ' order by k)
  from (select status||'/'||coalesce(closed_reason,'null') k, count(*) n from collections_worklist_item where work_date='2026-11-02' group by 1) x;
insert into zz_s (who, step, item) select 'carry-forward result', '', r::text from zz_cf;

select who, step, last_attempt_date, attempt_count, next_follow_up, case_status, item, alerts from zz_s order by seq;
rollback;

-- Collections ⇄ Payment integration
-- =====================================================================
-- PROPOSAL — NOT YET APPROVED. Do not merge/apply without Troy's sign-off.
--
-- Owner decisions encoded here (2026-11):
--   * "Paid in full" = the OVERDUE balance for the case's payer
--     (resident_id + payer_alias_id) is zero. Upcoming, not-yet-due invoices
--     do NOT keep a case open and do NOT count toward closing.
--   * Full payment closes the case; partial payment keeps it open.
--   * Closing is BALANCE-driven, never effort-driven: logging a
--     "payment received" contact never closes a case by itself.
--   * One canonical writer for collection_case balance/close, so the daily
--     sweep, the payment path and the effort path can no longer disagree.
--
-- Findings this addresses (see the accompanying plan doc):
--   #3a log_collection_effort overwrote collection_case.status with a stale
--       pre-trigger snapshot — undoing a close the follow-up trigger had just
--       made. Fixed: the status write re-reads the current row and never
--       reopens a closed case.
--   #3b apply_collection_effort_followup closed a case unconditionally on any
--       closes_case outcome (payment_received) regardless of remaining
--       balance. Fixed: it now calls the canonical resync, which closes only
--       when the overdue balance is zero (so a partial stays open).
--   #3c Three case-balance writers disagreed (daily sweep = overdue-only;
--       payment trigger & client sync = all-open). Fixed: one function,
--       collections_resync_case(), is the authority. balance_due now always
--       means "overdue (collectible now)"; upcoming is reported separately in
--       not_yet_due_amount / not_yet_due_date.
--   #3d The payment trigger read invoice balances BEFORE the client reduced
--       them (the payment row is written first, invoice.balance patched in a
--       second save). Fixed: the sync now fires from an accounting_invoice
--       trigger on balance change — i.e. AFTER the reduction — guarded by
--       app.suppress_collections_sync for imports/backfills. The payment
--       trigger is reduced to the overpayment cascade only.
--
-- Nothing in here touches run_collections_automation's case-CREATION pass,
-- the append-only effort guards, cadence rules, or RLS.

begin;

-- ── 1. Upcoming (not-yet-due) reporting columns on the case ────────────────
alter table public.collection_case
  add column if not exists not_yet_due_amount numeric not null default 0,
  add column if not exists not_yet_due_date date;

comment on column public.collection_case.not_yet_due_amount is
  'Open balance for this payer that is NOT yet past due+grace. Reporting only — never counted toward closing (owner rule 2026-11).';
comment on column public.collection_case.not_yet_due_date is
  'Earliest upcoming due date among the not-yet-due invoices, for the "Upcoming: $X due <date>" line.';

-- ── 2. Canonical case writer — the single source of balance + close ────────
create or replace function public.collections_resync_case(
  p_resident_id uuid,
  p_payer_alias_id uuid
) returns jsonb
  language plpgsql
  security definer
  set search_path to 'public'
as $fn$
declare
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_overdue  numeric := 0;
  v_upcoming numeric := 0;
  v_next_due date;
  v_oldest   date;
  v_case     record;
  v_closed   boolean := false;
  v_touched  int := 0;
begin
  -- Import / backfill hatch (same convention as app.suppress_discharge_task).
  if coalesce(current_setting('app.suppress_collections_sync', true),'') in ('on','1','true','yes') then
    return jsonb_build_object('ok', true, 'skipped', 'suppressed');
  end if;
  if p_resident_id is null then
    return jsonb_build_object('ok', true, 'skipped', 'no resident');
  end if;

  -- Overdue vs upcoming split — date-based, mirrors run_collections_automation.
  select
    coalesce(sum(x.balance) filter (where x.due_plus_grace <  v_today), 0),
    coalesce(sum(x.balance) filter (where x.due_plus_grace >= v_today), 0),
    min(x.due_plus_grace) filter (where x.due_plus_grace >= v_today),
    min(x.due_plus_grace) filter (where x.due_plus_grace <  v_today)
  into v_overdue, v_upcoming, v_next_due, v_oldest
  from (
    select
      coalesce(ai.balance, 0) as balance,
      (coalesce(ai.due_date::date, ai.date::date + (case
         when ai.terms ilike 'net_15' then 15
         when ai.terms ilike 'net_30' then 30
         when ai.terms ilike 'net_45' then 45
         else case
                when pa.canonical ilike '%recuperative%' then 45
                when pa.payment_terms_days is not null then pa.payment_terms_days
                else 30
              end
       end)) + coalesce(pa.grace_period_days, 5)) as due_plus_grace
    from accounting_invoice ai
    left join payer_alias pa on pa.id = ai.payer_alias_id
    where ai.resident_id = p_resident_id
      and ai.payer_alias_id is not distinct from p_payer_alias_id
      and ai.date is not null
      and (ai.status is null or ai.status not in ('paid','void','voided'))
      and ai.invoice_type is distinct from 'credit_memo'
      and coalesce(ai.balance, 0) > 0
      and coalesce(ai.is_soft_deleted, false) = false
      and ai.voided_at is null
  ) x;

  for v_case in
    select id from collection_case
     where resident_id = p_resident_id
       and payer_alias_id is not distinct from p_payer_alias_id
       and status <> 'closed'
  loop
    v_touched := v_touched + 1;
    if v_overdue <= 0 then
      -- PAID IN FULL (overdue-only). Upcoming invoices never keep it open.
      update collection_case set
        status             = 'closed',
        closed_at          = now(),
        balance_due        = 0,
        not_yet_due_amount = greatest(v_upcoming, 0),
        not_yet_due_date   = v_next_due,
        last_activity_at   = now(),
        notes = coalesce(notes || ' | ', '')
                || 'Closed ' || to_char(v_today, 'Mon DD YYYY')
                || ' — overdue balance paid in full.'
       where id = v_case.id;
      update collection_payment_plan set status = 'completed', updated_at = now()
       where collection_case_id = v_case.id and status = 'active';
      update collections_worklist_item set status = 'done', completed_at = now()
       where collection_case_id = v_case.id and status = 'open';
      v_closed := true;
    else
      update collection_case set
        balance_due        = v_overdue,
        not_yet_due_amount = greatest(v_upcoming, 0),
        not_yet_due_date   = v_next_due,
        oldest_due_date    = coalesce(v_oldest, oldest_due_date),
        last_activity_at   = now()
       where id = v_case.id;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true, 'resident_id', p_resident_id, 'payer_alias_id', p_payer_alias_id,
    'overdue', v_overdue, 'upcoming', v_upcoming, 'next_due', v_next_due,
    'cases_touched', v_touched, 'closed', v_closed);
end $fn$;

comment on function public.collections_resync_case(uuid, uuid) is
  'Single authority for collection_case.balance_due (= overdue only), the upcoming columns, and close/keep-open. Closes only when the payer''s overdue balance is zero. Honors app.suppress_collections_sync.';

-- ── 3. Fire the resync when an invoice balance actually moves ──────────────
create or replace function public.tg_invoice_collections_sync()
  returns trigger
  language plpgsql
  security definer
  set search_path to 'public'
as $fn$
begin
  if coalesce(current_setting('app.suppress_collections_sync', true),'') in ('on','1','true','yes') then
    return null;
  end if;
  if new.resident_id is not null then
    perform collections_resync_case(new.resident_id, new.payer_alias_id);
  end if;
  -- A re-pointed invoice must also refresh the payer it left.
  if tg_op = 'UPDATE'
     and old.resident_id is not null
     and (old.resident_id is distinct from new.resident_id
          or old.payer_alias_id is distinct from new.payer_alias_id) then
    perform collections_resync_case(old.resident_id, old.payer_alias_id);
  end if;
  return null;
end $fn$;

create or replace trigger trg_invoice_collections_sync
  after insert or update of balance, status, is_soft_deleted, voided_at, payer_alias_id
  on public.accounting_invoice
  for each row execute function public.tg_invoice_collections_sync();

-- ── 4. Payment trigger → cascade ONLY (the case math now comes from the ────
--      invoice-balance trigger, which fires AFTER balances are reduced). ────
create or replace function public.payment_clears_collections_queue()
  returns trigger
  language plpgsql
  security definer
  set search_path to 'public'
as $fn$
begin
  if coalesce(new.is_soft_deleted, false) then return new; end if;
  -- Distribute any overpayment to the oldest open invoices. Each reduced
  -- invoice then fires trg_invoice_collections_sync, so the case is resynced
  -- against balances that have already moved — never the stale pre-payment
  -- numbers this function used to sum.
  if new.cascaded_from_payment_id is null then
    perform cascade_payment_to_oldest(new.id, false);
  end if;
  return new;
end $fn$;

-- ── 5. log_collection_effort — stop clobbering status with a stale value ───
--      (only the final status write changes; everything else is verbatim).
create or replace function public.log_collection_effort(
  p_collection_case_id uuid,
  p_contact_method text DEFAULT NULL::text,
  p_outcome text DEFAULT NULL::text,
  p_amount_collected numeric DEFAULT 0,
  p_promised_amount numeric DEFAULT NULL::numeric,
  p_follow_up_date date DEFAULT NULL::date,
  p_contact_name text DEFAULT NULL::text,
  p_performed_by text DEFAULT NULL::text,
  p_invoice_id uuid DEFAULT NULL::uuid,
  p_notes text DEFAULT NULL::text,
  p_contact_date date DEFAULT NULL::date,
  p_dry_run boolean DEFAULT true
) returns jsonb
  language plpgsql
as $fn$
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
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received','disputed','refused','escalated','bad_contact','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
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
    return jsonb_build_object('ok',true,'dry_run',true,'case_id',p_collection_case_id,
      'payer_attributed', v_payer,
      'would_log', jsonb_build_object('contact_date',v_date,'method',v_method,'outcome',v_outcome,
        'amount_collected',p_amount_collected,'promised_amount',p_promised_amount,'follow_up_date',p_follow_up_date),
      'case_after', jsonb_build_object('attempt_count',cc.attempt_count+1,'last_attempt_date',v_date,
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

  -- STATUS WRITE — re-read the CURRENT row (the AFTER INSERT follow-up trigger
  -- has already run and may have resynced/closed the case). Never reopen a
  -- closed case, and only move status for the two outcomes that imply a
  -- transition; every other outcome leaves status exactly as it stands.
  update collection_case set
    attempt_count       = attempt_count + 1,
    last_attempt_date   = v_date,
    last_attempt_method = case when v_method in ('phone','text','email','in_person','mail','other')
                               then v_method else last_attempt_method end,
    last_activity_at    = now(),
    next_follow_up_date = coalesce(p_follow_up_date, next_follow_up_date),
    status              = case
                            when status = 'closed'              then 'closed'
                            when v_outcome = 'payment_promised' then 'promise_to_pay'
                            when v_outcome = 'escalated'        then 'sent_to_collections'
                            else status
                          end
  where id = p_collection_case_id;

  return jsonb_build_object('ok',true,'dry_run',false,'effort_id',v_effort_id,
    'case_id',p_collection_case_id,'new_status',v_new_status,
    'payer_attributed',v_payer,'attempt_count',cc.attempt_count+1);
end $fn$;

-- ── 6. apply_collection_effort_followup — closes_case now DEFERS to balance ─
--      (the whole function is reproduced; only the closes_case branch changes)
create or replace function public.apply_collection_effort_followup()
  returns trigger
  language plpgsql
  security definer
  set search_path to 'public'
as $fn$
declare
  v_kind text; r record; v_next date; v_attempts int; v_reached int;
  v_case record; v_who text; v_batch_lane boolean;
begin
  select * into v_case from collection_case where id = new.collection_case_id;
  if not found then return new; end if;

  select nullif(btrim(coalesce(r2.first_name,'')||' '||coalesce(r2.last_name,'')),'')
    into v_who from resident r2 where r2.id = v_case.resident_id;
  v_who := coalesce(v_who, v_case.payer_name, 'a case');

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

  -- closes_case (payment_received) no longer closes outright. Closing is
  -- balance-driven: resync against live invoices and let the overdue-zero rule
  -- decide. A real posted payment has already reduced the invoice (and resynced
  -- via the invoice trigger), so this is idempotent; a "payment received"
  -- contact with no posted payment leaves an unpaid case OPEN — which is the
  -- point (owner rule 2026-11).
  if coalesce(r.closes_case,false) then
    perform collections_resync_case(v_case.resident_id, v_case.payer_alias_id);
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
end $fn$;

-- ── 7. Billing-side credit resolver — who worked this case lately ──────────
--      Used by the Post Payment flow when a payment is posted from the BILLING
--      side (not the collections queue): credit goes to whoever last logged a
--      real contact within the attribution window; NULL when nobody has, so the
--      caller leaves the effort unattributed — never "system".
create or replace function public.collections_payment_performer(
  p_resident_id uuid,
  p_payer_alias_id uuid,
  p_as_of date default null
) returns text
  language sql
  stable
  security definer
  set search_path to 'public'
as $fn$
  with w as (
    select coalesce(nullif(value,'')::int, 21) as days
    from app_config where key = 'collections_attribution_days'
  )
  select nullif(btrim(e.performed_by), '')
  from collection_effort e
  join collection_case cc on cc.id = e.collection_case_id
  where cc.resident_id = p_resident_id
    and cc.payer_alias_id is not distinct from p_payer_alias_id
    and coalesce(e.outcome,'') <> 'statement_sent'
    and coalesce(btrim(e.performed_by),'') <> ''
    and lower(btrim(e.performed_by)) <> 'unattributed'
    and e.contact_date <= coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date)
    and e.contact_date >= coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date)
                          - (select days from w)
  order by e.contact_date desc, e.created_at desc nulls last
  limit 1;
$fn$;

comment on function public.collections_payment_performer(uuid, uuid, date) is
  'Returns the display name that should be credited for a billing-side payment: the last real contact logged on the payer''s case within collections_attribution_days. NULL = leave unattributed (never "system").';

revoke all on function public.collections_resync_case(uuid, uuid) from public, anon;
revoke all on function public.collections_payment_performer(uuid, uuid, date) from public, anon;

commit;

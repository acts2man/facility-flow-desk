-- Collector's day review ("My day") and the Friday owner summary with trends.
--
-- Builds on 20261215061500 (honest worklist + collector report).
--
--   a. _collector_work(user, start, end): the collector's other CRM work in a
--      window, read only from what the CRM records:
--        - payments she posted (audit_log insert rows, else created_by_id), split
--          MasterCare / everything else, cascaded copies and deleted rows left out;
--        - invoice adjustments: audit_log rows where she changed an invoice's total,
--          plus invoices she created or deleted;
--        - tasks she closed (task.assigned_to = her, approved, closed_at in window).
--      Internal only (no client grant).
--   b. get_collector_day(date): what the signed-in collector did that day, what
--      was due vs done, and the neutral "carried to tomorrow" list. Own day only.
--      No grades and no score stored: the screen computes the "My day" line from
--      these counts.
--   c. collections_weekly_owner_summary: same Friday alert, now with the
--      week-before comparison, days with no attempts, accounts with a balance and
--      no attempt for 14+ days, and the collector's other work. MasterCare stays
--      out of every credited number.
--
-- Who can read: get_collector_day = anyone who can work the collections queue
-- (can_work_collections_queue()), about their OWN login only. Nothing new can be
-- written by a client. The summary stays callable only by the cron job (postgres).

-- ─────────────────────────────────────────────────────────────────────────────
-- a. Her other CRM work in a window
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public._collector_work(p_uid uuid, p_start date, p_end date)
 returns jsonb
 language sql
 stable
 security definer
 set search_path = public
as $$
  with posted as (
    -- Who posted a payment: the audit trail's insert row (the payment's own
    -- created_by_* columns are blank on recent rows), plus created_by_id for older ones.
    select a.entity_id::uuid as payment_id
    from public.audit_log a
    where a.actor_id = p_uid and a.entity_type = 'accounting_payment' and a.action = 'insert'
      and a.entity_id ~ '^[0-9a-f-]{36}$'
      and (a.occurred_at at time zone 'America/Los_Angeles')::date between p_start and p_end
    union
    select p.id from public.accounting_payment p
    where p.created_by_id = p_uid::text
      and (p.created_at at time zone 'America/Los_Angeles')::date between p_start and p_end
  ),
  pay as (
    select p.amount, (coalesce(pa.collections_track,'') = 'mastercare') as is_mc
    from posted x
    join public.accounting_payment p on p.id = x.payment_id
    left join public.accounting_invoice i on i.id = p.invoice_id
    left join public.payer_alias pa on pa.id = i.payer_alias_id
    where not coalesce(p.is_soft_deleted,false)
      and p.cascaded_from_payment_id is null
      and coalesce(p.status,'') not in ('reversed','void','voided')
  ),
  aud as (
    select a.action, a.field_changes
    from public.audit_log a
    where a.actor_id = p_uid
      and a.entity_type = 'accounting_invoice'
      and (a.occurred_at at time zone 'America/Los_Angeles')::date between p_start and p_end
  ),
  tk as (
    select t.id from public.task t
    where t.assigned_to = p_uid and t.status = 'approved'
      and (t.closed_at at time zone 'America/Los_Angeles')::date between p_start and p_end
  )
  select jsonb_build_object(
    'payments_posted', (select count(*) from pay where not is_mc),
    'payments_posted_amount', coalesce((select sum(amount) from pay where not is_mc),0),
    'mastercare_payments_posted', (select count(*) from pay where is_mc),
    'mastercare_payments_amount', coalesce((select sum(amount) from pay where is_mc),0),
    'invoice_adjustments', (select count(*) from aud where action = 'update'
                              and jsonb_typeof(field_changes) = 'object' and field_changes ? 'total'),
    'invoices_created', (select count(*) from aud where action = 'insert'),
    'invoices_deleted', (select count(*) from aud where action = 'delete'),
    'tasks_closed', (select count(*) from tk)
  );
$$;
revoke all on function public._collector_work(uuid, date, date) from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- b. My day
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.get_collector_day(p_date date default null)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path = public
as $function$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_day date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_name text;
  v_rep jsonb;
  v_daily jsonb;
  v_result jsonb;
begin
  if v_uid is null or not public.can_work_collections_queue() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if v_day > v_today or v_day < v_today - 31 then
    raise exception 'Pick a day in the last month.' using errcode = '22023';
  end if;

  select coalesce(nullif(trim(up.display_name),''),
                  nullif(trim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''), up.email)
    into v_name from public.user_profile up where up.id = v_uid;

  -- Queue due vs done for the day comes from the same rules as the report.
  v_rep := public._collector_report(v_day, v_day);
  select d into v_daily from jsonb_array_elements(v_rep->'daily') d
   where (d->>'d')::date = v_day limit 1;

  with mc_case as (
    select cc.id from collection_case cc join payer_alias pa on pa.id = cc.payer_alias_id
    where pa.collections_track = 'mastercare'
  ),
  mine as (
    select e.* from collection_effort e
    where e.contact_date = v_day and e.performed_by = v_name
      and (e.collection_case_id is null or e.collection_case_id not in (select id from mc_case))
  ),
  att as (select * from mine where public.collection_effort_is_attempt(outcome, contact_method, notes)),
  efforts as (
    select a.id, a.contact_method, a.outcome, a.notes, a.contact_name, a.promised_amount,
           a.created_at, a.collection_case_id,
           nullif(btrim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'') as resident_name,
           coalesce(cc.payer_name, pa.alias) as payer_name
    from att a
    left join collection_case cc on cc.id = a.collection_case_id
    left join resident r on r.id = cc.resident_id
    left join payer_alias pa on pa.id = cc.payer_alias_id
  ),
  carried as (
    select w.id, w.collection_case_id, w.amount, w.section,
           nullif(btrim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'') as resident_name,
           coalesce(cc.payer_name, pa.alias) as payer_name
    from collections_worklist_item w
    left join collection_case cc on cc.id = w.collection_case_id
    left join resident r on r.id = cc.resident_id
    left join payer_alias pa on pa.id = cc.payer_alias_id
    where w.work_date = v_day
      and (w.status = 'open'
           or exists (select 1 from collections_worklist_item w2
                      where w2.collection_case_id = w.collection_case_id
                        and w2.work_date > w.work_date and w2.created_at = w.completed_at))
      and coalesce(w.section,'') not in ('mastercare','remittance')
      and w.collection_case_id is not null
      and w.collection_case_id not in (select id from mc_case)
  ),
  tasks_open as (
    select t.id, t.title, t.due_date from task t
    where t.assigned_to = v_uid and t.status in ('pending','rework')
      and t.due_date is not null and t.due_date <= v_day
  )
  select jsonb_build_object(
    'date', v_day,
    'name', v_name,
    'attempts', jsonb_build_object(
      'total', (select count(*) from att),
      'calls', (select count(*) from att where contact_method = 'phone'),
      'emails', (select count(*) from att where contact_method = 'email'),
      'texts', (select count(*) from att where contact_method = 'text'),
      'mail', (select count(*) from att where contact_method = 'mail'),
      'other', (select count(*) from att where coalesce(contact_method,'') not in ('phone','email','text','mail')),
      'reached', (select count(*) from att where outcome in ('spoke_to_rp','payment_promised','payment_received','disputed','refused')),
      'promises', (select count(*) from att where outcome = 'payment_promised'),
      'accounts', (select count(distinct collection_case_id) from att),
      'resends', (select count(*) from mine where public.collection_effort_is_resend(outcome, notes))
    ),
    'queue', jsonb_build_object(
      'due', coalesce((v_daily->>'due')::int, 0),
      'worked', coalesce((v_daily->>'worked')::int, 0),
      'skipped', coalesce((v_daily->>'skipped')::int, 0),
      'closed_no_attempt', coalesce((v_daily->>'closed_no_attempt')::int, 0),
      'open', greatest(coalesce((v_daily->>'not_worked')::int, 0),
                       (select count(distinct collection_case_id) from carried))
    ),
    'work', public._collector_work(v_uid, v_day, v_day),
    'efforts', coalesce((select jsonb_agg(to_jsonb(efforts) order by created_at) from efforts), '[]'::jsonb),
    'carried', coalesce((select jsonb_agg(to_jsonb(carried) order by resident_name nulls last) from carried), '[]'::jsonb),
    'tasks_open_due', (select count(*) from tasks_open),
    'review', (select jsonb_build_object('note', r.note, 'reviewed_at', r.reviewed_at)
                 from collections_daily_review r where r.user_id = v_uid and r.review_date = v_day)
  ) into v_result;
  return v_result;
end $function$;
revoke all on function public.get_collector_day(date) from public, anon;
grant execute on function public.get_collector_day(date) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- c. Friday owner summary, with trends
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
  v_rep jsonb; v_prev jsonb; v_t jsonb; v_r jsonb; v_pt jsonb; v_pr jsonb;
  v_work jsonb; v_collector uuid;
  v_quiet text; v_untouched int; v_untouched_amt numeric;
  v_key text; v_title text; v_desc text;
  v_pd_change numeric;
begin
  v_rep := public._collector_report(v_start, v_end);
  v_prev := public._collector_report(v_start - 7, v_start - 3);
  v_t := v_rep->'totals'; v_r := v_rep->'results';
  v_pt := v_prev->'totals'; v_pr := v_prev->'results';

  -- Workdays this week with no collection attempt.
  select string_agg(to_char((d->>'d')::date, 'Dy'), ', ' order by (d->>'d')::date)
    into v_quiet
  from jsonb_array_elements(v_rep->'daily') d
  where extract(isodow from (d->>'d')::date) < 6 and coalesce((d->>'attempts')::int,0) = 0;

  -- Open accounts (not MasterCare) with a balance and no attempt in 14+ days.
  select count(*), coalesce(sum(cc.balance_due),0) into v_untouched, v_untouched_amt
  from collection_case cc
  left join payer_alias pa on pa.id = cc.payer_alias_id
  where cc.status <> 'closed' and coalesce(cc.balance_due,0) > 0
    and coalesce(pa.collections_track,'') <> 'mastercare'
    and not exists (select 1 from collection_effort e
                    where e.collection_case_id = cc.id
                      and e.contact_date > v_end - 14
                      and public.collection_effort_is_attempt(e.outcome, e.contact_method, e.notes));

  -- The collector: the active login whose primary role is accounting_manager and
  -- who logged the most attempts this week (by name). No one -> no work line.
  select up.id into v_collector
  from user_profile up
  join functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where fa.assigned_role = 'accounting_manager' and coalesce(up.is_active,false)
  order by (select count(*) from collection_effort e
            where e.contact_date between v_start and v_end
              and e.performed_by = coalesce(nullif(trim(up.display_name),''),
                    nullif(trim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''), up.email)) desc,
           up.id
  limit 1;
  if v_collector is not null then
    v_work := public._collector_work(v_collector, v_start, v_end);
  end if;

  v_pd_change := (v_r->>'past_due_end')::numeric - (v_r->>'past_due_start')::numeric;

  v_key := 'collections_weekly_summary:' || v_start::text;
  v_title := 'Collections week of ' || to_char(v_start,'Mon DD') || ': '
             || (v_t->>'attempts') || ' attempts on ' || (v_t->>'accounts') || ' accounts';
  v_desc := (v_t->>'attempts') || ' collection attempts (' || (v_t->>'calls') || ' calls, '
         || (v_t->>'promises') || ' promises to pay) on ' || (v_t->>'days_with_attempts') || ' of '
         || (v_t->>'workdays') || ' workdays; the week before: ' || (v_pt->>'attempts') || ' attempts. '
         || case when v_quiet is null then 'Attempts were logged every workday. '
                 else 'No attempts on: ' || v_quiet || '. ' end
         || 'Queue: ' || (v_t->>'items_worked') || ' of ' || (v_t->>'items_due') || ' items worked, '
         || (v_t->>'items_skipped') || ' closed with a reason, ' || (v_t->>'items_not_worked') || ' not worked. '
         || 'Collected $' || to_char((v_r->>'collected')::numeric,'FM999,999,990')
         || ' (week before $' || to_char((v_pr->>'collected')::numeric,'FM999,999,990') || '), $'
         || to_char((v_r->>'collected_after_attempt')::numeric,'FM999,999,990') || ' of it after an attempt. '
         || 'Past due $' || to_char((v_r->>'past_due_start')::numeric,'FM999,999,990') || ' -> $'
         || to_char((v_r->>'past_due_end')::numeric,'FM999,999,990')
         || case when v_pd_change > 0 then ' (up $' || to_char(v_pd_change,'FM999,999,990') || ')'
                 when v_pd_change < 0 then ' (down $' || to_char(-v_pd_change,'FM999,999,990') || ')'
                 else ' (no change)' end || '. '
         || v_untouched || ' open accounts ($' || to_char(v_untouched_amt,'FM999,999,990')
         || ') have had no attempt in 14+ days. '
         || case when v_work is null then ''
                 else 'Other work: ' || (v_work->>'payments_posted') || ' payments posted ($'
                   || to_char((v_work->>'payments_posted_amount')::numeric,'FM999,999,990') || '), '
                   || (v_work->>'invoice_adjustments') || ' invoice adjustments, '
                   || (v_work->>'tasks_closed') || ' tasks closed. ' end
         || 'MasterCare is reported separately and not credited.';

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

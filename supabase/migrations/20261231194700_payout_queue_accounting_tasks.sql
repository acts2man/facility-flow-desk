-- Payout queues create accounting tasks (owner request 2026-12-30).
--
-- Whenever something new lands in one of the payout queues, accounting gets a task to go and pay it
-- (or bill and collect it). Four queues:
--   placement   = a new placement_payout record (Payroll > Placement Payouts): collect the placement fee
--                 from the home's company to Sac Senior Placement, pay the agent line(s), pay any outside
--                 company. One task per placement.
--   outside     = new bills for an outside placement (Placement > Outside Placements): send the bill(s) to
--                 the outside facility and collect. One task per outside placement.
--   maintenance = a home maintenance-log row that now owes a vendor (Payroll > Maintenance Payouts). One
--                 task per row (skipped when "Send to accounting to pay" already made its own task).
--   transport   = a ride that lands on Payroll > Transportation Payouts. One task per pay period
--                 (rides 1-15 paid on the 20th, rides 16-end paid on the 5th); each new ride refreshes it.
--
-- Who gets it: every ACTIVE login holding the accounting_manager role (primary or backup), not excluded
-- from task assignment, and - for the three Payroll pages - only if that login can open the page
-- (a payout_page_grant row for it, or app_manager / executive_director / office_manager, the
-- can_use_payout_page() rule). Copies are shared: when one person marks hers done, the others close.
-- Nobody found -> the existing accounting fallback seat (coverage_lapse_accounting_assignee()).
--
-- Each task closes by itself once the queue item is settled (every line paid, bills paid or void, row
-- marked paid, every ride in the period paid). Cancelled placements / cancelled maintenance rows cancel it.
--
-- Replaced calendar tasks: the weekly recurring template "Process all placement fees from the LLCs to Sac
-- Senior Placement ..." is PAUSED (weekly copies are never auto-cancelled; open copies stay as they are),
-- and generate_transportation_payment_tasks() (the 1st / 15th "Pay transportation" job) now creates
-- nothing. Its open copies are left alone.
--
-- One-time catch-up at the end: items already in a queue today get their task.
--
-- Writes task and task_event rows only (plus pausing one recurring template). It never changes a payout
-- amount, payment, invoice, billing profile or any payout record. Every trigger wraps its work in its own
-- exception block and only raises a WARNING, so a ride, payout or maintenance save always goes through.
set local lock_timeout = '3s';

-- One open copy per person per queue item.
create unique index if not exists uq_task_payout_queue_open
  on public.task (source_entity_type, source_entity_id, assigned_to)
  where task_type = 'payout_queue' and status in ('pending', 'rework', 'submitted');

-- ---------------------------------------------------------------------------------------------------
-- Recipients
-- ---------------------------------------------------------------------------------------------------
create or replace function public.payout_queue_recipients(p_page text)
returns setof uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_found boolean := false;
  v_id uuid;
begin
  for v_id in
    select distinct up.id
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and (public.normalize_role(fa.assigned_role) = 'accounting_manager'
            or exists (select 1 from jsonb_array_elements_text(
                         case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
                        where public.normalize_role(ar.r) = 'accounting_manager'))
       and (p_page = 'outside'
            or exists (select 1 from public.payout_page_grant g where g.user_id = up.id and g.page = p_page)
            or public.normalize_role(fa.assigned_role) in ('app_manager', 'executive_director', 'office_manager')
            or exists (select 1 from jsonb_array_elements_text(
                         case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) ar(r)
                        where public.normalize_role(ar.r) in ('app_manager', 'executive_director', 'office_manager')))
     order by up.id
  loop
    v_found := true;
    return next v_id;
  end loop;
  if not v_found then
    select a.user_id into v_id from public.coverage_lapse_accounting_assignee() a(user_id, is_fallback) limit 1;
    if v_id is not null then return next v_id; end if;
  end if;
end;
$fn$;
revoke all on function public.payout_queue_recipients(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Shared helpers: create copies, refresh text, close copies
-- ---------------------------------------------------------------------------------------------------
create or replace function public.payout_queue_task_create(p_page text, p_entity_type text, p_entity_id uuid,
                                                          p_title text, p_desc text, p_due date, p_facility uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare v_user uuid; v_task uuid; v_n integer := 0;
begin
  for v_user in select * from public.payout_queue_recipients(p_page) loop
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type, department,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             facility_id, last_activity_at)
    values (p_title, p_desc,
            'Everything listed is paid (or billed and collected) on the payout page. The task closes by itself once the page shows it settled; you can also Mark done.',
            p_due, 'normal', 'auto', 'payout_queue', 'accounting',
            v_user, null, v_user, 'pending', p_entity_type, p_entity_id, p_facility, now())
    on conflict do nothing
    returning id into v_task;
    if v_task is not null then
      insert into public.task_event (task_id, event, to_status, actor_id, detail)
      values (v_task, 'created', 'pending', null, 'New item in the payout queue');
      v_n := v_n + 1;
    end if;
    v_task := null;
  end loop;
  return v_n;
end;
$fn$;
revoke all on function public.payout_queue_task_create(text, text, uuid, text, text, date, uuid) from public, anon, authenticated;

create or replace function public.payout_queue_task_open(p_entity_type text, p_entity_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.task t
                  where t.task_type = 'payout_queue' and t.source_entity_type = p_entity_type
                    and t.source_entity_id = p_entity_id and t.status in ('pending', 'rework', 'submitted'));
$fn$;
revoke all on function public.payout_queue_task_open(text, uuid) from public, anon, authenticated;

create or replace function public.payout_queue_task_refresh(p_entity_type text, p_entity_id uuid, p_title text, p_desc text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  update public.task t
     set title = p_title, description = p_desc, updated_at = now()
   where t.task_type = 'payout_queue' and t.source_entity_type = p_entity_type and t.source_entity_id = p_entity_id
     and t.status in ('pending', 'rework', 'submitted')
     and (t.title is distinct from p_title or t.description is distinct from p_desc);
end;
$fn$;
revoke all on function public.payout_queue_task_refresh(text, uuid, text, text) from public, anon, authenticated;

-- p_status: 'approved' (settled) or 'cancelled' (the item went away).
create or replace function public.payout_queue_task_close(p_entity_type text, p_entity_id uuid, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare r record; v_now timestamptz := now();
begin
  for r in
    select t.id, t.status from public.task t
     where t.task_type = 'payout_queue' and t.source_entity_type = p_entity_type and t.source_entity_id = p_entity_id
       and t.status in ('pending', 'rework', 'submitted')
     for update
  loop
    update public.task
       set status = p_status, closed_at = coalesce(closed_at, v_now),
           reviewed_at = case when p_status = 'approved' then coalesce(reviewed_at, v_now) else reviewed_at end,
           review_note = p_note, last_activity_at = v_now, updated_at = v_now
     where id = r.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (r.id, p_status, r.status, p_status, null, p_note);
    update public.system_alert a set resolved_at = v_now, resolved_by = 'payout_queue_task_close'
     where a.resolved_at is null
       and ((a.source_entity_type = 'task' and a.source_entity_id = r.id::text) or a.task_id = r.id);
  end loop;
end;
$fn$;
revoke all on function public.payout_queue_task_close(text, uuid, text, text) from public, anon, authenticated;

-- One person marks her copy done -> the other copies close too.
create or replace function public.task_close_payout_queue_siblings()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare v_name text; v_closer uuid := coalesce(auth.uid(), new.assigned_to);
begin
  select nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), '') into v_name
    from public.user_profile up where up.id = v_closer;
  perform public.payout_queue_task_close(new.source_entity_type, new.source_entity_id, 'approved',
                                         'Closed automatically - done by ' || coalesce(v_name, 'a teammate'));
  return null;
end;
$fn$;
revoke all on function public.task_close_payout_queue_siblings() from public, anon, authenticated;

drop trigger if exists trg_task_close_payout_queue_siblings on public.task;
create trigger trg_task_close_payout_queue_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'payout_queue' and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.task_close_payout_queue_siblings();

create or replace function public.payout_queue_money(p numeric)
returns text language sql immutable set search_path = public, pg_temp as $fn$
  select '$' || to_char(coalesce(p, 0), 'FM999,999,990.00');
$fn$;
revoke all on function public.payout_queue_money(numeric) from public, anon;

-- ---------------------------------------------------------------------------------------------------
-- Placement payouts
-- ---------------------------------------------------------------------------------------------------
create or replace function public.payout_queue_placement_sync(p_payout_id uuid, p_create boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  p public.placement_payout; v_name text; v_home text; v_fee text; v_lines text := ''; v_company text := '';
  v_title text; v_desc text; v_ready date; v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_open boolean; v_any boolean; v_facility uuid; r record;
begin
  select * into p from public.placement_payout where id = p_payout_id;
  if not found then return; end if;
  if p.status = 'cancelled' then
    perform public.payout_queue_task_close('placement_payout', p.id, 'cancelled', 'The placement payout was cancelled.');
    return;
  end if;

  select nullif(btrim(coalesce(x.first_name, '') || ' ' || coalesce(x.last_name, '')), '') into v_name
    from public.resident x where x.id = p.resident_id;
  v_ready := p.move_in_date + public.placement_payout_hold_days();

  select fi.facility_id,
         'Home ' || coalesce(fi.home_number, '?') || ' ' || regexp_replace(coalesce(fi.facility_name, ''), '^#\d+\s*', ''),
         case fi.state
           when 'owed' then coalesce(l.name, fi.payer_llc_id, 'the home''s company') || ' pays Sac Senior Placement '
                            || public.payout_queue_money(fi.fee_amount) || ' (not paid yet)'
           when 'paid' then coalesce(l.name, fi.payer_llc_id, 'the home''s company') || ' paid Sac Senior Placement '
                            || public.payout_queue_money(fi.fee_amount) || ' (done)'
           when 'waiting_for_rate' then 'Fee not priced yet - waiting for the resident''s billing profile'
           when 'needs_terms' then 'Fee terms not set for this kind of home - check the page'
           else 'Fee needs review - check the page' end
    into v_facility, v_home, v_fee
    from public.placement_fee_item fi left join public.llc l on l.llc_id = fi.payer_llc_id
   where fi.payout_id = p.id
   order by fi.created_at limit 1;

  for r in select payee, amount, (check_register_id is not null or contractor_payment_id is not null) paid
             from public.placement_payout_line where payout_id = p.id order by payee loop
    v_lines := v_lines || E'\n- Pay ' || r.payee || ' ' || public.payout_queue_money(r.amount)
               || case when r.paid then ' (done)' else ' (not paid yet)' end;
  end loop;
  for r in select company_name, amount, state from public.placement_company_item where payout_id = p.id loop
    v_company := v_company || E'\n- Pay the outside company ' || r.company_name
                 || coalesce(' ' || public.payout_queue_money(r.amount), '')
                 || case r.state when 'paid' then ' (done)' when 'needs_terms' then ' (terms not set yet)'
                                 when 'requested' then ' (invoice requested)' when 'invoice_received' then ' (invoice received)'
                                 else ' (ready to pay)' end;
  end loop;

  v_title := 'Placement payout: ' || coalesce(v_name, 'a new resident') || ' (moved in '
             || to_char(p.move_in_date, 'FMMon FMDD') || ')';
  v_desc := coalesce(v_name, 'A resident') || ' moved in on ' || to_char(p.move_in_date, 'FMMon FMDD, YYYY')
            || coalesce(' at ' || v_home, '') || '. Payouts are ready on ' || to_char(v_ready, 'FMMon FMDD')
            || ' (8 days after move-in).'
            || case when p.status = 'needs_review' then E'\n\nThis placement needs review first (the lead''s source or agent is not clear). Open the page and use "Recheck from lead card".'
                    when p.status = 'cancel_review' then E'\n\nThe resident left early or the move-in changed: the page asks to confirm cancelled or restore before anything is paid.'
                    else '' end
            || E'\n\nTo do on Payroll > Placement Payouts (/placement-payouts):'
            || E'\n- Placement fee: ' || coalesce(v_fee, 'not created yet - check the page')
            || v_lines || v_company
            || E'\n\nThis task closes by itself once every line on the page shows paid.';

  v_open := public.payout_queue_task_open('placement_payout', p.id);
  if v_open then
    perform public.payout_queue_task_refresh('placement_payout', p.id, v_title, v_desc);
  elsif p_create then
    perform public.payout_queue_task_create('placement', 'placement_payout', p.id, v_title, v_desc,
                                            greatest(v_ready, v_today), v_facility);
  end if;

  -- Settled = something exists to settle and nothing is left open.
  select (exists (select 1 from public.placement_payout_line where payout_id = p.id)
          or exists (select 1 from public.placement_company_item where payout_id = p.id)
          or exists (select 1 from public.placement_fee_item where payout_id = p.id))
    into v_any;
  if v_any
     and p.status = 'active'
     and not exists (select 1 from public.placement_payout_line where payout_id = p.id
                      and check_register_id is null and contractor_payment_id is null)
     and not exists (select 1 from public.placement_company_item where payout_id = p.id and state <> 'paid')
     and not exists (select 1 from public.placement_fee_item where payout_id = p.id and state <> 'paid') then
    perform public.payout_queue_task_close('placement_payout', p.id, 'approved',
                                           'Closed automatically - every line on Placement Payouts is paid.');
  end if;
end;
$fn$;
revoke all on function public.payout_queue_placement_sync(uuid, boolean) from public, anon, authenticated;

create or replace function public.payout_queue_placement_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  begin
    if tg_table_name = 'placement_payout' then
      perform public.payout_queue_placement_sync(new.id, tg_op = 'INSERT');
    else
      perform public.payout_queue_placement_sync(new.payout_id, false);
    end if;
  exception when others then
    raise warning 'payout_queue_placement_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;
revoke all on function public.payout_queue_placement_trigger() from public, anon, authenticated;

drop trigger if exists trg_payout_queue_placement on public.placement_payout;
create trigger trg_payout_queue_placement after insert or update on public.placement_payout
  for each row execute function public.payout_queue_placement_trigger();
drop trigger if exists trg_payout_queue_placement_line on public.placement_payout_line;
create trigger trg_payout_queue_placement_line after insert or update on public.placement_payout_line
  for each row execute function public.payout_queue_placement_trigger();
drop trigger if exists trg_payout_queue_placement_company on public.placement_company_item;
create trigger trg_payout_queue_placement_company after insert or update on public.placement_company_item
  for each row execute function public.payout_queue_placement_trigger();
drop trigger if exists trg_payout_queue_placement_fee on public.placement_fee_item;
create trigger trg_payout_queue_placement_fee after insert or update on public.placement_fee_item
  for each row execute function public.payout_queue_placement_trigger();

-- ---------------------------------------------------------------------------------------------------
-- Outside placements (bill and collect from outside facilities)
-- ---------------------------------------------------------------------------------------------------
create or replace function public.payout_queue_outside_sync(p_placement uuid, p_create boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  op public.outside_placement; v_partner text; v_bills text := ''; v_title text; v_desc text; v_due date;
  v_today date := (now() at time zone 'America/Los_Angeles')::date; r record;
begin
  select * into op from public.outside_placement where id = p_placement;
  if not found then return; end if;
  select name into v_partner from public.outside_placement_partner where id = op.partner_id;

  if not exists (select 1 from public.outside_placement_bill b where b.placement_id = op.id and b.status = 'open') then
    if exists (select 1 from public.outside_placement_bill b where b.placement_id = op.id and b.status = 'paid') then
      perform public.payout_queue_task_close('outside_placement', op.id, 'approved',
                                             'Closed automatically - every bill is paid or void.');
    else
      perform public.payout_queue_task_close('outside_placement', op.id, 'cancelled',
                                             'Closed automatically - the bills were voided.');
    end if;
    return;
  end if;

  for r in select number, amount, balance, due_date, status, sent_at from public.outside_placement_bill
            where placement_id = op.id and status <> 'void' order by installment_no loop
    v_bills := v_bills || E'\n- Bill ' || coalesce(r.number, '') || ': ' || public.payout_queue_money(r.amount)
               || ', due ' || to_char(r.due_date, 'FMMon FMDD')
               || case when r.status = 'paid' then ' (paid)'
                       when r.sent_at is null then ' (not sent yet, ' || public.payout_queue_money(r.balance) || ' owed)'
                       else ' (sent, ' || public.payout_queue_money(r.balance) || ' still owed)' end;
  end loop;
  select min(due_date) into v_due from public.outside_placement_bill where placement_id = op.id and status = 'open';

  v_title := 'Bill and collect placement fee: ' || coalesce(v_partner, 'outside facility') || ' ('
             || coalesce(nullif(btrim(op.resident_name), ''), 'resident') || ')';
  v_desc := coalesce(v_partner, 'An outside facility') || ' owes Sac Senior Placement a placement fee for '
            || coalesce(nullif(btrim(op.resident_name), ''), 'a resident') || ' (moved in '
            || coalesce(to_char(op.move_in_date, 'FMMon FMDD, YYYY'), 'date not set') || ').'
            || E'\n\nOn Placement > Outside Placements (/outside-placements): send each bill, then record each payment when it comes in.'
            || v_bills
            || E'\n\nThis task closes by itself once every bill is paid or void.';

  if public.payout_queue_task_open('outside_placement', op.id) then
    perform public.payout_queue_task_refresh('outside_placement', op.id, v_title, v_desc);
  elsif p_create then
    perform public.payout_queue_task_create('outside', 'outside_placement', op.id, v_title, v_desc,
                                            greatest(coalesce(v_due, v_today), v_today), null);
  end if;
end;
$fn$;
revoke all on function public.payout_queue_outside_sync(uuid, boolean) from public, anon, authenticated;

create or replace function public.payout_queue_outside_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  begin
    perform public.payout_queue_outside_sync(new.placement_id, tg_op = 'INSERT' and new.status = 'open');
  exception when others then
    raise warning 'payout_queue_outside_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;
revoke all on function public.payout_queue_outside_trigger() from public, anon, authenticated;

drop trigger if exists trg_payout_queue_outside_bill on public.outside_placement_bill;
create trigger trg_payout_queue_outside_bill after insert or update on public.outside_placement_bill
  for each row execute function public.payout_queue_outside_trigger();

-- ---------------------------------------------------------------------------------------------------
-- Maintenance log rows that owe a vendor
-- ---------------------------------------------------------------------------------------------------
create or replace function public.payout_queue_maintenance_in_queue(m public.facility_maintenance)
returns boolean language sql immutable set search_path = public, pg_temp as $fn$
  select m.invoice_amount is not null and m.invoice_amount > 0 and not coalesce(m.paid, false)
     and coalesce(m.status, '') <> 'cancelled';
$fn$;
revoke all on function public.payout_queue_maintenance_in_queue(public.facility_maintenance) from public, anon;

create or replace function public.payout_queue_maintenance_sync(p_id uuid, p_create boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  m public.facility_maintenance; v_home text; v_who text; v_title text; v_desc text;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  select * into m from public.facility_maintenance where id = p_id;
  if not found then return; end if;

  if not public.payout_queue_maintenance_in_queue(m) then
    if coalesce(m.paid, false) then
      perform public.payout_queue_task_close('facility_maintenance', m.id, 'approved',
                                             'Closed automatically - marked paid.');
    else
      perform public.payout_queue_task_close('facility_maintenance', m.id, 'cancelled',
                                             'Closed automatically - nothing is owed on this record any more.');
    end if;
    return;
  end if;

  -- "Send to accounting to pay" already made its own open Pay vendor task: do not make a second.
  if m.pay_task_id is not null and exists (select 1 from public.task t where t.id = m.pay_task_id
                                            and t.status in ('pending', 'rework', 'submitted')) then
    return;
  end if;

  select 'Home ' || coalesce(f.home_number::text, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')
    into v_home from public.facility f where f.id = m.facility_id;
  v_who := coalesce(nullif(btrim(m.vendor_name), ''), (select name from public.vendor where id = m.vendor_id), 'the vendor');
  v_title := 'Pay maintenance vendor: ' || v_who || ' ' || public.payout_queue_money(m.invoice_amount)
             || ' (' || coalesce(v_home, 'a home') || ')';
  v_desc := v_who || ' is owed ' || public.payout_queue_money(m.invoice_amount) || ' for ' || coalesce(v_home, 'a home')
            || coalesce(' (' || nullif(btrim(m.item_equipment), '') || ')', '')
            || coalesce(E'\nInvoice number: ' || nullif(btrim(m.invoice_number), ''), '')
            || E'\n\nPay it, then press Mark paid on Payroll > Maintenance Payouts (/maintenance-payouts) with how and when it was paid. '
            || 'The vendor invoice is on the maintenance record (Home > Operations > Maintenance).'
            || E'\n\nThis task closes by itself once the row is marked paid.';

  if public.payout_queue_task_open('facility_maintenance', m.id) then
    perform public.payout_queue_task_refresh('facility_maintenance', m.id, v_title, v_desc);
  elsif p_create then
    perform public.payout_queue_task_create('maintenance', 'facility_maintenance', m.id, v_title, v_desc,
                                            v_today + 3, m.facility_id);
  end if;
end;
$fn$;
revoke all on function public.payout_queue_maintenance_sync(uuid, boolean) from public, anon, authenticated;

create or replace function public.payout_queue_maintenance_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  begin
    perform public.payout_queue_maintenance_sync(new.id,
      public.payout_queue_maintenance_in_queue(new)
      and (tg_op = 'INSERT' or not public.payout_queue_maintenance_in_queue(old)));
  exception when others then
    raise warning 'payout_queue_maintenance_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;
revoke all on function public.payout_queue_maintenance_trigger() from public, anon, authenticated;

drop trigger if exists trg_payout_queue_maintenance on public.facility_maintenance;
create trigger trg_payout_queue_maintenance after insert or update on public.facility_maintenance
  for each row execute function public.payout_queue_maintenance_trigger();

-- "Send to accounting to pay" on a maintenance row: the live body plus one check, so it does not make a
-- second task when the queue task above is already open for that row.
create or replace function public.maintenance_log_request_payment(p_log_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  m public.facility_maintenance; v_home text; v_who text; v_acct uuid; v_fallback boolean; v_task uuid; v_desc text;
begin
  if not coalesce(public.can_use_facility_ops_records(), false) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select * into m from public.facility_maintenance where id = p_log_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That maintenance record was not found.'); end if;
  if m.pay_task_id is not null and exists (select 1 from public.task where id = m.pay_task_id) then
    return jsonb_build_object('ok', true, 'task_id', m.pay_task_id, 'already', true);
  end if;
  select t.id into v_task from public.task t
   where t.task_type = 'payout_queue' and t.source_entity_type = 'facility_maintenance' and t.source_entity_id = m.id
     and t.status in ('pending', 'rework', 'submitted')
   order by t.created_at limit 1;
  if v_task is not null then
    return jsonb_build_object('ok', true, 'task_id', v_task, 'already', true);
  end if;
  if coalesce(m.paid, false) then
    return jsonb_build_object('ok', false, 'error', 'This invoice is already marked paid.');
  end if;
  if m.invoice_amount is null or m.invoice_amount <= 0 or m.invoice_amount > 100000 then
    return jsonb_build_object('ok', false, 'error', 'Type the invoice amount first (more than $0, at most $100,000).');
  end if;

  select 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')
    into v_home from public.facility f where f.id = m.facility_id;
  v_who := coalesce(nullif(btrim(m.vendor_name), ''), (select name from public.vendor where id = m.vendor_id), 'the vendor');
  select a.user_id, a.is_fallback into v_acct, v_fallback from public.coverage_lapse_accounting_assignee() a(user_id, is_fallback) limit 1;

  v_desc := 'Maintenance says ' || v_who || ' is owed $' || to_char(m.invoice_amount, 'FM999,990.00') || ' for ' || coalesce(v_home, 'a home')
    || coalesce(' (' || nullif(btrim(m.item_equipment), '') || ')', '')
    || coalesce(E'\nInvoice number: ' || nullif(btrim(m.invoice_number), ''), '')
    || coalesce(E'\nHow to pay: ' || nullif(btrim(m.payment_method), ''), '')
    || coalesce(E'\nFunding source: ' || nullif(btrim(m.funding_source), ''), '')
    || E'\n\nThe vendor invoice is attached to the maintenance record (Home > Operations > Maintenance, open the row). '
    || 'After paying, tick "Invoice paid" on that row and attach the payment screenshot (Zelle confirmation or check image).';

  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           facility_id, source_entity_type, source_entity_id)
  values ('task', 'Pay vendor: ' || v_who || ' $' || to_char(m.invoice_amount, 'FM999,990.00') || ' (' || coalesce(v_home, 'maintenance log') || ')',
          v_desc,
          'The vendor is paid, the maintenance row is marked paid, and the payment proof is attached to it.',
          (now() at time zone 'America/Los_Angeles')::date + 3, v_acct, public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          m.facility_id, 'facility_maintenance', m.id)
  returning id into v_task;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', public.effective_actor_uuid(auth.uid()),
          'Pay the vendor, from the maintenance log' || case when coalesce(v_fallback, false) then ' (no accounting login found; sent to the owner seat)' else '' end);
  update public.facility_maintenance set pay_task_id = v_task where id = m.id;
  return jsonb_build_object('ok', true, 'task_id', v_task, 'already', false);
end $fn$;
revoke all on function public.maintenance_log_request_payment(uuid) from public, anon;
grant execute on function public.maintenance_log_request_payment(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Transportation rides (one task per pay period)
-- ---------------------------------------------------------------------------------------------------
create or replace function public.payout_queue_transport_sync(p_ride_date date, p_create boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_start date; v_end date; v_pay date; v_key uuid; v_n integer; v_total numeric; v_no_payer integer;
  v_title text; v_desc text; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if p_ride_date is null then return; end if;
  select period_start, period_end, pay_on into v_start, v_end, v_pay from public.transport_payout_period(p_ride_date);
  v_key := md5('transport_payout_period:' || v_start)::uuid;

  select count(*) filter (where payout_status = 'unpaid'),
         coalesce(sum(payout_amount) filter (where payout_status = 'unpaid'), 0),
         count(*) filter (where payout_status = 'payer_not_set')
    into v_n, v_total, v_no_payer
    from public.resident_transportation
   where appointment_date between v_start and v_end and payout_status in ('unpaid', 'payer_not_set');

  if coalesce(v_n, 0) + coalesce(v_no_payer, 0) = 0 then
    perform public.payout_queue_task_close('transport_payout_period', v_key, 'approved',
                                           'Closed automatically - every ride in this period is paid.');
    return;
  end if;

  v_title := 'Pay transportation: rides ' || to_char(v_start, 'FMMon FMDD') || '-' || to_char(v_end, 'FMDD')
             || ' (pay on ' || to_char(v_pay, 'FMMon FMDD') || ')';
  v_desc := 'Rides done ' || to_char(v_start, 'FMMon FMDD') || ' through ' || to_char(v_end, 'FMMon FMDD')
            || ' are paid on ' || to_char(v_pay, 'FMDay, FMMon FMDD') || '.'
            || E'\n\nWaiting now: ' || v_n || ' ride(s), ' || public.payout_queue_money(v_total) || ' to pay.'
            || case when v_no_payer > 0 then E'\n' || v_no_payer || ' more ride(s) still need "who pays" set on the resident''s Transportation tab.' else '' end
            || E'\n\nPay them on Payroll > Transportation Payouts (/transportation-payouts). Before paying, check the Check Register '
            || '(Transportation category) so no ride is paid twice.'
            || E'\n\nThis task updates as rides are added and closes by itself once every ride in this period is paid.';

  if public.payout_queue_task_open('transport_payout_period', v_key) then
    perform public.payout_queue_task_refresh('transport_payout_period', v_key, v_title, v_desc);
  elsif p_create then
    perform public.payout_queue_task_create('transportation', 'transport_payout_period', v_key, v_title, v_desc,
                                            greatest(v_pay, v_today), null);
  end if;
end;
$fn$;
revoke all on function public.payout_queue_transport_sync(date, boolean) from public, anon, authenticated;

create or replace function public.payout_queue_transport_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare v_new_in boolean := false; v_old_in boolean := false;
begin
  begin
    if tg_op <> 'DELETE' then v_new_in := new.payout_status in ('unpaid', 'payer_not_set'); end if;
    if tg_op <> 'INSERT' then v_old_in := old.payout_status in ('unpaid', 'payer_not_set'); end if;
    if tg_op <> 'INSERT' and v_old_in
       and (tg_op = 'DELETE' or not v_new_in or old.appointment_date is distinct from new.appointment_date) then
      perform public.payout_queue_transport_sync(old.appointment_date, false);
    end if;
    if v_new_in then
      perform public.payout_queue_transport_sync(new.appointment_date,
        tg_op = 'INSERT' or not v_old_in
        or (select period_start from public.transport_payout_period(old.appointment_date))
           is distinct from (select period_start from public.transport_payout_period(new.appointment_date)));
    end if;
  exception when others then
    raise warning 'payout_queue_transport_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;
revoke all on function public.payout_queue_transport_trigger() from public, anon, authenticated;

drop trigger if exists trg_payout_queue_transport on public.resident_transportation;
create trigger trg_payout_queue_transport after insert or update or delete on public.resident_transportation
  for each row execute function public.payout_queue_transport_trigger();

-- The 1st / 15th calendar job is replaced by the queue task above. Same signature, so the cron job keeps
-- running and simply creates nothing.
create or replace function public.generate_transportation_payment_tasks(p_dry_run boolean default false, p_date date default null)
returns table(action text, title text, due_date date)
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  return query select 'retired: rides on Transportation Payouts now create the accounting task'::text, null::text, null::date;
end;
$fn$;
revoke all on function public.generate_transportation_payment_tasks(boolean, date) from public, anon;

-- The weekly "Process all placement fees ..." template is replaced by the per-placement task above.
update public.recurring_task_template
   set is_paused = true
 where id = '9bc3f61b-c905-4ae6-9215-d4690aa8704e'
   and not is_paused;

-- ---------------------------------------------------------------------------------------------------
-- One-time catch-up: items already in a queue get their task now.
-- ---------------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select id from public.placement_payout where status in ('active', 'needs_review', 'cancel_review') loop
    perform public.payout_queue_placement_sync(r.id, true);
  end loop;
  for r in select distinct placement_id from public.outside_placement_bill where status = 'open' loop
    perform public.payout_queue_outside_sync(r.placement_id, true);
  end loop;
  for r in select id from public.facility_maintenance
            where invoice_amount > 0 and not coalesce(paid, false) and coalesce(status, '') <> 'cancelled' loop
    perform public.payout_queue_maintenance_sync(r.id, true);
  end loop;
  for r in select distinct (select period_start from public.transport_payout_period(appointment_date)) d
             from public.resident_transportation where payout_status in ('unpaid', 'payer_not_set')
              and appointment_date is not null loop
    perform public.payout_queue_transport_sync(r.d, true);
  end loop;
end $$;

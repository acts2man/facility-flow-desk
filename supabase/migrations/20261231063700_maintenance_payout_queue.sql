-- Maintenance payout queue: every unpaid vendor bill (pest control, HVAC, appliances, ...) in one list for the payout seats,
-- with how each vendor is paid as a real choice.
--
-- 1. maintenance_vendor.pay_method: the usual way that vendor is paid (zelle / check / ach / card / cash / other; NULL = not set).
--    Seeded from the existing payment notes: CJ the bug guy, Tru Solution Pest Control, Jose Resendiz = zelle; Cesar Salas = check.
--    Changed with maintenance_vendor_set_pay_method (Maintenance members, leadership, payout seats).
-- 2. facility_maintenance gains maint_vendor_id (which maintenance vendor did the job; the log screen fills the name and the pay
--    method from it), pay_reference (Zelle confirmation / check number), paid_at, paid_by.
-- 3. maintenance_vendor_bill (the bill made by "Vendor finished: send bill") gains paid_at, paid_by, pay_method, pay_date,
--    pay_reference. Before this a bill had no way to be marked paid.
-- 4. maintenance_vendor_pick_list(): the vendor list for the maintenance log's picker (log seats, routing seats, payout seats).
-- 5. maintenance_payout_queue(p_paid_days): unpaid log rows with an amount + unpaid vendor bills, and (optionally) the ones paid
--    in the last N days. Gate: maintenance_payout_can_use() = can_run_payout() on an active login (app_manager, executive_director,
--    office_manager) - the same seats as the rest of the Payroll menu.
-- 6. maintenance_payout_mark_paid(kind, id, method, pay_date, reference, dry_run default true): records that the vendor was paid
--    (outside the CRM) and closes the linked "Pay vendor" task. maintenance_payout_reopen(kind, id, reason) undoes a mistake.
--
-- This is a RECORD of a payment made outside the CRM (Zelle, check). It writes no check_register, contractor_payment, bank,
-- invoice or resident billing row, and touches no caregiver payout. All functions SECURITY DEFINER, PUBLIC and anon revoked.

set local lock_timeout = '3s';

alter table public.maintenance_vendor add column if not exists pay_method text;
alter table public.maintenance_vendor drop constraint if exists maintenance_vendor_pay_method_check;
alter table public.maintenance_vendor add constraint maintenance_vendor_pay_method_check
  check (pay_method is null or pay_method in ('zelle', 'check', 'ach', 'card', 'cash', 'other'));

update public.maintenance_vendor set pay_method = 'zelle'
 where pay_method is null and lower(name) in ('cj the bug guy', 'tru solution pest control', 'jose resendiz');
update public.maintenance_vendor set pay_method = 'check'
 where pay_method is null and lower(name) = 'cesar salas';

alter table public.facility_maintenance add column if not exists maint_vendor_id uuid references public.maintenance_vendor(id) on delete set null;
alter table public.facility_maintenance add column if not exists pay_reference text;
alter table public.facility_maintenance add column if not exists paid_at timestamptz;
alter table public.facility_maintenance add column if not exists paid_by uuid;
comment on column public.facility_maintenance.maint_vendor_id is 'The maintenance vendor (maintenance_vendor) who did the job, if one was picked.';

alter table public.maintenance_vendor_bill add column if not exists paid_at timestamptz;
alter table public.maintenance_vendor_bill add column if not exists paid_by uuid;
alter table public.maintenance_vendor_bill add column if not exists pay_method text;
alter table public.maintenance_vendor_bill add column if not exists pay_date date;
alter table public.maintenance_vendor_bill add column if not exists pay_reference text;

-- Who may use the payout queue: the Payroll seats, on an active login.
create or replace function public.maintenance_payout_can_use() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.can_run_payout(), false)
     and exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active is true)
$$;
revoke all on function public.maintenance_payout_can_use() from public, anon;
grant execute on function public.maintenance_payout_can_use() to authenticated, service_role;

create or replace function public.maintenance_pay_method_label(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case p when 'zelle' then 'Zelle' when 'check' then 'Check' when 'ach' then 'ACH / bank transfer'
                when 'card' then 'Card' when 'cash' then 'Cash' when 'other' then 'Other' else p end
$$;
revoke all on function public.maintenance_pay_method_label(text) from public, anon;
grant execute on function public.maintenance_pay_method_label(text) to authenticated, service_role;

-- Vendor list for the maintenance log picker and the queue.
create or replace function public.maintenance_vendor_pick_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not (coalesce(public.maintenance__can_route(), false) or coalesce(public.can_use_facility_ops_records(), false)
          or coalesce(public.maintenance_payout_can_use(), false)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'specialty', v.specialty, 'payment_note', v.payment_note,
      'pay_method', v.pay_method, 'contact_phone', v.contact_phone, 'is_active', v.is_active)
      order by v.sort_order, lower(v.name))
    from public.maintenance_vendor v where v.is_active), '[]'::jsonb);
end $fn$;
revoke all on function public.maintenance_vendor_pick_list() from public, anon;
grant execute on function public.maintenance_vendor_pick_list() to authenticated, service_role;

create or replace function public.maintenance_vendor_set_pay_method(p_vendor_id uuid, p_method text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_m text := nullif(lower(btrim(coalesce(p_method, ''))), '');
begin
  if not (coalesce(public.maintenance__can_route(), false) or coalesce(public.maintenance_payout_can_use(), false)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if v_m is not null and v_m not in ('zelle', 'check', 'ach', 'card', 'cash', 'other') then
    return jsonb_build_object('ok', false, 'error', 'Pick Zelle, Check, ACH, Card, Cash or Other.');
  end if;
  update public.maintenance_vendor set pay_method = v_m, updated_at = now() where id = p_vendor_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'That vendor was not found.'); end if;
  return jsonb_build_object('ok', true);
end $fn$;
revoke all on function public.maintenance_vendor_set_pay_method(uuid, text) from public, anon;
grant execute on function public.maintenance_vendor_set_pay_method(uuid, text) to authenticated, service_role;

-- The queue. p_paid_days > 0 also returns what was marked paid in the last N days (max 366).
create or replace function public.maintenance_payout_queue(p_paid_days integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare v_days integer := least(greatest(coalesce(p_paid_days, 0), 0), 366);
begin
  if not coalesce(public.maintenance_payout_can_use(), false) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(x order by (x->>'paid')::boolean, x->>'date' nulls last) from (
      select jsonb_build_object(
        'kind', 'log', 'id', m.id, 'facility_id', m.facility_id,
        'home', 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''),
        'vendor', coalesce(mv.name, nullif(btrim(m.vendor_name), ''), ve.display_name, ve.name, 'Vendor not named'),
        'maint_vendor_id', m.maint_vendor_id,
        'category', nullif(btrim(m.category), ''), 'what', coalesce(nullif(btrim(m.item_equipment), ''), nullif(btrim(m.problem_reported), '')),
        'invoice_number', nullif(btrim(m.invoice_number), ''), 'amount', m.invoice_amount,
        'date', coalesce(m.date_completed, m.date_reported, (m.created_at at time zone 'America/Los_Angeles')::date),
        'pay_method', coalesce(case when m.paid then m.payment_method end, mv.pay_method,
                               case when lower(btrim(coalesce(m.payment_method, ''))) in ('zelle','check','ach','card','cash','other')
                                    then lower(btrim(m.payment_method)) end),
        'pay_method_typed', case when not m.paid then nullif(btrim(m.payment_method), '') end,
        'payment_note', mv.payment_note, 'task_id', m.pay_task_id,
        'paid', coalesce(m.paid, false), 'pay_date', m.payment_date, 'pay_reference', m.pay_reference, 'paid_at', m.paid_at) as x
        from public.facility_maintenance m
        left join public.facility f on f.id = m.facility_id
        left join public.maintenance_vendor mv on mv.id = m.maint_vendor_id
        left join public.vendor ve on ve.id = m.vendor_id
       where m.invoice_amount > 0 and m.status <> 'cancelled'
         and (not coalesce(m.paid, false)
              or (v_days > 0 and coalesce(m.paid_at, m.payment_date::timestamptz, m.updated_at)
                                 >= now() - make_interval(days => v_days)))
      union all
      select jsonb_build_object(
        'kind', 'bill', 'id', b.id, 'facility_id', null,
        'home', coalesce((select string_agg(coalesce('Home ' || f2.home_number, 'No home') || ' $' || to_char((l->>'amount')::numeric, 'FM999,990.00'), ', ')
                            from jsonb_array_elements(b.lines) l left join public.facility f2 on f2.id = nullif(l->>'facility_id', '')::uuid), ''),
        'vendor', coalesce(mv.name, w.vendor_other_name, 'Vendor not named'), 'maint_vendor_id', w.maint_vendor_id,
        'category', 'Work order #' || w.order_no, 'what', nullif(btrim(b.note), ''),
        'invoice_number', null, 'amount', b.total, 'date', (b.created_at at time zone 'America/Los_Angeles')::date,
        'pay_method', coalesce(b.pay_method, mv.pay_method), 'pay_method_typed', null,
        'payment_note', mv.payment_note, 'task_id', b.task_id,
        'paid', b.paid_at is not null, 'pay_date', b.pay_date, 'pay_reference', b.pay_reference, 'paid_at', b.paid_at)
        from public.maintenance_vendor_bill b
        join public.maintenance_work_order w on w.id = b.work_order_id
        left join public.maintenance_vendor mv on mv.id = w.maint_vendor_id
       where b.total > 0 and (b.paid_at is null or (v_days > 0 and b.paid_at >= now() - make_interval(days => v_days)))
    ) q), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_payout_queue(integer) from public, anon;
grant execute on function public.maintenance_payout_queue(integer) to authenticated, service_role;

-- Close the linked "Pay vendor" task, if it is still open. Internal. It closes ONLY a task that is that record's own
-- "Pay vendor" task (made by maintenance_log_request_payment or maintenance_vendor_bill_record): same source entity,
-- plain auto task, title "Pay vendor: ...". A pay_task_id pointing anywhere else is ignored, so a hand-edited link can
-- never close an unrelated task (independent review finding).
create or replace function public.maintenance__close_pay_task(p_task uuid, p_entity_type text, p_entity_id uuid, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_from text;
begin
  if p_task is null or p_entity_id is null then return; end if;
  select status into v_from from public.task
   where id = p_task and task_type = 'task' and source = 'auto' and title like 'Pay vendor: %'
     and source_entity_type = p_entity_type and source_entity_id = p_entity_id
   for update;
  if v_from is null or v_from in ('approved', 'cancelled') then return; end if;
  update public.task set status = 'approved', closed_at = now(), reviewed_at = now(), review_note = p_note, updated_at = now()
   where id = p_task;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task, 'approved', v_from, 'approved', public.effective_actor_uuid(auth.uid()), p_note);
end $fn$;
revoke all on function public.maintenance__close_pay_task(uuid, text, uuid, text) from public, anon, authenticated;

create or replace function public.maintenance_payout_mark_paid(p_kind text, p_id uuid, p_method text, p_pay_date date,
  p_reference text default null, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_m text := lower(btrim(coalesce(p_method, ''))); v_ref text := nullif(btrim(coalesce(p_reference, '')), '');
  v_today date := (now() at time zone 'America/Los_Angeles')::date; v_actor uuid := public.effective_actor_uuid(auth.uid());
  m public.facility_maintenance; b public.maintenance_vendor_bill; v_note text;
begin
  if not coalesce(public.maintenance_payout_can_use(), false) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if v_m not in ('zelle', 'check', 'ach', 'card', 'cash', 'other') then
    return jsonb_build_object('ok', false, 'error', 'Pick how the vendor was paid.');
  end if;
  if p_pay_date is null or p_pay_date > v_today or p_pay_date < v_today - 730 then
    return jsonb_build_object('ok', false, 'error', 'Pick the date it was paid (today or earlier).');
  end if;
  if v_ref is not null and length(v_ref) > 80 then
    return jsonb_build_object('ok', false, 'error', 'Keep the confirmation or check number to 80 characters.');
  end if;
  if v_m = 'check' and v_ref is null then
    return jsonb_build_object('ok', false, 'error', 'Type the check number.');
  end if;
  v_note := 'Paid by ' || public.maintenance_pay_method_label(v_m) || ' on ' || to_char(p_pay_date, 'Mon DD, YYYY')
            || coalesce(' (' || v_ref || ')', '') || '. Marked on Maintenance Payouts.';

  if p_kind = 'log' then
    select * into m from public.facility_maintenance where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'That maintenance record was not found.'); end if;
    if coalesce(m.paid, false) then return jsonb_build_object('ok', false, 'error', 'This one is already marked paid.'); end if;
    if m.status = 'cancelled' then return jsonb_build_object('ok', false, 'error', 'This record is cancelled.'); end if;
    if m.invoice_amount is null or m.invoice_amount <= 0 then
      return jsonb_build_object('ok', false, 'error', 'This record has no amount owed.');
    end if;
    if coalesce(p_dry_run, true) then return jsonb_build_object('ok', true, 'dry_run', true, 'amount', m.invoice_amount, 'note', v_note); end if;
    update public.facility_maintenance
       set paid = true, payment_date = p_pay_date, payment_method = v_m, pay_reference = v_ref, paid_at = now(), paid_by = v_actor,
           -- An old typed "how to pay" text (e.g. "Zelle to ..., SSC Main account") is kept in the notes, never lost.
           notes = case when nullif(btrim(coalesce(m.payment_method, '')), '') is not null
                         and lower(btrim(m.payment_method)) not in ('zelle', 'check', 'ach', 'card', 'cash', 'other')
                        then concat_ws(E'\n', nullif(m.notes, ''), 'How to pay (typed before Mark paid): ' || btrim(m.payment_method))
                        else m.notes end,
           updated_at = now()
     where id = m.id;
    perform public.maintenance__close_pay_task(m.pay_task_id, 'facility_maintenance', m.id, v_note);
    return jsonb_build_object('ok', true, 'amount', m.invoice_amount);
  elsif p_kind = 'bill' then
    select * into b from public.maintenance_vendor_bill where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'That vendor bill was not found.'); end if;
    if b.paid_at is not null then return jsonb_build_object('ok', false, 'error', 'This one is already marked paid.'); end if;
    if coalesce(p_dry_run, true) then return jsonb_build_object('ok', true, 'dry_run', true, 'amount', b.total, 'note', v_note); end if;
    update public.maintenance_vendor_bill
       set paid_at = now(), paid_by = v_actor, pay_method = v_m, pay_date = p_pay_date, pay_reference = v_ref
     where id = b.id;
    perform public.maintenance__close_pay_task(b.task_id, 'maintenance_work_order', b.work_order_id, v_note);
    return jsonb_build_object('ok', true, 'amount', b.total);
  end if;
  return jsonb_build_object('ok', false, 'error', 'Unknown item.');
end $fn$;
revoke all on function public.maintenance_payout_mark_paid(text, uuid, text, date, text, boolean) from public, anon;
grant execute on function public.maintenance_payout_mark_paid(text, uuid, text, date, text, boolean) to authenticated, service_role;

-- Undo a "paid" marked by mistake. A reason is required; it is kept in the record's notes. The closed task stays closed
-- (on a log row it is unlinked, so Send to accounting can raise a new one).
create or replace function public.maintenance_payout_reopen(p_kind text, p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_r text := nullif(btrim(coalesce(p_reason, '')), ''); v_line text;
begin
  if not coalesce(public.maintenance_payout_can_use(), false) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if v_r is null or length(v_r) > 300 then return jsonb_build_object('ok', false, 'error', 'Say why (up to 300 characters).'); end if;
  v_line := to_char((now() at time zone 'America/Los_Angeles')::date, 'Mon DD, YYYY') || ': paid mark removed on Maintenance Payouts: ' || v_r;
  if p_kind = 'log' then
    update public.facility_maintenance
       set paid = false, payment_date = null, pay_reference = null, paid_at = null, paid_by = null,
           -- The closed Pay vendor task stays closed as history; unlinking it lets "Send to accounting to pay" make a new one.
           pay_task_id = null,
           notes = concat_ws(E'\n', nullif(notes, ''), v_line), updated_at = now()
     where id = p_id and paid;
  elsif p_kind = 'bill' then
    update public.maintenance_vendor_bill
       set paid_at = null, paid_by = null, pay_date = null, pay_reference = null,
           note = left(concat_ws(E'\n', nullif(note, ''), v_line), 500)
     where id = p_id and paid_at is not null;
  else
    return jsonb_build_object('ok', false, 'error', 'Unknown item.');
  end if;
  if not found then return jsonb_build_object('ok', false, 'error', 'That one is not marked paid.'); end if;
  return jsonb_build_object('ok', true);
end $fn$;
revoke all on function public.maintenance_payout_reopen(text, uuid, text) from public, anon;
grant execute on function public.maintenance_payout_reopen(text, uuid, text) to authenticated, service_role;

-- Fix: "Share PDF" / "Download PDF" on the maintenance repair list failed with
--   column "source_entity_id" is of type uuid but expression is of type text
-- maintenance_work_order_record() (vendor follow-up task) and maintenance_vendor_bill_record()
-- (pay-vendor task) inserted public.task.source_entity_id as <work order id>::text. The column is uuid.
-- Only change vs live: the `::text` cast is removed on those two inserts. Grants unchanged.
-- Nothing in billing/payments tables is touched.

create or replace function public.maintenance_work_order_record(p_vendor_id uuid, p_other_name text, p_task_ids uuid[], p_sent_via text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_key text := public.maintenance__vendor_key(p_other_name); v_ids uuid[]; v_ok int; v_order public.maintenance_work_order;
  v_name text; v_lines text; v_follow uuid;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_sent_via is null or p_sent_via not in ('download', 'share', 'print', 'email') then
    return jsonb_build_object('ok', false, 'error', 'Say how the work order was sent.');
  end if;
  if p_vendor_id is null and v_key is null then return jsonb_build_object('ok', false, 'error', 'Pick a vendor.'); end if;
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_task_ids, '{}'::uuid[])) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then return jsonb_build_object('ok', false, 'error', 'Pick at least one job.'); end if;
  if cardinality(v_ids) > 200 then return jsonb_build_object('ok', false, 'error', 'Too many jobs on one work order.'); end if;
  select count(*) into v_ok
    from public.maintenance__routes() s join public.task t on t.id = s.task_id
   where s.task_id = any(v_ids) and s.fixed_by = 'vendor' and t.status in ('pending', 'rework', 'submitted')
     and public.maintenance_review_scope_ok(t.facility_id)
     and ((p_vendor_id is not null and s.maint_vendor_id = p_vendor_id)
          or (p_vendor_id is null and s.maint_vendor_id is null and public.maintenance__vendor_key(s.vendor_other_name) = v_key));
  if v_ok <> cardinality(v_ids) then
    return jsonb_build_object('ok', false, 'error', 'Some of those jobs are no longer open for this vendor. Reload and try again.');
  end if;
  insert into public.maintenance_work_order (maint_vendor_id, vendor_other_name, task_ids, sent_via, created_by)
  values (p_vendor_id, case when p_vendor_id is null then btrim(p_other_name) end, v_ids, p_sent_via, public.effective_actor_uuid(auth.uid()))
  returning * into v_order;
  update public.overseer_repair_state set vendor_sent_at = now(), work_order_id = v_order.id where task_id = any(v_ids);
  update public.maintenance_request_route set vendor_sent_at = now(), work_order_id = v_order.id where task_id = any(v_ids);
  insert into public.task_event (task_id, event, actor_id, detail)
  select x, 'repair_work_order', public.effective_actor_uuid(auth.uid()), 'Sent to vendor on work order #' || v_order.order_no
    from unnest(v_ids) x;

  -- 7-day follow-up for the person who sent it: did the vendor finish?
  select coalesce(v.name, btrim(p_other_name)) into v_name from (select 1) one left join public.maintenance_vendor v on v.id = p_vendor_id;
  select string_agg('- ' || case when f.id is null then 'No home picked'
                                 else 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '') end
                    || ': ' || coalesce(i.label, t.title, 'repair')
                    || coalesce(' (' || nullif(btrim(case when s.kind = 'repair' then a.note else t.description end), '') || ')', ''), E'\n'
                    order by nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last)
    into v_lines
    from public.maintenance__routes() s join public.task t on t.id = s.task_id
    left join public.overseer_repair_state rs on rs.task_id = s.task_id and s.kind = 'repair'
    left join public.walkthrough_answer a on a.id = rs.answer_id left join public.walkthrough_item i on i.id = a.item_id
    left join public.facility f on f.id = t.facility_id
   where s.task_id = any(v_ids);
  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           source_entity_type, source_entity_id)
  values ('task', 'Check ' || v_name || ' finished work order #' || v_order.order_no,
          'Work order #' || v_order.order_no || ' went to ' || v_name || ' with ' || cardinality(v_ids) || ' job(s):' || E'\n' || coalesce(v_lines, ''),
          'Each job is fixed (close it with a photo on the repair) or has a new date from the vendor.',
          (now() at time zone 'America/Los_Angeles')::date + 7, auth.uid(), public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          'maintenance_work_order', v_order.id)
  returning id into v_follow;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_follow, 'created', 'pending', public.effective_actor_uuid(auth.uid()), 'Vendor follow-up, from work order #' || v_order.order_no);
  update public.maintenance_work_order set followup_task_id = v_follow where id = v_order.id;
  return jsonb_build_object('ok', true, 'order_no', v_order.order_no, 'work_order_id', v_order.id, 'count', cardinality(v_ids),
                            'followup_task_id', v_follow);
end $fn$;
revoke all on function public.maintenance_work_order_record(uuid, text, uuid[], text) from public, anon;
grant execute on function public.maintenance_work_order_record(uuid, text, uuid[], text) to authenticated, service_role;

create or replace function public.maintenance_vendor_bill_record(p_work_order_id uuid, p_lines jsonb, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  w public.maintenance_work_order; v public.maintenance_vendor; v_name text; v_total numeric(12, 2) := 0; v_line jsonb;
  v_fid uuid; v_amt numeric; v_desc text := ''; v_home text; v_items text; v_acct uuid; v_fallback boolean; v_task uuid; v_bill uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_seen uuid[] := '{}'; v_seen_none boolean := false;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into w from public.maintenance_work_order where id = p_work_order_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That work order was not found.'); end if;
  if not exists (select 1 from public.task t where t.id = any(w.task_ids) and public.maintenance_review_scope_ok(t.facility_id)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if exists (select 1 from public.maintenance_vendor_bill where work_order_id = w.id) then
    return jsonb_build_object('ok', false, 'error', 'Accounting already has the bill for this work order.');
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Type what the vendor charged for at least one home.');
  end if;
  if v_note is not null and length(v_note) > 500 then return jsonb_build_object('ok', false, 'error', 'Keep the note to 500 characters.'); end if;
  if w.maint_vendor_id is not null then select * into v from public.maintenance_vendor where id = w.maint_vendor_id; end if;
  v_name := coalesce(v.name, w.vendor_other_name);

  for v_line in select * from jsonb_array_elements(p_lines) loop
    begin
      v_fid := (v_line->>'facility_id')::uuid; v_amt := round((v_line->>'amount')::numeric, 2);
    exception when others then return jsonb_build_object('ok', false, 'error', 'Each line needs a home and an amount.'); end;
    if v_amt is null or v_amt <= 0 or v_amt > 100000 then
      return jsonb_build_object('ok', false, 'error', 'Each amount must be more than $0 and at most $100,000.');
    end if;
    v_home := null; v_items := null;
    if v_fid is null then
      if v_seen_none then return jsonb_build_object('ok', false, 'error', 'Each home can appear only once.'); end if;
      v_seen_none := true;
      select 'No home picked', string_agg(coalesce(i.label, t.title, 'repair'), '; ')
        into v_home, v_items
        from public.task t
        left join public.walkthrough_answer a on a.task_id = t.id left join public.walkthrough_item i on i.id = a.item_id
       where t.id = any(w.task_ids) and t.facility_id is null
      having count(*) > 0;
    else
      if v_fid = any(v_seen) then return jsonb_build_object('ok', false, 'error', 'Each home can appear only once.'); end if;
      v_seen := v_seen || v_fid;
      select 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''),
             string_agg(coalesce(i.label, t.title, 'repair'), '; ')
        into v_home, v_items
        from public.task t join public.facility f on f.id = t.facility_id
        left join public.walkthrough_answer a on a.task_id = t.id left join public.walkthrough_item i on i.id = a.item_id
       where t.id = any(w.task_ids) and t.facility_id = v_fid
       group by f.home_number, f.name;
    end if;
    if v_home is null then return jsonb_build_object('ok', false, 'error', 'A home on the bill is not on this work order.'); end if;
    v_total := v_total + v_amt;
    v_desc := v_desc || E'\n- ' || v_home || ': $' || to_char(v_amt, 'FM999,990.00') || ' (' || v_items || ')';
  end loop;

  select a.user_id, a.is_fallback into v_acct, v_fallback from public.coverage_lapse_accounting_assignee() a(user_id, is_fallback) limit 1;
  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           source_entity_type, source_entity_id)
  values ('task', 'Pay vendor: ' || v_name || ' $' || to_char(v_total, 'FM999,990.00') || ' (work order #' || w.order_no || ')',
          'Maintenance says ' || v_name || ' finished work order #' || w.order_no || '. Cost per home:' || v_desc
          || E'\n\nTotal: $' || to_char(v_total, 'FM999,990.00')
          || coalesce(E'\nHow to pay: ' || v.payment_note, '')
          || coalesce(E'\nNote from maintenance: ' || v_note, ''),
          'The vendor is paid the way the note says, coded to each home, and the payment is recorded in the CRM.',
          (now() at time zone 'America/Los_Angeles')::date + 3, v_acct, public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          'maintenance_work_order', w.id)
  returning id into v_task;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', public.effective_actor_uuid(auth.uid()),
          'Pay the vendor, from work order #' || w.order_no || case when coalesce(v_fallback, false) then ' (no accounting login found; sent to the owner seat)' else '' end);
  insert into public.maintenance_vendor_bill (work_order_id, lines, total, note, task_id, created_by)
  values (w.id, p_lines, v_total, v_note, v_task, public.effective_actor_uuid(auth.uid()))
  returning id into v_bill;
  return jsonb_build_object('ok', true, 'bill_id', v_bill, 'task_id', v_task, 'total', v_total);
end $fn$;
revoke all on function public.maintenance_vendor_bill_record(uuid, jsonb, text) from public, anon;
grant execute on function public.maintenance_vendor_bill_record(uuid, jsonb, text) to authenticated, service_role;

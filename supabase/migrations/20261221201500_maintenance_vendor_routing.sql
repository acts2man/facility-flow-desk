-- Maintenance vendor routing (owner request 2026-12-21).
-- On a repair the Maintenance group owns (overseer_repair_state), the Maintenance member picks WHO FIXES IT: himself, or an outside vendor
-- from a short list (or "Other" with a typed name). Then, per vendor, he gets one work order listing every open job for that vendor across
-- the homes (address, what is wrong, the overseer's note, the photos) and records that it was sent.
--
-- Who may use it: the same people as the repair queue (overseer__is_member() or overseer__is_leadership(), limited by
-- maintenance_review_scope_ok). Both new tables: row security ON, no policy, no client privilege; only these functions read or write them.
-- Nothing here pays a vendor, sends an email or touches a money table: the vendor's payment note is text shown to people.
-- The repair task's own status, assignee and due date are NOT changed.
-- Extras (owner chose "Core + all ideas", 2026-12-21): a suggested vendor per repair (from the item, else the vendor last used for
-- that item), a 7-day "check the vendor finished" task for whoever sends a work order, a "pay the vendor" task for accounting with the
-- cost per home (a TASK only: no payment, check or money table is written), and the overseer's Maintenance tab shows "Sent to vendor".

create table if not exists public.maintenance_vendor (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  specialty text check (specialty is null or length(specialty) <= 120),
  payment_note text check (payment_note is null or length(payment_note) <= 200),
  contact_email text check (contact_email is null or length(contact_email) <= 200),
  contact_phone text check (contact_phone is null or length(contact_phone) <= 40),
  vendor_id uuid references public.vendor(id) on delete set null,
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists maintenance_vendor_name_uniq on public.maintenance_vendor (lower(btrim(name)));
alter table public.maintenance_vendor enable row level security;
revoke all on public.maintenance_vendor from public, anon, authenticated;

insert into public.maintenance_vendor (name, specialty, payment_note, sort_order, vendor_id)
values
  ('CJ the bug guy', 'Pest control', 'Paid by Zelle', 10, null),
  ('Tru Solution Pest Control', 'Pest control', 'Paid by Zelle', 20, null),
  ('Jose Resendiz', null, 'Only paid by Zelle from the SSC Main account', 30, null),
  ('Cesar Salas', 'Appliance repair and replacement', 'Only paid by check', 40,
     (select v.id from public.vendor v where v.id = '5da38684-9837-4460-bb05-336472645915'))
on conflict do nothing;

create table if not exists public.maintenance_work_order (
  id uuid primary key default gen_random_uuid(),
  order_no bigint generated always as identity,
  maint_vendor_id uuid references public.maintenance_vendor(id) on delete restrict,
  vendor_other_name text,
  task_ids uuid[] not null,
  sent_via text not null check (sent_via in ('download', 'share', 'print', 'email')),
  created_by uuid,
  created_at timestamptz not null default now(),
  check (maint_vendor_id is not null or length(btrim(coalesce(vendor_other_name, ''))) > 0),
  check (cardinality(task_ids) between 1 and 200)
);
alter table public.maintenance_work_order enable row level security;
revoke all on public.maintenance_work_order from public, anon, authenticated;

alter table public.overseer_repair_state
  add column if not exists fixed_by text check (fixed_by in ('self', 'vendor')),
  add column if not exists maint_vendor_id uuid references public.maintenance_vendor(id) on delete restrict,
  add column if not exists vendor_other_name text,
  add column if not exists fixed_by_set_at timestamptz,
  add column if not exists fixed_by_set_by uuid,
  add column if not exists vendor_sent_at timestamptz,
  add column if not exists work_order_id uuid references public.maintenance_work_order(id) on delete set null;

-- Suggested vendor per walkthrough item code (LIKE pattern). A suggestion only: Pio still picks.
create table if not exists public.maintenance_vendor_suggestion (
  item_code_pattern text primary key check (length(item_code_pattern) between 1 and 40),
  maint_vendor_id uuid not null references public.maintenance_vendor(id) on delete cascade
);
alter table public.maintenance_vendor_suggestion enable row level security;
revoke all on public.maintenance_vendor_suggestion from public, anon, authenticated;
insert into public.maintenance_vendor_suggestion (item_code_pattern, maint_vendor_id)
select x.pat, v.id from (values ('KD04', 'Cesar Salas'), ('LD02', 'Cesar Salas'), ('P22', 'Cesar Salas'),
  ('P36', 'CJ the bug guy'), ('KD06', 'CJ the bug guy'), ('L204', 'CJ the bug guy'), ('LR04', 'CJ the bug guy'), ('B__07', 'CJ the bug guy')) x(pat, vname)
join public.maintenance_vendor v on v.name = x.vname
on conflict do nothing;

-- The vendor to suggest for one repair: the item's listed suggestion, else the vendor last picked for the same item code.
create or replace function public.maintenance__suggest_vendor(p_item_id uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select sg.maint_vendor_id from public.walkthrough_item i
       join public.maintenance_vendor_suggestion sg on i.code like sg.item_code_pattern
       join public.maintenance_vendor v on v.id = sg.maint_vendor_id and v.is_active
      where i.id = p_item_id order by length(sg.item_code_pattern) desc, v.sort_order limit 1),
    (select s.maint_vendor_id from public.overseer_repair_state s
       join public.walkthrough_answer a on a.id = s.answer_id
       join public.walkthrough_item i2 on i2.id = a.item_id
       join public.walkthrough_item i on i.id = p_item_id and i.code = i2.code
       join public.maintenance_vendor v on v.id = s.maint_vendor_id and v.is_active
      where s.fixed_by = 'vendor' order by s.fixed_by_set_at desc nulls last limit 1))
$$;
revoke all on function public.maintenance__suggest_vendor(uuid) from public, anon, authenticated;

-- What a vendor charged, per home, sent to accounting as a task. One per work order.
create table if not exists public.maintenance_vendor_bill (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null unique references public.maintenance_work_order(id) on delete restrict,
  lines jsonb not null,
  total numeric(12, 2) not null check (total > 0),
  note text check (note is null or length(note) <= 500),
  task_id uuid,
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.maintenance_vendor_bill enable row level security;
revoke all on public.maintenance_vendor_bill from public, anon, authenticated;
alter table public.maintenance_work_order add column if not exists followup_task_id uuid;

-- Normalised "Other" name, so "Joe's Plumbing" and " joe's plumbing " group as one vendor.
create or replace function public.maintenance__vendor_key(p_name text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select nullif(lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g')), '')
$$;
revoke all on function public.maintenance__vendor_key(text) from public, anon;
grant execute on function public.maintenance__vendor_key(text) to authenticated, service_role;

create or replace function public.maintenance__can_route() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.overseer__is_member() or public.overseer__is_leadership()
$$;
revoke all on function public.maintenance__can_route() from public, anon;
grant execute on function public.maintenance__can_route() to authenticated, service_role;

-- The vendor list (active only unless asked). Same people as the repair queue.
create or replace function public.maintenance_vendor_list(p_include_inactive boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'vendors', coalesce((
    select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'specialty', v.specialty, 'payment_note', v.payment_note,
      'contact_email', v.contact_email, 'contact_phone', v.contact_phone, 'is_active', v.is_active)
      order by v.sort_order, lower(v.name))
    from public.maintenance_vendor v where v.is_active or coalesce(p_include_inactive, false)), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_vendor_list(boolean) from public, anon;
grant execute on function public.maintenance_vendor_list(boolean) to authenticated, service_role;

-- Add or change a vendor (no delete: retire with p_active = false). p_id null = new.
create or replace function public.maintenance_vendor_save(p_id uuid, p_name text, p_specialty text default null,
  p_payment_note text default null, p_email text default null, p_phone text default null, p_active boolean default true)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_name text := btrim(coalesce(p_name, '')); v_id uuid;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if length(v_name) = 0 or length(v_name) > 80 then return jsonb_build_object('ok', false, 'error', 'Type a vendor name (up to 80 characters).'); end if;
  if lower(v_name) = 'other' then return jsonb_build_object('ok', false, 'error', 'Other is the write-in choice; give the vendor a real name.'); end if;
  if exists (select 1 from public.maintenance_vendor where lower(btrim(name)) = lower(v_name) and id is distinct from p_id) then
    return jsonb_build_object('ok', false, 'error', 'A vendor with that name is already on the list.');
  end if;
  if p_id is null then
    insert into public.maintenance_vendor (name, specialty, payment_note, contact_email, contact_phone, is_active)
    values (v_name, nullif(btrim(coalesce(p_specialty, '')), ''), nullif(btrim(coalesce(p_payment_note, '')), ''),
            nullif(btrim(coalesce(p_email, '')), ''), nullif(btrim(coalesce(p_phone, '')), ''), coalesce(p_active, true))
    returning id into v_id;
  else
    update public.maintenance_vendor
       set name = v_name, specialty = nullif(btrim(coalesce(p_specialty, '')), ''), payment_note = nullif(btrim(coalesce(p_payment_note, '')), ''),
           contact_email = nullif(btrim(coalesce(p_email, '')), ''), contact_phone = nullif(btrim(coalesce(p_phone, '')), ''),
           is_active = coalesce(p_active, true), updated_at = now()
     where id = p_id returning id into v_id;
    if v_id is null then return jsonb_build_object('ok', false, 'error', 'That vendor was not found.'); end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $fn$;
revoke all on function public.maintenance_vendor_save(uuid, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.maintenance_vendor_save(uuid, text, text, text, text, text, boolean) to authenticated, service_role;

-- Who fixes this repair: 'self', 'vendor' (with a listed vendor or a typed Other name), or null to clear.
-- Picking a different vendor clears "sent"; picking the same vendor again keeps it.
create or replace function public.maintenance_set_fixed_by(p_task_id uuid, p_fixed_by text, p_vendor_id uuid default null, p_other_name text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  s public.overseer_repair_state; t public.task; v public.maintenance_vendor;
  v_other text := nullif(regexp_replace(btrim(coalesce(p_other_name, '')), '\s+', ' ', 'g'), '');
  v_same boolean; v_detail text;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_fixed_by is not null and p_fixed_by not in ('self', 'vendor') then
    return jsonb_build_object('ok', false, 'error', 'Choose I''ll handle it or a vendor.');
  end if;
  select * into s from public.overseer_repair_state where task_id = p_task_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  select * into t from public.task where id = p_task_id;
  if not coalesce(public.maintenance_review_scope_ok(t.facility_id), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if t.status not in ('pending', 'rework', 'submitted') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;

  if p_fixed_by = 'vendor' then
    if p_vendor_id is not null then
      select * into v from public.maintenance_vendor where id = p_vendor_id;
      if not found or not v.is_active then return jsonb_build_object('ok', false, 'error', 'Pick a vendor from the list.'); end if;
      v_other := null;
    elsif v_other is null then
      return jsonb_build_object('ok', false, 'error', 'Pick a vendor, or choose Other and type the name.');
    elsif length(v_other) > 80 then
      return jsonb_build_object('ok', false, 'error', 'Keep the vendor name to 80 characters.');
    end if;
    v_same := s.fixed_by = 'vendor' and s.maint_vendor_id is not distinct from p_vendor_id
              and public.maintenance__vendor_key(s.vendor_other_name) is not distinct from public.maintenance__vendor_key(v_other);
    update public.overseer_repair_state
       set fixed_by = 'vendor', maint_vendor_id = p_vendor_id, vendor_other_name = v_other,
           fixed_by_set_at = now(), fixed_by_set_by = public.effective_actor_uuid(auth.uid()),
           vendor_sent_at = case when v_same then vendor_sent_at else null end,
           work_order_id = case when v_same then work_order_id else null end
     where task_id = p_task_id returning * into s;
    v_detail := 'Fixed by vendor: ' || coalesce(v.name, v_other);
  else
    update public.overseer_repair_state
       set fixed_by = p_fixed_by, maint_vendor_id = null, vendor_other_name = null,
           fixed_by_set_at = case when p_fixed_by is null then null else now() end,
           fixed_by_set_by = case when p_fixed_by is null then null else public.effective_actor_uuid(auth.uid()) end,
           vendor_sent_at = null, work_order_id = null
     where task_id = p_task_id returning * into s;
    v_detail := case when p_fixed_by = 'self' then 'Fixed by: Maintenance (in house)' else 'Who fixes it: cleared' end;
  end if;
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'repair_fixed_by', public.effective_actor_uuid(auth.uid()), v_detail);
  return jsonb_build_object('ok', true, 'fixed_by', s.fixed_by, 'maint_vendor_id', s.maint_vendor_id, 'vendor_other_name', s.vendor_other_name);
end $fn$;
revoke all on function public.maintenance_set_fixed_by(uuid, text, uuid, text) from public, anon;
grant execute on function public.maintenance_set_fixed_by(uuid, text, uuid, text) to authenticated, service_role;

-- Every vendor (listed or Other) that has open jobs, with counts, so the work-order picker shows only vendors with work.
create or replace function public.maintenance_vendor_queue() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'vendors', coalesce((
    select jsonb_agg(row_to_json(q)::jsonb order by q.vendor_name)
    from (
      select s.maint_vendor_id as vendor_id,
             case when s.maint_vendor_id is null then min(s.vendor_other_name) end as other_name,
             coalesce(min(v.name), min(s.vendor_other_name)) as vendor_name,
             min(v.payment_note) as payment_note,
             count(*) as open_jobs,
             count(*) filter (where s.vendor_sent_at is null) as not_sent
        from public.overseer_repair_state s
        join public.task t on t.id = s.task_id
        left join public.maintenance_vendor v on v.id = s.maint_vendor_id
       where s.fixed_by = 'vendor' and t.status in ('pending', 'rework', 'submitted')
         and public.maintenance_review_scope_ok(t.facility_id)
       group by s.maint_vendor_id, case when s.maint_vendor_id is null then public.maintenance__vendor_key(s.vendor_other_name) end
    ) q), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_vendor_queue() from public, anon;
grant execute on function public.maintenance_vendor_queue() to authenticated, service_role;

-- One vendor's open jobs, ready for a work order: home name, number, address and phone, the item, the overseer's note, urgency,
-- due date and the walkthrough photo paths (the caller signs them; storage still decides who may read each photo).
create or replace function public.maintenance_vendor_jobs(p_vendor_id uuid default null, p_other_name text default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare v_key text := public.maintenance__vendor_key(p_other_name); v public.maintenance_vendor;
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_vendor_id is null and v_key is null then return jsonb_build_object('ok', false, 'error', 'Pick a vendor.'); end if;
  if p_vendor_id is not null then select * into v from public.maintenance_vendor where id = p_vendor_id; end if;
  return jsonb_build_object('ok', true,
    'vendor', jsonb_build_object('id', v.id, 'name', coalesce(v.name, btrim(p_other_name)), 'specialty', v.specialty,
                                 'payment_note', v.payment_note, 'contact_email', v.contact_email, 'contact_phone', v.contact_phone),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object('task_id', t.id, 'facility_id', t.facility_id, 'home_number', f.home_number,
        'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'home_address', f.address, 'home_phone', f.phone,
        'item_label', i.label, 'note', a.note, 'urgent', a.urgent, 'due_date', t.due_date, 'large_due', s.large_due,
        'plan', s.plan, 'plan_note', s.plan_note, 'vendor_sent_at', s.vendor_sent_at,
        'photo_paths', to_jsonb(coalesce(a.photo_paths, '{}'::text[])))
        order by nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last, a.urgent desc, t.due_date)
      from public.overseer_repair_state s
      join public.task t on t.id = s.task_id
      join public.walkthrough_answer a on a.id = s.answer_id
      join public.walkthrough_item i on i.id = a.item_id
      join public.facility f on f.id = t.facility_id
     where s.fixed_by = 'vendor' and t.status in ('pending', 'rework', 'submitted')
       and public.maintenance_review_scope_ok(t.facility_id)
       and ((p_vendor_id is not null and s.maint_vendor_id = p_vendor_id)
            or (p_vendor_id is null and s.maint_vendor_id is null and public.maintenance__vendor_key(s.vendor_other_name) = v_key))), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_vendor_jobs(uuid, text) from public, anon;
grant execute on function public.maintenance_vendor_jobs(uuid, text) to authenticated, service_role;

-- Record that a work order went to the vendor: one row, and each listed repair is stamped "sent" with the order.
-- Every task must be an open repair routed to THIS vendor and inside the caller's scope, or nothing is written.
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
    from public.overseer_repair_state s join public.task t on t.id = s.task_id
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
  insert into public.task_event (task_id, event, actor_id, detail)
  select x, 'repair_work_order', public.effective_actor_uuid(auth.uid()), 'Sent to vendor on work order #' || v_order.order_no
    from unnest(v_ids) x;

  -- 7-day follow-up for the person who sent it: did the vendor finish?
  select coalesce(v.name, btrim(p_other_name)) into v_name from (select 1) one left join public.maintenance_vendor v on v.id = p_vendor_id;
  select string_agg('- Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '') || ': '
                    || coalesce(i.label, 'repair') || coalesce(' (' || nullif(btrim(a.note), '') || ')', ''), E'\n'
                    order by nullif(regexp_replace(coalesce(f.home_number, ''), '\D', '', 'g'), '')::int nulls last)
    into v_lines
    from public.overseer_repair_state s join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id join public.walkthrough_item i on i.id = a.item_id
    left join public.facility f on f.id = t.facility_id
   where s.task_id = any(v_ids);
  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           source_entity_type, source_entity_id)
  values ('task', 'Check ' || v_name || ' finished work order #' || v_order.order_no,
          'Work order #' || v_order.order_no || ' went to ' || v_name || ' with ' || cardinality(v_ids) || ' job(s):' || E'\n' || coalesce(v_lines, ''),
          'Each job is fixed (close it with a photo on the repair) or has a new date from the vendor.',
          (now() at time zone 'America/Los_Angeles')::date + 7, auth.uid(), public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          'maintenance_work_order', v_order.id::text)
  returning id into v_follow;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_follow, 'created', 'pending', public.effective_actor_uuid(auth.uid()), 'Vendor follow-up, from work order #' || v_order.order_no);
  update public.maintenance_work_order set followup_task_id = v_follow where id = v_order.id;
  return jsonb_build_object('ok', true, 'order_no', v_order.order_no, 'work_order_id', v_order.id, 'count', cardinality(v_ids),
                            'followup_task_id', v_follow);
end $fn$;
revoke all on function public.maintenance_work_order_record(uuid, text, uuid[], text) from public, anon;
grant execute on function public.maintenance_work_order_record(uuid, text, uuid[], text) to authenticated, service_role;

-- The walkthrough photos behind a walkthrough task, for anyone who can see that task (the task screen).
-- Returns paths only; the storage policy still decides whether the caller may open each photo.
create or replace function public.walkthrough_task_photos(p_task_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare t public.task; v_paths text[]; v_closed text;
begin
  if auth.uid() is null then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id;
  if not found or t.task_type is distinct from 'walkthrough_item'
     or not coalesce(public.can_see_task(t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to), false) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select coalesce(a.photo_paths, '{}'::text[]) into v_paths from public.walkthrough_answer a where a.task_id = p_task_id limit 1;
  select s.closed_photo_path into v_closed from public.overseer_repair_state s where s.task_id = p_task_id;
  return jsonb_build_object('ok', true, 'photo_paths', to_jsonb(coalesce(v_paths, '{}'::text[])), 'closed_photo_path', v_closed);
end $fn$;
revoke all on function public.walkthrough_task_photos(uuid) from public, anon;
grant execute on function public.walkthrough_task_photos(uuid) to authenticated, service_role;

-- The repair queue list, as live (md5 f21481e6...) plus: who fixes it, the vendor, when it was sent, and the walkthrough photo paths.
create or replace function public.maintenance_repair_list(p_status text default 'open') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.overseer__is_leadership() or public.overseer__is_member()) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed', 'all') then return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.'); end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object('task_id', t.id, 'facility_id', t.facility_id, 'home_number', f.home_number,
      'home_name', regexp_replace(f.name, '^#\d+\s*', ''), 'item_label', i.label, 'note', a.note, 'due_date', t.due_date,
      'urgent', a.urgent, 'status', t.status, 'assigned_to', t.assigned_to,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at, 'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end, 'created_at', t.created_at,
      'mine', t.assigned_to = auth.uid(),
      'question_state', case when qs.asked_at is null then 'none' when qs.answered_at is null then 'waiting' else 'answered' end,
      'question_asked_at', qs.asked_at, 'question_answered_at', qs.answered_at,
      'large_item', s.large_item, 'large_due', s.large_due, 'plan', s.plan, 'plan_note', s.plan_note, 'purchase_task_id', s.purchase_task_id)
      || jsonb_build_object('fixed_by', s.fixed_by, 'maint_vendor_id', s.maint_vendor_id, 'vendor_other_name', s.vendor_other_name,
      'vendor_name', coalesce(mv.name, s.vendor_other_name), 'vendor_payment_note', mv.payment_note, 'vendor_sent_at', s.vendor_sent_at,
      'photo_paths', to_jsonb(coalesce(a.photo_paths, '{}'::text[])), 'closed_photo_path', s.closed_photo_path,
      'suggested_vendor_id', sv.id, 'suggested_vendor_name', sv.name)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    join public.facility f on f.id = t.facility_id
    left join public.maintenance_vendor mv on mv.id = s.maint_vendor_id
    left join public.maintenance_vendor sv on sv.id = public.maintenance__suggest_vendor(a.item_id)
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select q.created_at as asked_at,
             (select min(c.created_at) from public.task_comment c
               where c.task_id = t.id and c.author_id = t.assigned_by and c.created_at > q.created_at) as answered_at
        from public.task_comment q where q.task_id = t.id and q.kind = 'question'
       order by q.created_at desc limit 1) qs on true
    where public.maintenance_review_scope_ok(t.facility_id)
      and (p_status = 'all' or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end $$;
revoke all on function public.maintenance_repair_list(text) from public, anon;
grant execute on function public.maintenance_repair_list(text) to authenticated, service_role;

-- Recent work orders (last 90 days, newest first), with whether accounting has been asked to pay the vendor.
create or replace function public.maintenance_work_order_list() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if not coalesce(public.maintenance__can_route(), false) then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  return jsonb_build_object('ok', true, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'order_no', w.order_no, 'vendor_id', w.maint_vendor_id,
      'vendor_name', coalesce(v.name, w.vendor_other_name), 'payment_note', v.payment_note, 'sent_via', w.sent_via,
      'created_at', w.created_at, 'job_count', cardinality(w.task_ids), 'followup_task_id', w.followup_task_id,
      'bill_total', b.total, 'bill_task_id', b.task_id, 'bill_at', b.created_at,
      'homes', (select jsonb_agg(distinct jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
                  'home_name', regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')))
                  from public.task t join public.facility f on f.id = t.facility_id where t.id = any(w.task_ids)))
      order by w.created_at desc)
    from public.maintenance_work_order w
    left join public.maintenance_vendor v on v.id = w.maint_vendor_id
    left join public.maintenance_vendor_bill b on b.work_order_id = w.id
   where w.created_at > now() - interval '90 days'
     and exists (select 1 from public.task t where t.id = any(w.task_ids) and public.maintenance_review_scope_ok(t.facility_id))), '[]'::jsonb));
end $fn$;
revoke all on function public.maintenance_work_order_list() from public, anon;
grant execute on function public.maintenance_work_order_list() to authenticated, service_role;

-- "Vendor finished: send the bill to accounting". p_lines = [{"facility_id": uuid, "amount": number}], one per home on the work order.
-- Writes one maintenance_vendor_bill row and ONE task for accounting (the same accounting person coverage-lapse tasks go to).
-- No payment, check, vendor or money table is written: accounting pays the vendor the usual way.
create or replace function public.maintenance_vendor_bill_record(p_work_order_id uuid, p_lines jsonb, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  w public.maintenance_work_order; v public.maintenance_vendor; v_name text; v_total numeric(12, 2) := 0; v_line jsonb;
  v_fid uuid; v_amt numeric; v_desc text := ''; v_home text; v_items text; v_acct uuid; v_fallback boolean; v_task uuid; v_bill uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_seen uuid[] := '{}';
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
    if v_fid is null or v_amt is null or v_amt <= 0 or v_amt > 100000 then
      return jsonb_build_object('ok', false, 'error', 'Each amount must be more than $0 and at most $100,000.');
    end if;
    if v_fid = any(v_seen) then return jsonb_build_object('ok', false, 'error', 'Each home can appear only once.'); end if;
    v_seen := v_seen || v_fid;
    select 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', ''),
           string_agg(coalesce(i.label, 'repair'), '; ')
      into v_home, v_items
      from public.task t join public.facility f on f.id = t.facility_id
      left join public.walkthrough_answer a on a.task_id = t.id left join public.walkthrough_item i on i.id = a.item_id
     where t.id = any(w.task_ids) and t.facility_id = v_fid
     group by f.home_number, f.name;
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
          'maintenance_work_order', w.id::text)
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

-- The overseer's read-only Maintenance tab, as live (md5 f460afe7...) plus who is fixing it and when it went to the vendor.
-- The vendor's payment note is NOT shown to her.
create or replace function public.home_repairs_read(p_facility_id uuid, p_status text default 'open')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_status not in ('open', 'closed', 'all') then
    return jsonb_build_object('ok', false, 'error', 'Use open, closed or all.');
  end if;
  return jsonb_build_object('ok', true, 'repairs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'task_id', t.id, 'item_label', i.label, 'note', a.note, 'due_date', t.due_date, 'urgent', a.urgent,
      'status', t.status, 'created_at', t.created_at,
      'assigned_name', btrim(coalesce(au.first_name, '') || ' ' || coalesce(au.last_name, '')),
      'on_it_at', s.on_it_at,
      'on_it_by_name', btrim(coalesce(ou.first_name, '') || ' ' || coalesce(ou.last_name, '')),
      'photo_count', cardinality(a.photo_paths) + case when s.closed_photo_path is null then 0 else 1 end,
      'large_item', s.large_item, 'large_due', s.large_due, 'plan', s.plan, 'plan_note', s.plan_note,
      'last_message', lc.body, 'last_message_at', lc.created_at, 'last_message_by', lc.author_name)
      || jsonb_build_object('fixed_by', s.fixed_by, 'vendor_name', coalesce(mv.name, s.vendor_other_name), 'vendor_sent_at', s.vendor_sent_at)
      order by a.urgent desc, t.due_date, t.created_at)
    from public.overseer_repair_state s
    join public.task t on t.id = s.task_id
    join public.walkthrough_answer a on a.id = s.answer_id
    join public.walkthrough_item i on i.id = a.item_id
    left join public.maintenance_vendor mv on mv.id = s.maint_vendor_id
    left join public.user_profile au on au.id = t.assigned_to
    left join public.user_profile ou on ou.id = s.on_it_by
    left join lateral (
      select c.body, c.created_at, btrim(coalesce(cu.first_name, '') || ' ' || coalesce(cu.last_name, '')) as author_name
        from public.task_comment c left join public.user_profile cu on cu.id = c.author_id
       where c.task_id = t.id order by c.created_at desc limit 1) lc on true
    where t.facility_id = p_facility_id
      and (p_status = 'all'
           or (p_status = 'open' and t.status in ('pending', 'rework', 'submitted'))
           or (p_status = 'closed' and t.status in ('approved', 'cancelled')))), '[]'::jsonb));
end
$fn$;
revoke all on function public.home_repairs_read(uuid, text) from public, anon;
grant execute on function public.home_repairs_read(uuid, text) to authenticated, service_role;

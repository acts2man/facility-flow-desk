-- Outside (one-time) placements for Sacramento Senior Placement LLC (LLC-0014).
--
-- The placement department places a person into a facility we do NOT own. The facility signs a master Placement
-- Services Agreement once, then a Placement Confirmation & Fee form per resident, and owes SSP a one-time fee equal to
-- 100% of the resident's monthly rate at move-in. This migration adds:
--   * outside_placement_partner   the facility / company we place into (name, address, phone, contact) + master contract
--   * outside_placement           one row per placed resident (fee, fee plan, the resident-specific agreement)
--   * outside_placement_bill      the installments the CRM generates for that fee (one bill per installment)
--   * outside_placement_payment   money received against a bill (one row per bill, like accounting_payment)
--   * outside_placement_event     an append-only history of every action (who, when, what)
--
-- Fee plans (read from the signed agreement, "Day N" = N days after the move-in date):
--   pay_in_full   100% due day 30, late after day 40
--   split_70_30   70% due day 30 (late after day 40) and 30% due day 60 (late after day 70)
--   hospice       30% due day 30 (late after 40), 50% due day 60 (late after 70), 20% due day 90 (late after 100)
--   Early departure (moves out or passes away within the first 30 days): the facility owes 30% of the fee only.
-- Every bill of a placement is created at once when the placement is saved.
--
-- Separate on purpose from accounting_invoice / accounting_payment / collection_case: those are resident billing,
-- every row there belongs to a resident of ours and the recurring billing engine, A/R reports and the collections
-- ladder all assume it. Nothing here reads or writes any billing table, billing profile, billing schedule or Stripe
-- setting, so automatic billing and billing cycles are unchanged.
--
-- Collections: an unpaid bill past its late date gets ONE task for the accountant (oldest active primary
-- accounting_manager, task_type 'outside_placement_late'), from the daily sweep below; paying or voiding the bill
-- closes it. The Collections page lists every late placement bill too.
--
-- Access (PRIMARY functional role, or the same role held as a backup in additional_roles):
--   see / add partners, contracts, placements, mark bills sent : placement_agent, accounting_manager, office_manager,
--                                                                executive_director, app_manager
--   money (payments, voids, early departure, cancel, re-plan)   : accounting_manager, office_manager,
--                                                                executive_director, app_manager
-- Tables: RLS on, no policy, no client grant. Every read and write is a SECURITY DEFINER function below.
-- Documents: private bucket outside-placement-docs, signed links only.
-- No Stripe pay link: LLC-0014 has no Stripe account (llc.stripe_connect_account_id is null, read 2026-12-19), so a
-- bill carries the company's remit-to (pay by check) instructions instead.

-- ── 1. role gates ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.outside_placement_role_held(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and coalesce(up.is_active, false)
       and (
         public.normalize_role(fa.assigned_role) = any (p_roles)
         or exists (
           select 1
             from jsonb_array_elements_text(
               case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end
             ) ar(role)
            where public.normalize_role(ar.role) = any (p_roles)
         )
       )
  );
$$;
revoke all on function public.outside_placement_role_held(text[]) from public, anon, authenticated;
grant execute on function public.outside_placement_role_held(text[]) to service_role;

create or replace function public.can_view_outside_placements()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.outside_placement_role_held(array[
    'placement_agent', 'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
  ]);
$$;
revoke all on function public.can_view_outside_placements() from public, anon;
grant execute on function public.can_view_outside_placements() to authenticated, service_role;

create or replace function public.can_manage_outside_placement_money()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.outside_placement_role_held(array[
    'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
  ]);
$$;
revoke all on function public.can_manage_outside_placement_money() from public, anon;
grant execute on function public.can_manage_outside_placement_money() to authenticated, service_role;

-- ── 2. fee plans (the one definition; JS twin FEE_PLANS in src/lib/outsidePlacements.js) ───────────────────────────
create or replace function public.outside_placement_plan_schedule(p_plan text)
returns table (installment_no int, pct numeric, due_day int, late_day int)
language sql
immutable
set search_path = public, pg_temp
as $$
  select v.n, v.pct, v.due_day, v.late_day
    from (values
      ('pay_in_full', 1, 100::numeric, 30, 40),
      ('split_70_30', 1,  70::numeric, 30, 40),
      ('split_70_30', 2,  30::numeric, 60, 70),
      ('hospice',     1,  30::numeric, 30, 40),
      ('hospice',     2,  50::numeric, 60, 70),
      ('hospice',     3,  20::numeric, 90, 100)
    ) v(plan, n, pct, due_day, late_day)
   where v.plan = p_plan
   order by v.n;
$$;
revoke all on function public.outside_placement_plan_schedule(text) from public, anon;
grant execute on function public.outside_placement_plan_schedule(text) to authenticated, service_role;

-- Early departure: share of the fee owed, and its due / late day (same as a first installment).
create or replace function public.outside_placement_early_departure_pct()
returns numeric language sql immutable set search_path = public, pg_temp as $$ select 30::numeric $$;

-- ── 3. tables ─────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.outside_placement_partner (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 200),
  kind text not null default 'facility' check (kind in ('facility', 'company')),
  license_number text,
  address_line text,
  city text,
  state text default 'CA',
  zip text,
  phone text,
  email text,
  billing_email text,
  contact_name text,
  contact_title text,
  contact_phone text,
  contact_email text,
  notes text,
  is_active boolean not null default true,
  contract_status text not null default 'none' check (contract_status in ('none', 'sent', 'signed')),
  contract_sent_at timestamptz,
  contract_signed_on date,
  contract_document_path text,
  contract_reference text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint outside_placement_partner_signed_check
    check (contract_status <> 'signed' or (contract_signed_on is not null and contract_document_path is not null))
);
create unique index if not exists uq_outside_placement_partner_name
  on public.outside_placement_partner (lower(btrim(name)));

create table if not exists public.outside_placement (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.outside_placement_partner(id),
  llc_id text not null default 'LLC-0014' check (llc_id = 'LLC-0014'),
  resident_name text not null check (length(btrim(resident_name)) between 2 and 200),
  move_in_date date not null,
  monthly_rate numeric(12,2) not null check (monthly_rate > 0),
  fee_amount numeric(12,2) not null check (fee_amount > 0),
  fee_plan text not null check (fee_plan in ('pay_in_full', 'split_70_30', 'hospice')),
  status text not null default 'active' check (status in ('active', 'early_departure', 'cancelled')),
  departure_date date,
  early_departure_overpaid numeric(12,2) not null default 0 check (early_departure_overpaid >= 0),
  status_note text,
  agreement_document_path text,
  agreement_signed_on date,
  agreement_reference text,
  lead_id uuid,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
create index if not exists ix_outside_placement_partner on public.outside_placement (partner_id);
-- One live placement per resident, partner and move-in date (the create function says so in words first).
create unique index if not exists uq_outside_placement_once
  on public.outside_placement (partner_id, lower(btrim(resident_name)), move_in_date) where status <> 'cancelled';

create sequence if not exists public.outside_placement_bill_seq;

create table if not exists public.outside_placement_bill (
  id uuid primary key default gen_random_uuid(),
  placement_id uuid not null references public.outside_placement(id),
  number text not null unique,
  installment_no int not null check (installment_no between 1 and 9),
  label text not null,
  pct numeric(6,2) not null check (pct > 0 and pct <= 100),
  amount numeric(12,2) not null check (amount > 0),
  bill_date date not null,
  due_date date not null,
  late_after date not null check (late_after >= due_date),
  amount_paid numeric(12,2) not null default 0,
  balance numeric(12,2) not null,
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  sent_at timestamptz,
  sent_to text,
  sent_by uuid,
  void_reason text,
  voided_at timestamptz,
  voided_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint outside_placement_bill_void_check check ((status = 'void') = (voided_at is not null))
);
create index if not exists ix_outside_placement_bill_placement on public.outside_placement_bill (placement_id);

create table if not exists public.outside_placement_payment (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.outside_placement_bill(id),
  amount numeric(12,2) not null check (amount > 0),
  paid_on date not null,
  method text not null check (method in ('check', 'ach', 'zelle', 'card', 'cash', 'other')),
  reference text,
  notes text,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists ix_outside_placement_payment_bill on public.outside_placement_payment (bill_id);

create table if not exists public.outside_placement_event (
  id bigserial primary key,
  entity text not null check (entity in ('partner', 'placement', 'bill', 'payment')),
  entity_id uuid not null,
  placement_id uuid,
  partner_id uuid,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid,
  at timestamptz not null default now()
);
create index if not exists ix_outside_placement_event_entity on public.outside_placement_event (entity_id);

alter table public.outside_placement_partner enable row level security;
alter table public.outside_placement enable row level security;
alter table public.outside_placement_bill enable row level security;
alter table public.outside_placement_payment enable row level security;
alter table public.outside_placement_event enable row level security;
revoke all on public.outside_placement_partner from public, anon, authenticated;
revoke all on public.outside_placement from public, anon, authenticated;
revoke all on public.outside_placement_bill from public, anon, authenticated;
revoke all on public.outside_placement_payment from public, anon, authenticated;
revoke all on public.outside_placement_event from public, anon, authenticated;
revoke truncate, references, trigger on public.outside_placement_partner from authenticated;
revoke truncate, references, trigger on public.outside_placement from authenticated;
revoke truncate, references, trigger on public.outside_placement_bill from authenticated;
revoke truncate, references, trigger on public.outside_placement_payment from authenticated;
revoke truncate, references, trigger on public.outside_placement_event from authenticated;
revoke all on sequence public.outside_placement_bill_seq from public, anon, authenticated;

-- The history is append-only: no UPDATE or DELETE, for anyone (the trigger refuses even the table owner).
create or replace function public.outside_placement_event_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Outside placement history cannot be changed or deleted.' using errcode = '42501';
end;
$$;
drop trigger if exists trg_outside_placement_event_append_only on public.outside_placement_event;
create trigger trg_outside_placement_event_append_only
  before update or delete on public.outside_placement_event
  for each row execute function public.outside_placement_event_append_only();

-- ── 4. small internal helpers (no client grant) ───────────────────────────────────────────────────────────────────
create or replace function public.outside_placement_today()
returns date language sql stable set search_path = public, pg_temp
as $$ select (now() at time zone 'America/Los_Angeles')::date $$;

create or replace function public.outside_placement_log(
  p_entity text, p_entity_id uuid, p_placement uuid, p_partner uuid, p_action text, p_detail jsonb)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.outside_placement_event (entity, entity_id, placement_id, partner_id, action, detail, actor_id)
  values (p_entity, p_entity_id, p_placement, p_partner, p_action, coalesce(p_detail, '{}'::jsonb),
          public.effective_actor_uuid(auth.uid()));
$$;
revoke all on function public.outside_placement_log(text, uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.outside_placement_log(text, uuid, uuid, uuid, text, jsonb) to service_role;

create or replace function public.outside_placement_txt(p jsonb, k text)
returns text language sql immutable set search_path = public, pg_temp
as $$ select nullif(btrim(p ->> k), '') $$;

-- Who works a late bill: the oldest active primary accounting_manager not excluded from task assignment.
create or replace function public.outside_placement_late_assignee()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
     and public.normalize_role(fa.assigned_role) = 'accounting_manager'
   order by up.created_at
   limit 1;
$$;
revoke all on function public.outside_placement_late_assignee() from public, anon, authenticated;
grant execute on function public.outside_placement_late_assignee() to service_role;

create unique index if not exists uq_task_outside_placement_late_open
  on public.task (source_entity_id)
  where task_type = 'outside_placement_late' and status not in ('approved', 'cancelled');

-- Close the open late task of a bill that is no longer late (paid, voided, or its balance cleared).
create or replace function public.outside_placement_close_late_task(p_bill uuid, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t record;
begin
  for t in
    select id, status from public.task
     where task_type = 'outside_placement_late' and source_entity_id = p_bill
       and status not in ('approved', 'cancelled')
     for update
  loop
    update public.task
       set status = p_status, closed_at = now(), review_note = p_note, last_activity_at = now(), updated_at = now()
     where id = t.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (t.id, p_status, t.status, p_status, public.effective_actor_uuid(auth.uid()), p_note);
  end loop;
end;
$$;
revoke all on function public.outside_placement_close_late_task(uuid, text, text) from public, anon, authenticated;
grant execute on function public.outside_placement_close_late_task(uuid, text, text) to service_role;

-- Recompute one bill from its live payments (never by delta). Voided bills stay void.
create or replace function public.outside_placement_bill_recompute(p_bill uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_paid numeric(12,2);
  b record;
begin
  select * into b from public.outside_placement_bill where id = p_bill for update;
  if not found then return; end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.outside_placement_payment where bill_id = p_bill and voided_at is null;
  update public.outside_placement_bill
     set amount_paid = v_paid,
         balance = case when status = 'void' then 0 else greatest(amount - v_paid, 0) end,
         status = case when status = 'void' then 'void'
                       when amount - v_paid <= 0 then 'paid' else 'open' end,
         updated_at = now()
   where id = p_bill;
  if exists (select 1 from public.outside_placement_bill where id = p_bill and status = 'paid') then
    perform public.outside_placement_close_late_task(p_bill, 'approved', 'Closed automatically - the bill is paid.');
  end if;
end;
$$;
revoke all on function public.outside_placement_bill_recompute(uuid) from public, anon, authenticated;
grant execute on function public.outside_placement_bill_recompute(uuid) to service_role;

-- Create the bills for a placement from its plan (or one early-departure bill). Last installment takes the cents.
create or replace function public.outside_placement_make_bills(p_placement uuid, p_early_amount numeric default null)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pl record;
  s record;
  v_n int := 0;
  v_count int;
  v_running numeric(12,2) := 0;
  v_amt numeric(12,2);
  v_today date := public.outside_placement_today();
  v_due date;
  v_late date;
  v_next int;
begin
  select * into pl from public.outside_placement where id = p_placement;
  if p_early_amount is not null then
    v_due := greatest(pl.move_in_date + 30, v_today);
    v_late := v_due + 10;
    select coalesce(max(installment_no), 0) + 1 into v_next from public.outside_placement_bill where placement_id = p_placement;
    insert into public.outside_placement_bill (placement_id, number, installment_no, label, pct, amount, bill_date,
                                               due_date, late_after, balance, created_by)
    values (p_placement,
            'SSP-' || to_char(v_today, 'YYYY') || '-' || (select lpad(v::text, greatest(4, length(v::text)), '0') from (select nextval('public.outside_placement_bill_seq') as v) q),
            least(v_next, 9), 'Early departure (30% of placement fee)', public.outside_placement_early_departure_pct(),
            p_early_amount, v_today, v_due, v_late, p_early_amount, public.effective_actor_uuid(auth.uid()));
    return 1;
  end if;

  select count(*) into v_count from public.outside_placement_plan_schedule(pl.fee_plan);
  if v_count = 0 then
    raise exception 'Unknown fee plan %.', pl.fee_plan using errcode = '22023';
  end if;
  select coalesce(max(installment_no), 0) into v_next from public.outside_placement_bill where placement_id = p_placement;
  for s in select * from public.outside_placement_plan_schedule(pl.fee_plan) loop
    v_n := v_n + 1;
    v_amt := case when v_n = v_count then pl.fee_amount - v_running else round(pl.fee_amount * s.pct / 100, 2) end;
    v_running := v_running + v_amt;
    insert into public.outside_placement_bill (placement_id, number, installment_no, label, pct, amount, bill_date,
                                               due_date, late_after, balance, created_by)
    values (p_placement,
            'SSP-' || to_char(v_today, 'YYYY') || '-' || (select lpad(v::text, greatest(4, length(v::text)), '0') from (select nextval('public.outside_placement_bill_seq') as v) q),
            least(v_next + s.installment_no, 9),
            case when v_count = 1 then 'Placement fee (100%)'
                 else 'Placement fee installment ' || s.installment_no || ' of ' || v_count || ' (' || trim(to_char(s.pct, 'FM999')) || '%)' end,
            s.pct, v_amt, v_today, pl.move_in_date + s.due_day, pl.move_in_date + s.late_day, v_amt,
            public.effective_actor_uuid(auth.uid()));
  end loop;
  return v_n;
end;
$$;
revoke all on function public.outside_placement_make_bills(uuid, numeric) from public, anon, authenticated;
grant execute on function public.outside_placement_make_bills(uuid, numeric) to service_role;

-- Void every OPEN bill of a placement that has no live payment. Returns how many.
create or replace function public.outside_placement_void_unpaid(p_placement uuid, p_reason text)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  b record;
  v_n int := 0;
begin
  for b in select * from public.outside_placement_bill
            where placement_id = p_placement and status = 'open' and amount_paid = 0 for update
  loop
    update public.outside_placement_bill
       set status = 'void', balance = 0, voided_at = now(), voided_by = public.effective_actor_uuid(auth.uid()),
           void_reason = p_reason, updated_at = now()
     where id = b.id;
    perform public.outside_placement_close_late_task(b.id, 'cancelled', 'Cancelled - the bill was voided: ' || p_reason);
    perform public.outside_placement_log('bill', b.id, p_placement, null, 'voided', jsonb_build_object('reason', p_reason));
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.outside_placement_void_unpaid(uuid, text) from public, anon, authenticated;
grant execute on function public.outside_placement_void_unpaid(uuid, text) to service_role;

-- ── 5. partners and contracts ─────────────────────────────────────────────────────────────────────────────────────
create or replace function public.outside_placement_partner_save(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_name text := public.outside_placement_txt(p, 'name');
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can change placement partners.'
      using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'Enter the partner''s name.' using errcode = '22023';
  end if;
  if exists (select 1 from public.outside_placement_partner
              where lower(btrim(name)) = lower(v_name) and id is distinct from v_id) then
    raise exception 'A placement partner named "%" already exists.', v_name using errcode = '23505';
  end if;

  if v_id is null then
    insert into public.outside_placement_partner (name, kind, license_number, address_line, city, state, zip, phone,
                                                  email, billing_email, contact_name, contact_title, contact_phone,
                                                  contact_email, notes, created_by, updated_by)
    values (v_name, coalesce(public.outside_placement_txt(p, 'kind'), 'facility'),
            public.outside_placement_txt(p, 'license_number'), public.outside_placement_txt(p, 'address_line'),
            public.outside_placement_txt(p, 'city'), coalesce(public.outside_placement_txt(p, 'state'), 'CA'),
            public.outside_placement_txt(p, 'zip'), public.outside_placement_txt(p, 'phone'),
            public.outside_placement_txt(p, 'email'), public.outside_placement_txt(p, 'billing_email'),
            public.outside_placement_txt(p, 'contact_name'), public.outside_placement_txt(p, 'contact_title'),
            public.outside_placement_txt(p, 'contact_phone'), public.outside_placement_txt(p, 'contact_email'),
            public.outside_placement_txt(p, 'notes'), v_actor, v_actor)
    returning id into v_id;
    perform public.outside_placement_log('partner', v_id, null, v_id, 'created', jsonb_build_object('name', v_name));
  else
    update public.outside_placement_partner
       set name = v_name,
           kind = coalesce(public.outside_placement_txt(p, 'kind'), kind),
           license_number = public.outside_placement_txt(p, 'license_number'),
           address_line = public.outside_placement_txt(p, 'address_line'),
           city = public.outside_placement_txt(p, 'city'),
           state = coalesce(public.outside_placement_txt(p, 'state'), 'CA'),
           zip = public.outside_placement_txt(p, 'zip'),
           phone = public.outside_placement_txt(p, 'phone'),
           email = public.outside_placement_txt(p, 'email'),
           billing_email = public.outside_placement_txt(p, 'billing_email'),
           contact_name = public.outside_placement_txt(p, 'contact_name'),
           contact_title = public.outside_placement_txt(p, 'contact_title'),
           contact_phone = public.outside_placement_txt(p, 'contact_phone'),
           contact_email = public.outside_placement_txt(p, 'contact_email'),
           notes = public.outside_placement_txt(p, 'notes'),
           is_active = coalesce((p ->> 'is_active')::boolean, is_active),
           updated_by = v_actor, updated_at = now()
     where id = v_id;
    if not found then
      raise exception 'That placement partner no longer exists.' using errcode = 'P0002';
    end if;
    perform public.outside_placement_log('partner', v_id, null, v_id, 'updated', '{}'::jsonb);
  end if;
  return v_id;
end;
$$;
revoke all on function public.outside_placement_partner_save(jsonb) from public, anon;
grant execute on function public.outside_placement_partner_save(jsonb) to authenticated, service_role;

-- p_action: 'sent' (sent for signature, e.g. through PandaDoc), 'signed' (signed copy uploaded), 'clear' (back to none).
create or replace function public.outside_placement_contract_set(
  p_partner uuid, p_action text, p_signed_on date default null, p_document_path text default null,
  p_reference text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_prev jsonb;
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can change a partner contract.'
      using errcode = '42501';
  end if;
  if not exists (select 1 from public.outside_placement_partner where id = p_partner) then
    raise exception 'That placement partner no longer exists.' using errcode = 'P0002';
  end if;
  if (p_action = 'clear' or (p_action = 'signed' and exists (select 1 from public.outside_placement_partner
                                                              where id = p_partner and contract_status = 'signed')))
     and not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can remove or replace a signed contract.'
      using errcode = '42501';
  end if;
  select jsonb_build_object('status', contract_status, 'signed_on', contract_signed_on, 'document_path', contract_document_path)
    into v_prev from public.outside_placement_partner where id = p_partner;
  if p_action = 'sent' then
    update public.outside_placement_partner
       set contract_status = case when contract_status = 'signed' then contract_status else 'sent' end,
           contract_sent_at = now(),
           contract_reference = coalesce(nullif(btrim(p_reference), ''), contract_reference),
           updated_by = v_actor, updated_at = now()
     where id = p_partner;
  elsif p_action = 'signed' then
    if p_signed_on is null or nullif(btrim(p_document_path), '') is null then
      raise exception 'Upload the signed contract and enter the date it was signed.' using errcode = '22023';
    end if;
    if p_document_path !~ ('^' || p_partner::text || '/contract/[0-9a-f-]{36}\.(pdf|png|jpg|jpeg|webp)$') then
      raise exception 'The contract file is not stored under this partner.' using errcode = '22023';
    end if;
    if p_signed_on > public.outside_placement_today() then
      raise exception 'The signed date cannot be in the future.' using errcode = '22023';
    end if;
    update public.outside_placement_partner
       set contract_status = 'signed', contract_signed_on = p_signed_on, contract_document_path = p_document_path,
           contract_reference = coalesce(nullif(btrim(p_reference), ''), contract_reference),
           updated_by = v_actor, updated_at = now()
     where id = p_partner;
  elsif p_action = 'clear' then
    update public.outside_placement_partner
       set contract_status = 'none', contract_sent_at = null, contract_signed_on = null, contract_document_path = null,
           updated_by = v_actor, updated_at = now()
     where id = p_partner;
  else
    raise exception 'Unknown contract action %.', p_action using errcode = '22023';
  end if;
  perform public.outside_placement_log('partner', p_partner, null, p_partner, 'contract_' || p_action,
                                       jsonb_build_object('signed_on', p_signed_on, 'reference', p_reference,
                                                          'document_path', p_document_path, 'previous', v_prev));
end;
$$;
revoke all on function public.outside_placement_contract_set(uuid, text, date, text, text) from public, anon;
grant execute on function public.outside_placement_contract_set(uuid, text, date, text, text) to authenticated, service_role;

-- ── 6. placements ─────────────────────────────────────────────────────────────────────────────────────────────────
-- Dry run (default) writes nothing and returns the bills it would create.
create or replace function public.outside_placement_create(p jsonb, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_partner uuid := nullif(p ->> 'partner_id', '')::uuid;
  v_name text := public.outside_placement_txt(p, 'resident_name');
  v_move date := nullif(p ->> 'move_in_date', '')::date;
  v_rate numeric(12,2) := nullif(p ->> 'monthly_rate', '')::numeric;
  v_fee numeric(12,2) := coalesce(nullif(p ->> 'fee_amount', '')::numeric, nullif(p ->> 'monthly_rate', '')::numeric);
  v_plan text := public.outside_placement_txt(p, 'fee_plan');
  v_doc text := public.outside_placement_txt(p, 'agreement_document_path');
  v_signed date := nullif(p ->> 'agreement_signed_on', '')::date;
  v_lead uuid := nullif(p ->> 'lead_id', '')::uuid;
  v_today date := public.outside_placement_today();
  v_id uuid;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  pr record;
  v_preview jsonb;
  v_running numeric(12,2) := 0;
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can add a placement.'
      using errcode = '42501';
  end if;
  select * into pr from public.outside_placement_partner where id = v_partner;
  if not found then
    raise exception 'Pick the placement partner first.' using errcode = '22023';
  end if;
  if pr.contract_status <> 'signed' then
    raise exception '% has no signed placement contract on file yet. Upload the signed contract first.', pr.name
      using errcode = '22023';
  end if;
  if not pr.is_active then
    raise exception '% is marked inactive.', pr.name using errcode = '22023';
  end if;
  if v_name is null then raise exception 'Enter the resident''s full name.' using errcode = '22023'; end if;
  if v_move is null then raise exception 'Enter the move-in date.' using errcode = '22023'; end if;
  if v_move > v_today + 60 or v_move < v_today - 730 then
    raise exception 'Check the move-in date.' using errcode = '22023';
  end if;
  if v_rate is null or v_rate <= 0 then raise exception 'Enter the monthly rate at move-in.' using errcode = '22023'; end if;
  if v_fee is null or v_fee <= 0 then raise exception 'Enter the placement fee.' using errcode = '22023'; end if;
  if v_fee <> v_rate and not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can set a fee other than 100%% of the monthly rate.'
      using errcode = '42501';
  end if;
  if v_plan is null or not exists (select 1 from public.outside_placement_plan_schedule(v_plan)) then
    raise exception 'Choose how the fee is paid.' using errcode = '22023';
  end if;
  if v_signed is not null and v_signed > v_today then
    raise exception 'The agreement date cannot be in the future.' using errcode = '22023';
  end if;
  if v_doc is not null and v_doc !~ ('^' || v_partner::text || '/agreement/[0-9a-f-]{36}\.(pdf|png|jpg|jpeg|webp)$') then
    raise exception 'The agreement file is not stored under this partner.' using errcode = '22023';
  end if;
  if exists (select 1 from public.outside_placement
              where partner_id = v_partner and lower(btrim(resident_name)) = lower(v_name)
                and move_in_date = v_move and status <> 'cancelled') then
    raise exception 'This placement is already recorded (same resident, partner and move-in date).' using errcode = '23505';
  end if;

  select jsonb_agg(jsonb_build_object(
           'installment_no', x.installment_no, 'pct', x.pct, 'amount', x.amt,
           'due_date', v_move + x.due_day, 'late_after', v_move + x.late_day) order by x.installment_no)
    into v_preview
    from (
      select s.*, case when s.installment_no = max(s.installment_no) over ()
                       then v_fee - coalesce(sum(round(v_fee * s.pct / 100, 2)) over (order by s.installment_no
                                                  rows between unbounded preceding and 1 preceding), 0)
                       else round(v_fee * s.pct / 100, 2) end as amt
        from public.outside_placement_plan_schedule(v_plan) s
    ) x;

  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'bills', v_preview, 'fee_amount', v_fee);
  end if;

  insert into public.outside_placement (partner_id, resident_name, move_in_date, monthly_rate, fee_amount, fee_plan,
                                        agreement_document_path, agreement_signed_on, agreement_reference, lead_id,
                                        notes, created_by, updated_by)
  values (v_partner, v_name, v_move, v_rate, v_fee, v_plan, v_doc, v_signed,
          public.outside_placement_txt(p, 'agreement_reference'), v_lead, public.outside_placement_txt(p, 'notes'),
          v_actor, v_actor)
  returning id into v_id;
  perform public.outside_placement_make_bills(v_id);
  perform public.outside_placement_log('placement', v_id, v_id, v_partner, 'created',
    jsonb_build_object('fee_amount', v_fee, 'fee_plan', v_plan, 'move_in_date', v_move, 'monthly_rate', v_rate));
  return jsonb_build_object('dry_run', false, 'id', v_id, 'bills', v_preview, 'fee_amount', v_fee);
end;
$$;
revoke all on function public.outside_placement_create(jsonb, boolean) from public, anon;
grant execute on function public.outside_placement_create(jsonb, boolean) to authenticated, service_role;

-- Non-money details: resident name, notes, the resident agreement.
create or replace function public.outside_placement_update(p_id uuid, p jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pl record;
  v_doc text := public.outside_placement_txt(p, 'agreement_document_path');
  v_signed date := nullif(p ->> 'agreement_signed_on', '')::date;
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can change a placement.'
      using errcode = '42501';
  end if;
  select * into pl from public.outside_placement where id = p_id for update;
  if not found then raise exception 'That placement no longer exists.' using errcode = 'P0002'; end if;
  -- lock order everywhere: placement, then its bills (payment_record / payment_void take the same order)
  perform 1 from public.outside_placement_bill where placement_id = p_id order by id for update;
  if v_doc is not null and v_doc !~ ('^' || pl.partner_id::text || '/agreement/[0-9a-f-]{36}\.(pdf|png|jpg|jpeg|webp)$') then
    raise exception 'The agreement file is not stored under this partner.' using errcode = '22023';
  end if;
  if v_signed is not null and v_signed > public.outside_placement_today() then
    raise exception 'The agreement date cannot be in the future.' using errcode = '22023';
  end if;
  update public.outside_placement
     set resident_name = coalesce(public.outside_placement_txt(p, 'resident_name'), resident_name),
         notes = case when p ? 'notes' then public.outside_placement_txt(p, 'notes') else notes end,
         agreement_document_path = coalesce(v_doc, agreement_document_path),
         agreement_signed_on = coalesce(v_signed, agreement_signed_on),
         agreement_reference = coalesce(public.outside_placement_txt(p, 'agreement_reference'), agreement_reference),
         updated_by = public.effective_actor_uuid(auth.uid()), updated_at = now()
   where id = p_id;
  perform public.outside_placement_log('placement', p_id, p_id, pl.partner_id, 'updated', '{}'::jsonb);
end;
$$;
revoke all on function public.outside_placement_update(uuid, jsonb) from public, anon;
grant execute on function public.outside_placement_update(uuid, jsonb) to authenticated, service_role;

-- Change move-in date / rate / fee / plan (money seats). Refused once any payment is recorded on the placement.
-- Voids the open bills and creates a new set.
create or replace function public.outside_placement_replan(
  p_id uuid, p_move_in date, p_monthly_rate numeric, p_fee numeric, p_plan text, p_reason text,
  p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pl record;
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can change a placement fee.' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Say why the fee is changing.' using errcode = '22023'; end if;
  select * into pl from public.outside_placement where id = p_id for update;
  if not found then raise exception 'That placement no longer exists.' using errcode = 'P0002'; end if;
  -- lock order everywhere: placement, then its bills (payment_record / payment_void take the same order)
  perform 1 from public.outside_placement_bill where placement_id = p_id order by id for update;
  if pl.status <> 'active' then raise exception 'Only an active placement can be re-planned.' using errcode = '22023'; end if;
  if exists (select 1 from public.outside_placement_payment pay join public.outside_placement_bill b on b.id = pay.bill_id
              where b.placement_id = p_id and pay.voided_at is null) then
    raise exception 'A payment is already recorded on this placement. Void the payment first, or record an early departure.'
      using errcode = '22023';
  end if;
  if p_move_in is null or p_monthly_rate is null or p_monthly_rate <= 0 or p_fee is null or p_fee <= 0
     or not exists (select 1 from public.outside_placement_plan_schedule(p_plan)) then
    raise exception 'Enter the move-in date, monthly rate, fee and payment plan.' using errcode = '22023';
  end if;
  if p_move_in > public.outside_placement_today() + 60 or p_move_in < public.outside_placement_today() - 730 then
    raise exception 'Check the move-in date.' using errcode = '22023';
  end if;
  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'would_void',
      (select count(*) from public.outside_placement_bill where placement_id = p_id and status = 'open'));
  end if;
  perform public.outside_placement_void_unpaid(p_id, 'Fee re-planned: ' || btrim(p_reason));
  update public.outside_placement
     set move_in_date = p_move_in, monthly_rate = p_monthly_rate, fee_amount = p_fee, fee_plan = p_plan,
         updated_by = public.effective_actor_uuid(auth.uid()), updated_at = now()
   where id = p_id;
  perform public.outside_placement_make_bills(p_id);
  perform public.outside_placement_log('placement', p_id, p_id, pl.partner_id, 'replanned',
    jsonb_build_object('reason', p_reason, 'old', jsonb_build_object('move_in_date', pl.move_in_date,
      'monthly_rate', pl.monthly_rate, 'fee_amount', pl.fee_amount, 'fee_plan', pl.fee_plan),
      'new', jsonb_build_object('move_in_date', p_move_in, 'monthly_rate', p_monthly_rate, 'fee_amount', p_fee,
      'fee_plan', p_plan)));
  return jsonb_build_object('dry_run', false);
end;
$$;
revoke all on function public.outside_placement_replan(uuid, date, numeric, numeric, text, text, boolean) from public, anon;
grant execute on function public.outside_placement_replan(uuid, date, numeric, numeric, text, text, boolean) to authenticated, service_role;

-- Early departure (moved out or passed away within the first 30 days): the facility owes 30% of the fee only.
-- Unpaid bills are voided; a partly paid bill is closed at what was paid; one new bill covers what is still owed
-- toward the 30%. If more than 30% was already paid, the result says so (SSP does not refund residents).
create or replace function public.outside_placement_early_departure(
  p_id uuid, p_departure date, p_note text, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pl record;
  b record;
  v_target numeric(12,2);
  v_paid numeric(12,2);
  v_owed numeric(12,2);
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can record an early departure.' using errcode = '42501';
  end if;
  select * into pl from public.outside_placement where id = p_id for update;
  if not found then raise exception 'That placement no longer exists.' using errcode = 'P0002'; end if;
  -- lock order everywhere: placement, then its bills (payment_record / payment_void take the same order)
  perform 1 from public.outside_placement_bill where placement_id = p_id order by id for update;
  if pl.status <> 'active' then raise exception 'This placement is not active.' using errcode = '22023'; end if;
  if p_departure is null or p_departure < pl.move_in_date then
    raise exception 'Enter the departure date (on or after the move-in date).' using errcode = '22023';
  end if;
  if p_departure > pl.move_in_date + 30 then
    raise exception 'The early-departure rule covers the first 30 days only (move-in %).', to_char(pl.move_in_date, 'MM/DD/YYYY')
      using errcode = '22023';
  end if;
  if p_departure > public.outside_placement_today() then
    raise exception 'The departure date cannot be in the future.' using errcode = '22023';
  end if;
  v_target := round(pl.fee_amount * public.outside_placement_early_departure_pct() / 100, 2);
  select coalesce(sum(pay.amount), 0) into v_paid
    from public.outside_placement_payment pay join public.outside_placement_bill b2 on b2.id = pay.bill_id
   where b2.placement_id = p_id and pay.voided_at is null;
  v_owed := greatest(v_target - v_paid, 0);

  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'owed_total', v_target, 'already_paid', v_paid, 'new_bill', v_owed,
                              'overpaid', greatest(v_paid - v_target, 0));
  end if;

  perform public.outside_placement_void_unpaid(p_id, 'Early departure');
  for b in select * from public.outside_placement_bill
            where placement_id = p_id and status = 'open' and amount_paid > 0 for update
  loop
    update public.outside_placement_bill
       set amount = amount_paid, balance = 0, status = 'paid', updated_at = now()
     where id = b.id;
    perform public.outside_placement_close_late_task(b.id, 'cancelled', 'Cancelled - early departure.');
    perform public.outside_placement_log('bill', b.id, p_id, pl.partner_id, 'reduced_for_early_departure',
      jsonb_build_object('old_amount', b.amount, 'new_amount', b.amount_paid));
  end loop;
  update public.outside_placement
     set status = 'early_departure', departure_date = p_departure, status_note = nullif(btrim(p_note), ''),
         early_departure_overpaid = greatest(v_paid - v_target, 0),
         updated_by = public.effective_actor_uuid(auth.uid()), updated_at = now()
   where id = p_id;
  if v_owed > 0 then
    perform public.outside_placement_make_bills(p_id, v_owed);
  end if;
  perform public.outside_placement_log('placement', p_id, p_id, pl.partner_id, 'early_departure',
    jsonb_build_object('departure_date', p_departure, 'note', p_note, 'owed_total', v_target, 'already_paid', v_paid,
                       'new_bill', v_owed));
  return jsonb_build_object('dry_run', false, 'owed_total', v_target, 'already_paid', v_paid, 'new_bill', v_owed,
                            'overpaid', greatest(v_paid - v_target, 0));
end;
$$;
revoke all on function public.outside_placement_early_departure(uuid, date, text, boolean) from public, anon;
grant execute on function public.outside_placement_early_departure(uuid, date, text, boolean) to authenticated, service_role;

-- Cancel a placement that did not happen (no fee owed). Refused once a payment is recorded.
create or replace function public.outside_placement_cancel(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pl record;
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can cancel a placement.' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Say why the placement is cancelled.' using errcode = '22023'; end if;
  select * into pl from public.outside_placement where id = p_id for update;
  if not found then raise exception 'That placement no longer exists.' using errcode = 'P0002'; end if;
  -- lock order everywhere: placement, then its bills (payment_record / payment_void take the same order)
  perform 1 from public.outside_placement_bill where placement_id = p_id order by id for update;
  if pl.status = 'cancelled' then return; end if;
  if exists (select 1 from public.outside_placement_payment pay join public.outside_placement_bill b on b.id = pay.bill_id
              where b.placement_id = p_id and pay.voided_at is null) then
    raise exception 'A payment is recorded on this placement. Void it first, or record an early departure.' using errcode = '22023';
  end if;
  perform public.outside_placement_void_unpaid(p_id, 'Placement cancelled: ' || btrim(p_reason));
  update public.outside_placement
     set status = 'cancelled', status_note = btrim(p_reason),
         updated_by = public.effective_actor_uuid(auth.uid()), updated_at = now()
   where id = p_id;
  perform public.outside_placement_log('placement', p_id, p_id, pl.partner_id, 'cancelled', jsonb_build_object('reason', p_reason));
end;
$$;
revoke all on function public.outside_placement_cancel(uuid, text) from public, anon;
grant execute on function public.outside_placement_cancel(uuid, text) to authenticated, service_role;

-- ── 7. bills and payments ─────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.outside_placement_bill_mark_sent(p_bill uuid, p_sent_to text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  b record;
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can mark a bill sent.' using errcode = '42501';
  end if;
  select * into b from public.outside_placement_bill where id = p_bill for update;
  if not found then raise exception 'That bill no longer exists.' using errcode = 'P0002'; end if;
  if b.status = 'void' then raise exception 'This bill is void.' using errcode = '22023'; end if;
  update public.outside_placement_bill
     set sent_at = now(), sent_to = nullif(btrim(p_sent_to), ''), sent_by = public.effective_actor_uuid(auth.uid()),
         updated_at = now()
   where id = p_bill;
  perform public.outside_placement_log('bill', p_bill, b.placement_id, null, 'marked_sent', jsonb_build_object('to', p_sent_to));
end;
$$;
revoke all on function public.outside_placement_bill_mark_sent(uuid, text) from public, anon;
grant execute on function public.outside_placement_bill_mark_sent(uuid, text) to authenticated, service_role;

create or replace function public.outside_placement_payment_record(
  p_bill uuid, p_amount numeric, p_paid_on date, p_method text, p_reference text default null,
  p_notes text default null, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  b record;
  v_id uuid;
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can record a payment.' using errcode = '42501';
  end if;
  perform 1 from public.outside_placement
   where id = (select placement_id from public.outside_placement_bill where id = p_bill) for update;
  select * into b from public.outside_placement_bill where id = p_bill for update;
  if not found then raise exception 'That bill no longer exists.' using errcode = 'P0002'; end if;
  if b.status <> 'open' then raise exception 'This bill is % - nothing is owed on it.', b.status using errcode = '22023'; end if;
  if p_amount is null or round(p_amount, 2) <= 0 then raise exception 'Enter the amount received.' using errcode = '22023'; end if;
  if round(p_amount, 2) > b.balance then
    raise exception 'The amount is more than this bill''s balance (%).', to_char(b.balance, 'FM$999,999,990.00')
      using errcode = '22023';
  end if;
  if p_paid_on is null or p_paid_on > public.outside_placement_today() then
    raise exception 'Enter the date the payment was received (not in the future).' using errcode = '22023';
  end if;
  if p_method not in ('check', 'ach', 'zelle', 'card', 'cash', 'other') then
    raise exception 'Choose how it was paid.' using errcode = '22023';
  end if;
  if p_method = 'check' and nullif(btrim(p_reference), '') is null then
    raise exception 'Enter the check number.' using errcode = '22023';
  end if;
  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'new_balance', b.balance - round(p_amount, 2));
  end if;
  insert into public.outside_placement_payment (bill_id, amount, paid_on, method, reference, notes, created_by)
  values (p_bill, round(p_amount, 2), p_paid_on, p_method, nullif(btrim(p_reference), ''), nullif(btrim(p_notes), ''),
          public.effective_actor_uuid(auth.uid()))
  returning id into v_id;
  perform public.outside_placement_bill_recompute(p_bill);
  perform public.outside_placement_log('payment', v_id, b.placement_id, null, 'recorded',
    jsonb_build_object('bill_id', p_bill, 'amount', round(p_amount, 2), 'method', p_method, 'reference', p_reference));
  return jsonb_build_object('dry_run', false, 'id', v_id,
    'new_balance', (select balance from public.outside_placement_bill where id = p_bill));
end;
$$;
revoke all on function public.outside_placement_payment_record(uuid, numeric, date, text, text, text, boolean) from public, anon;
grant execute on function public.outside_placement_payment_record(uuid, numeric, date, text, text, text, boolean) to authenticated, service_role;

create or replace function public.outside_placement_payment_void(p_payment uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pay record;
  b record;
  pl record;
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can void a payment.' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Say why the payment is voided.' using errcode = '22023'; end if;
  select * into pay from public.outside_placement_payment where id = p_payment for update;
  if not found then raise exception 'That payment no longer exists.' using errcode = 'P0002'; end if;
  if pay.voided_at is not null then return; end if;
  select * into pl from public.outside_placement
   where id = (select placement_id from public.outside_placement_bill where id = pay.bill_id) for update;
  select * into b from public.outside_placement_bill where id = pay.bill_id for update;
  if b.status = 'void' then raise exception 'The bill is void.' using errcode = '22023'; end if;
  -- A bill an early departure closed at what was paid holds money counted toward the 30%. Re-opening it would bill
  -- more than the agreement allows, so it is refused; the early-departure bill itself can still be voided normally.
  if pl.status = 'early_departure' and exists (
       select 1 from public.outside_placement_event e
        where e.entity = 'bill' and e.entity_id = b.id and e.action = 'reduced_for_early_departure') then
    raise exception 'This payment was counted when the early departure was settled. Ask an executive to correct it by hand.'
      using errcode = '22023';
  end if;
  update public.outside_placement_payment
     set voided_at = now(), voided_by = public.effective_actor_uuid(auth.uid()), void_reason = btrim(p_reason)
   where id = p_payment;
  perform public.outside_placement_bill_recompute(pay.bill_id);
  perform public.outside_placement_log('payment', p_payment, b.placement_id, null, 'voided',
    jsonb_build_object('reason', p_reason, 'amount', pay.amount));
end;
$$;
revoke all on function public.outside_placement_payment_void(uuid, text) from public, anon;
grant execute on function public.outside_placement_payment_void(uuid, text) to authenticated, service_role;

create or replace function public.outside_placement_bill_void(p_bill uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  b record;
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can void a bill.' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'Say why the bill is voided.' using errcode = '22023'; end if;
  select * into b from public.outside_placement_bill where id = p_bill for update;
  if not found then raise exception 'That bill no longer exists.' using errcode = 'P0002'; end if;
  if b.status = 'void' then return; end if;
  if exists (select 1 from public.outside_placement_payment where bill_id = p_bill and voided_at is null) then
    raise exception 'A payment is recorded on this bill. Void the payment first.' using errcode = '22023';
  end if;
  update public.outside_placement_bill
     set status = 'void', balance = 0, voided_at = now(), voided_by = public.effective_actor_uuid(auth.uid()),
         void_reason = btrim(p_reason), updated_at = now()
   where id = p_bill;
  perform public.outside_placement_close_late_task(p_bill, 'cancelled', 'Cancelled - the bill was voided: ' || btrim(p_reason));
  perform public.outside_placement_log('bill', p_bill, b.placement_id, null, 'voided', jsonb_build_object('reason', p_reason));
end;
$$;
revoke all on function public.outside_placement_bill_void(uuid, text) from public, anon;
grant execute on function public.outside_placement_bill_void(uuid, text) to authenticated, service_role;

-- ── 8. the one read for the screens ───────────────────────────────────────────────────────────────────────────────
create or replace function public.outside_placement_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := public.outside_placement_today();
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can open Outside Placements.'
      using errcode = '42501';
  end if;
  return jsonb_build_object(
    'today', v_today,
    'me', jsonb_build_object('can_money', public.can_manage_outside_placement_money()),
    'company', (select jsonb_build_object('llc_id', l.llc_id, 'name', l.name, 'address', l.principal_address,
                        'remit_to_name', l.remit_to_name, 'remit_to_address', l.remit_to_address,
                        'remit_instructions', l.remit_instructions, 'phone', l.phone, 'email', l.email,
                        'has_stripe', l.stripe_connect_account_id is not null)
                  from public.llc l where l.llc_id = 'LLC-0014'),
    'partners', coalesce((select jsonb_agg(to_jsonb(p) order by lower(p.name)) from public.outside_placement_partner p), '[]'::jsonb),
    'placements', coalesce((select jsonb_agg(to_jsonb(x) order by x.move_in_date desc, x.created_at desc)
                              from public.outside_placement x), '[]'::jsonb),
    'bills', coalesce((select jsonb_agg(to_jsonb(b) || jsonb_build_object(
                                 'is_late', b.status = 'open' and b.balance > 0 and v_today > b.late_after,
                                 'is_due', b.status = 'open' and b.balance > 0 and v_today >= b.due_date)
                               order by b.due_date, b.installment_no)
                         from public.outside_placement_bill b), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(to_jsonb(pay) order by pay.paid_on desc, pay.created_at desc)
                            from public.outside_placement_payment pay), '[]'::jsonb),
    'names', coalesce((select jsonb_object_agg(up.id::text, coalesce(nullif(btrim(coalesce(up.display_name, concat_ws(' ', up.first_name, up.last_name))), ''), up.email))
                         from public.user_profile up
                        where up.id in (select created_by from public.outside_placement_payment
                                        union select sent_by from public.outside_placement_bill
                                        union select created_by from public.outside_placement)), '{}'::jsonb)
  );
end;
$$;
revoke all on function public.outside_placement_overview() from public, anon;
grant execute on function public.outside_placement_overview() to authenticated, service_role;

-- History of one placement (or partner).
create or replace function public.outside_placement_history(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can open Outside Placements.'
      using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('action', e.action, 'entity', e.entity, 'detail', e.detail, 'at', e.at,
                                        'by', coalesce(nullif(btrim(coalesce(up.display_name, concat_ws(' ', up.first_name, up.last_name))), ''), up.email, 'System'))
                     order by e.at desc, e.id desc)
      from public.outside_placement_event e
      left join public.user_profile up on up.id = e.actor_id
     where e.placement_id = p_id or e.partner_id = p_id or e.entity_id = p_id), '[]'::jsonb);
end;
$$;
revoke all on function public.outside_placement_history(uuid) from public, anon;
grant execute on function public.outside_placement_history(uuid) to authenticated, service_role;

-- ── 9. late bills -> the accountant's collections task (daily) ────────────────────────────────────────────────────
-- One open task per late bill. A bill whose task was closed by hand without payment gets a new one 7 days later.
create or replace function public.outside_placement_late_sweep(p_dry_run boolean default true)
returns table (bill_id uuid, action text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := public.outside_placement_today();
  v_assignee uuid;
  r record;
  v_task uuid;
begin
  if auth.uid() is not null and not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can run this.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('outside_placement_late_sweep'));
  v_assignee := public.outside_placement_late_assignee();

  -- close tasks for bills that are no longer late
  for r in
    select t.source_entity_id as bid from public.task t
     where t.task_type = 'outside_placement_late' and t.status not in ('approved', 'cancelled')
       and not exists (select 1 from public.outside_placement_bill b
                        where b.id = t.source_entity_id and b.status = 'open' and b.balance > 0)
  loop
    bill_id := r.bid; action := 'close'; return next;
    if not p_dry_run then
      perform public.outside_placement_close_late_task(r.bid, 'approved', 'Closed automatically - nothing is owed on the bill now.');
    end if;
  end loop;

  for r in
    select b.*, pl.resident_name, pl.move_in_date, pr.name as partner_name, pr.contact_name, pr.contact_phone, pr.phone
      from public.outside_placement_bill b
      join public.outside_placement pl on pl.id = b.placement_id
      join public.outside_placement_partner pr on pr.id = pl.partner_id
     where b.status = 'open' and b.balance > 0 and v_today > b.late_after
       and not exists (select 1 from public.task t
                        where t.task_type = 'outside_placement_late' and t.source_entity_id = b.id
                          and (t.status not in ('approved', 'cancelled')
                               -- closed by hand without payment: wait 7 days before asking again; a task the CRM
                               -- closed itself (the bill was paid, then the payment bounced) does not hold it back
                               or (t.closed_at > now() - interval '7 days'
                                   and coalesce(t.review_note, '') not like 'Closed automatically%')))
  loop
    bill_id := r.id;
    action := case when v_assignee is null then 'no_accountant' else 'create' end;
    return next;
    if p_dry_run or v_assignee is null then continue; end if;
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             department, last_activity_at)
    values (
      'Collect late placement fee: ' || r.partner_name || ' - bill ' || r.number,
      r.partner_name || ' has not paid placement bill ' || r.number || ' (' || r.label || ') for '
        || r.resident_name || '. Balance ' || to_char(r.balance, 'FM$999,999,990.00') || ', due '
        || to_char(r.due_date, 'MM/DD/YYYY') || ', late after ' || to_char(r.late_after, 'MM/DD/YYYY') || '.'
        || coalesce(E'\nContact: ' || r.contact_name, '') || coalesce(E'\nPhone: ' || coalesce(r.contact_phone, r.phone), '')
        || E'\nOpen: /outside-placements?bill=' || r.id::text,
      'The payment is recorded on Outside Placements (the task closes by itself), or the bill is voided with a reason.',
      v_today, 'high', 'auto', 'outside_placement_late',
      v_assignee, v_assignee, v_assignee, 'pending', 'outside_placement_bill', r.id, 'accounting', now())
    returning id into v_task;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task, 'created', null, 'pending', null, 'Created for a late outside placement bill');
  end loop;
end;
$$;
revoke all on function public.outside_placement_late_sweep(boolean) from public, anon;
grant execute on function public.outside_placement_late_sweep(boolean) to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here - outside-placement-late-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'outside-placement-late-daily') then
    return;
  end if;
  perform cron.schedule('outside-placement-late-daily', '25 15 * * *',
                        'select count(*) from public.outside_placement_late_sweep(false);');
end $$;

-- ── 10. private bucket for contracts and agreements ───────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('outside-placement-docs', 'outside-placement-docs', false, 20971520,
        array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "outside_placement_docs_select" on storage.objects;
create policy "outside_placement_docs_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'outside-placement-docs' and public.can_view_outside_placements());

drop policy if exists "outside_placement_docs_insert" on storage.objects;
create policy "outside_placement_docs_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'outside-placement-docs'
    and public.can_view_outside_placements()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(contract|agreement)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg|jpeg|webp)$'
  );

notify pgrst, 'reload schema';

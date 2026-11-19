-- Placement Payouts, PHASE B: real payments.
--
-- Phase A (20261118042615) records what is owed. Phase B records the money that
-- leaves: one placement at a time, one line / one outside-company row per call,
-- through record_placement_payout() only.
--
--   Jose Aranda   1099 contractor. check_register (check_type 'contractor',
--                 category 320) + contractor_payment (payment_type
--                 'placement_commission', taxable_1099), ACH from LLC-0014.
--   Mike Her      OWNER DRAW. check_register ONLY (check_type 'payment',
--                 category 920, memo "OWNER DRAW - placement commission - not
--                 for 1099-NEC"). NO contractor_payment row. check_type is not
--                 'contractor', so form_1099_report_rows() and the 1099 auto
--                 flag never see it (the same convention as the existing
--                 owner-draw checks).
--   Outside co.   check_register (check_type 'contractor', category 430, the
--                 Pearls precedent) + contractor_payment, to the vendor chosen
--                 on placement_company_terms.vendor_id. Method is a parameter.
--                 (Whether placement-company fees are 1099-reportable is a
--                 question for the CPA; the books follow the Pearls precedent.)
--                 The PAYING company is the company that owns the home the
--                 resident moved into (owner decision 2026-11-18): the page
--                 pre-selects it, every company stays selectable, and paying
--                 from another company WARNS (never blocks). The payment's
--                 facility_id is that home, so the cost lands on the home; the
--                 expense category stays 430. Mike / Jose payments keep
--                 facility_id NULL and are always LLC-0014 / Chase 2327.
--   Placement fee (placement_fee_item): OUT of scope. Its manual Paid marker,
--                 Mark paid and Reopen work exactly as in Phase A.
--
-- Nothing here takes an amount from the client: the amount is the Phase A row's.
-- W-9 / tax-ID gaps WARN (vendor_1099_payment_warnings) and never block.
--
-- Pay-twice protections (the ride-lock pattern from Transportation Payouts):
--   * check_register_id / contractor_payment_id on placement_payout_line and
--     placement_company_item are set or cleared only by record_placement_payout
--     and the void trigger (transaction-local flag app.placement_payout_link);
--     any other write that touches them is refused (42501), a linked row can't
--     be deleted, and a linked row's amount / payee / state are frozen.
--   * placement_payout_payment is the permanent record of every payment this
--     feature made. Its unique indexes allow ONE live payment per line / item,
--     and it lets the check and payment be locked after the link is released:
--     they can't be deleted, edited (amount, payee, LLC, coding, date, bank),
--     voided once cleared / bank-matched, or restored after a void.
--   * Voiding the payment OR its check voids the pair and releases the link
--     (the line is payable again); a company row goes back to Ready to pay.
--   * confirm_cancelled / restore / recheck / set_state refuse a payout with a
--     recorded payment. placement_payout_evaluate may still FLAG such a payout
--     (that blocks the unpaid rest); the flagged payout then waits for the
--     payment to be voided before it can be confirmed or restored.
--   * A Phase A manual "Paid" marker on an outside-company row is final for
--     payment: record_placement_payout refuses it, and reopening it needs a note
--     (logged in audit_log). 0 such rows exist today.
--
-- No data is written by this migration (no payment, vendor or Phase A row).

-- ── 0. constants (one definition each) ───────────────────────────────────────
create or replace function public.placement_pay_llc() returns text
language sql immutable set search_path = public as $$ select 'LLC-0014'::text $$;

-- Troy's decision 2026-11-18: these two vendor rows are the payees.
create or replace function public.placement_payee_vendor_id(p_payee text) returns uuid
language sql immutable set search_path = public as $$
  select case p_payee
           when 'Jose Aranda' then '583909e8-968d-487e-8ab8-cb2643890163'::uuid
           when 'Mike Her'    then 'c09acdda-5d4b-41c9-b225-ec7bcd7575ed'::uuid
         end
$$;

create or replace function public.placement_payee_mechanism(p_payee text) returns text
language sql immutable set search_path = public as $$
  select case p_payee when 'Jose Aranda' then 'contractor' when 'Mike Her' then 'owner_draw' end
$$;

-- The home a resident MOVED INTO and the company that owns it, by the standard
-- chain Assignment -> Bed -> Room -> Facility -> facility.llc_id (never
-- resident.llc_id). "Moved into" = the resident's FIRST assignment (earliest
-- start_date, then id), so a later transfer does not change who pays. No
-- assignment -> no row.
create or replace function public.placement_resident_home(p_resident_id uuid)
returns table (facility_id uuid, facility_name text, home_number text, facility_label text, llc_id text, llc_name text)
language sql stable security definer set search_path = public as $$
  select f.id, f.name, f.home_number::text,
         coalesce('#' || nullif(btrim(f.home_number::text), '') || ' ', '') || btrim(regexp_replace(f.name, '^#\d+\s*', '')),
         f.llc_id, l.name
    from public.assignment a
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    join public.facility f on f.id = rm.facility_id
    left join public.llc l on l.llc_id = f.llc_id
   where a.resident_id = p_resident_id
   order by a.start_date asc nulls last, a.id
   limit 1
$$;
revoke all on function public.placement_resident_home(uuid) from public, anon, authenticated;

-- ── 1. payment_type gains 'placement_commission' ─────────────────────────────
alter table public.contractor_payment drop constraint if exists contractor_payment_payment_type_check;
alter table public.contractor_payment add constraint contractor_payment_payment_type_check
  check (payment_type = any (array['contractor_payout', 'rate_correction', 'bonus', 'extra_days', 'transportation',
                                   'loan_advance', 'loan_repayment', 'reimbursement', 'other', 'placement_commission']));

-- ── 2. link columns, vendor on company terms ─────────────────────────────────
alter table public.placement_payout_line
  add column if not exists check_register_id    uuid references public.check_register(id),
  add column if not exists contractor_payment_id uuid references public.contractor_payment(id);
alter table public.placement_company_item
  add column if not exists check_register_id    uuid references public.check_register(id),
  add column if not exists contractor_payment_id uuid references public.contractor_payment(id);
alter table public.placement_company_terms
  add column if not exists vendor_id uuid references public.vendor(id);

create index if not exists placement_payout_line_check_idx on public.placement_payout_line (check_register_id) where check_register_id is not null;
create index if not exists placement_company_item_check_idx on public.placement_company_item (check_register_id) where check_register_id is not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'placement_payout_line_payment_link_check'
                   and conrelid = 'public.placement_payout_line'::regclass) then
    alter table public.placement_payout_line add constraint placement_payout_line_payment_link_check
      check (contractor_payment_id is null or check_register_id is not null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'placement_company_item_payment_link_check'
                   and conrelid = 'public.placement_company_item'::regclass) then
    alter table public.placement_company_item add constraint placement_company_item_payment_link_check
      check ((contractor_payment_id is null or check_register_id is not null)
             and (check_register_id is null or state = 'paid'));
  end if;
end $$;

-- ── 3. permanent record of every payment this feature made ───────────────────
create table if not exists public.placement_payout_payment (
  id                    uuid primary key default gen_random_uuid(),
  kind                  text not null,                       -- 'line' | 'company_item'
  payout_id             uuid not null references public.placement_payout(id),
  line_id               uuid references public.placement_payout_line(id),
  company_item_id       uuid references public.placement_company_item(id),
  payee                 text not null,
  vendor_id             uuid not null references public.vendor(id),
  mechanism             text not null,                       -- 'contractor' | 'owner_draw'
  llc_id                text not null,
  bank_account_id       uuid not null references public.bank_account(id),
  amount                numeric(10,2) not null,
  pay_date              date not null,
  method                text not null,
  reference             text,
  check_register_id     uuid not null references public.check_register(id),
  contractor_payment_id uuid references public.contractor_payment(id),
  recorded_by           uuid,
  recorded_at           timestamptz not null default now(),
  released_at           timestamptz,
  released_reason       text,
  constraint placement_payout_payment_kind_check check (kind in ('line', 'company_item')),
  constraint placement_payout_payment_target_check check ((line_id is not null) <> (company_item_id is not null)),
  constraint placement_payout_payment_mechanism_check check (mechanism in ('contractor', 'owner_draw')),
  constraint placement_payout_payment_pair_check check ((mechanism = 'contractor') = (contractor_payment_id is not null)),
  constraint placement_payout_payment_amount_check check (amount > 0)
);
create unique index if not exists placement_payout_payment_line_live_uidx
  on public.placement_payout_payment (line_id) where line_id is not null and released_at is null;
create unique index if not exists placement_payout_payment_item_live_uidx
  on public.placement_payout_payment (company_item_id) where company_item_id is not null and released_at is null;
create unique index if not exists placement_payout_payment_check_uidx
  on public.placement_payout_payment (check_register_id);
create unique index if not exists placement_payout_payment_cp_uidx
  on public.placement_payout_payment (contractor_payment_id) where contractor_payment_id is not null;

alter table public.placement_payout_payment enable row level security;
revoke all on table public.placement_payout_payment from public, anon, authenticated, service_role;
create or replace trigger trg_audit_placement_payout_payment
  after insert or update or delete on public.placement_payout_payment
  for each row execute function public.record_audit_event();

-- ── 4. guard: only the Phase B functions set or clear the links ──────────────
create or replace function public.tg_placement_link_guard()
returns trigger language plpgsql set search_path to 'public' as $$
declare v_on boolean := coalesce(current_setting('app.placement_payout_link', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.check_register_id is not null or old.contractor_payment_id is not null then
      raise exception 'This row has a recorded payment, so it can''t be deleted. Void the payment on the Check Register instead.'
        using errcode = '23514';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if (new.check_register_id is not null or new.contractor_payment_id is not null) and not v_on then
      raise exception 'A placement row is marked paid or unpaid only by recording or voiding its payment (Placement Payouts / Check Register).'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.check_register_id is distinct from old.check_register_id
      or new.contractor_payment_id is distinct from old.contractor_payment_id) and not v_on then
    raise exception 'A placement row is marked paid or unpaid only by recording or voiding its payment (Placement Payouts / Check Register).'
      using errcode = '42501';
  end if;
  if (old.check_register_id is not null or old.contractor_payment_id is not null) and not v_on then
    if tg_table_name = 'placement_payout_line' then
      if new.amount is distinct from old.amount or new.payee is distinct from old.payee
         or new.payout_id is distinct from old.payout_id or new.resident_id is distinct from old.resident_id then
        raise exception 'This line has a recorded payment, so its amount and payee can''t be changed. Void the payment first.'
          using errcode = '23514';
      end if;
    else
      if new.amount is distinct from old.amount or new.company_name is distinct from old.company_name
         or new.state is distinct from old.state or new.paid_on is distinct from old.paid_on
         or new.payout_id is distinct from old.payout_id or new.resident_id is distinct from old.resident_id then
        raise exception 'This row has a recorded payment, so its amount and state can''t be changed. Void the payment first.'
          using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.tg_placement_link_guard() from public, anon, authenticated;

create or replace trigger trg_placement_payout_line_link_guard
  before insert or update or delete on public.placement_payout_line
  for each row execute function public.tg_placement_link_guard();
create or replace trigger trg_placement_company_item_link_guard
  before insert or update or delete on public.placement_company_item
  for each row execute function public.tg_placement_link_guard();

-- ── 5. guards on the payment tables (rows this feature created) ──────────────
create or replace function public.tg_check_register_placement_guard()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from public.placement_payout_payment where check_register_id = old.id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'This check paid a placement payout, so it can''t be deleted. Void it instead; the voided check stays as the history.'
      using errcode = '23514';
  end if;
  if new.amount is distinct from old.amount or new.vendor_id is distinct from old.vendor_id
     or new.llc_id is distinct from old.llc_id or new.check_type is distinct from old.check_type
     or new.category_id is distinct from old.category_id or new.check_date is distinct from old.check_date
     or new.bank_account_id is distinct from old.bank_account_id then
    raise exception 'This check paid a placement payout, so its amount, payee, LLC, coding, date and bank account can''t be edited (voided or not). Void it and record the payout again.'
      using errcode = '23514';
  end if;
  if new.status is distinct from old.status and coalesce(new.status, '') not in ('outstanding', 'cleared', 'void') then
    raise exception 'A check''s status must be outstanding, cleared or void.' using errcode = '23514';
  end if;
  if new.status = 'void' and old.status is distinct from 'void'
     and (old.status = 'cleared' or old.matched_bank_transaction_id is not null or old.matched_at is not null) then
    raise exception 'This check paid a placement payout and has cleared the bank or is matched to a bank line, so the money really went out and it can''t be voided. If it was a mistake, record the correction as a separate entry; if the bank match is wrong, have accounting undo the match first.'
      using errcode = '23514';
  end if;
  if old.status = 'void' and new.status is distinct from 'void' then
    raise exception 'This check paid a placement payout and was voided, so it can''t be restored. Record a new payment on Placement Payouts instead.'
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.tg_check_register_placement_guard() from public, anon, authenticated;
create or replace trigger trg_check_register_placement_guard
  before update or delete on public.check_register
  for each row execute function public.tg_check_register_placement_guard();

create or replace function public.tg_contractor_payment_placement_guard()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_on boolean := coalesce(current_setting('app.placement_payout_link', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.payment_type = 'placement_commission' and not v_on then
      raise exception 'placement_commission payments are recorded only by record_placement_payout.' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.payment_type = 'placement_commission'
     and old.payment_type is distinct from new.payment_type and not v_on then
    raise exception 'placement_commission payments are recorded only by record_placement_payout.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.placement_payout_payment where contractor_payment_id = old.id) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'This payment paid a placement payout, so it can''t be deleted. Void it instead; the voided record stays as the history.'
      using errcode = '23514';
  end if;
  if new.net_amount is distinct from old.net_amount or new.gross is distinct from old.gross
     or new.adjustments_total is distinct from old.adjustments_total or new.loan_deduction is distinct from old.loan_deduction
     or new.vendor_id is distinct from old.vendor_id or new.staff_id is distinct from old.staff_id
     or new.llc_id is distinct from old.llc_id or new.payment_type is distinct from old.payment_type
     or new.taxable_1099 is distinct from old.taxable_1099 or new.check_register_id is distinct from old.check_register_id
     or new.pay_date is distinct from old.pay_date or new.bank_account_id is distinct from old.bank_account_id
     or new.facility_id is distinct from old.facility_id
     or new.method is distinct from old.method or new.reference is distinct from old.reference then
    raise exception 'This payment is tied to the placement payout it paid, so its amount, payee, LLC, home, dates, method, reference and check can''t be edited (voided or not). Void it and record the payout again.'
      using errcode = '23514';
  end if;
  if new.status = 'voided' and old.status is distinct from 'voided'
     and (old.status = 'cleared'
          or exists (select 1 from public.check_register c
                      where c.id = old.check_register_id
                        and (c.status = 'cleared' or c.matched_bank_transaction_id is not null or c.matched_at is not null))) then
    raise exception 'This payment''s check has cleared the bank or is matched to a bank line, so the money really went out and the payment can''t be voided. Record a correction as a separate entry, or have accounting undo the bank match first.'
      using errcode = '23514';
  end if;
  if old.status = 'voided' and new.status is distinct from 'voided' then
    raise exception 'This payment paid a placement payout and was voided, so it can''t be restored. Record a new payment on Placement Payouts instead.'
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.tg_contractor_payment_placement_guard() from public, anon, authenticated;
create or replace trigger trg_contractor_payment_placement_guard
  before insert or update or delete on public.contractor_payment
  for each row execute function public.tg_contractor_payment_placement_guard();

-- ── 6. void releases the link ────────────────────────────────────────────────
create or replace function public.placement_release_payment(p_check_register_id uuid, p_contractor_payment_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  h record;
  v_prev text := coalesce(current_setting('app.placement_payout_link', true), '');
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'voided');
begin
  for h in
    select * from public.placement_payout_payment
     where released_at is null
       and (check_register_id = p_check_register_id or (p_contractor_payment_id is not null and contractor_payment_id = p_contractor_payment_id))
     for update
  loop
    perform set_config('app.placement_payout_link', 'on', true);
    update public.placement_payout_payment set released_at = now(), released_reason = v_reason where id = h.id;
    if h.line_id is not null then
      update public.placement_payout_line set check_register_id = null, contractor_payment_id = null where id = h.line_id;
    end if;
    if h.company_item_id is not null then
      update public.placement_company_item
         set check_register_id = null, contractor_payment_id = null, state = 'ready_to_pay',
             paid_on = null, paid_by = null, state_changed_at = now(), updated_at = now()
       where id = h.company_item_id;
    end if;
    if h.contractor_payment_id is not null then
      update public.contractor_payment
         set status = 'voided', notes = btrim(coalesce(notes, '') || ' — VOIDED: ' || v_reason)
       where id = h.contractor_payment_id and status <> 'voided';
    end if;
    update public.check_register
       set status = 'void', voided_at = coalesce(voided_at, now()), voided_reason = coalesce(voided_reason, v_reason)
     where id = h.check_register_id and status <> 'void';
    perform set_config('app.placement_payout_link', v_prev, true);
  end loop;
end $$;
revoke all on function public.placement_release_payment(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.tg_check_register_placement_void()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'void' and coalesce(old.status, '') <> 'void' then
    perform public.placement_release_payment(new.id, null, coalesce(new.voided_reason, 'voided on the Check Register'));
  end if;
  return new;
end $$;
revoke all on function public.tg_check_register_placement_void() from public, anon, authenticated;
create or replace trigger trg_check_register_placement_void
  after update of status on public.check_register
  for each row execute function public.tg_check_register_placement_void();

create or replace function public.tg_contractor_payment_placement_void()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'voided' and coalesce(old.status, '') <> 'voided' then
    perform public.placement_release_payment(new.check_register_id, new.id, 'payment voided');
  end if;
  return new;
end $$;
revoke all on function public.tg_contractor_payment_placement_void() from public, anon, authenticated;
create or replace trigger trg_contractor_payment_placement_void
  after update of status on public.contractor_payment
  for each row execute function public.tg_contractor_payment_placement_void();

-- ── 7. Phase A functions, with the paid-lock ─────────────────────────────────
create or replace function public.placement_payout_has_payment(p_payout_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.placement_payout_line l
                  where l.payout_id = p_payout_id and (l.check_register_id is not null or l.contractor_payment_id is not null))
      or exists (select 1 from public.placement_company_item i
                  where i.payout_id = p_payout_id and (i.check_register_id is not null or i.contractor_payment_id is not null))
$$;
revoke all on function public.placement_payout_has_payment(uuid) from public, anon, authenticated;

create or replace function public.placement_payout_confirm_cancelled(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare p public.placement_payout%rowtype;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_confirm_cancelled: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_confirm_cancelled: record not found' using errcode = '22023'; end if;
  if p.status <> 'cancel_review' then
    raise exception 'placement_payout_confirm_cancelled: only a flagged record can be confirmed (this one is %)', p.status using errcode = '22023';
  end if;
  if public.placement_payout_has_payment(p.id) then
    raise exception 'placement_payout_confirm_cancelled: a payment is recorded for this placement. Void it on the Check Register first.' using errcode = '22023';
  end if;
  update public.placement_payout
     set status = 'cancelled', decided_by = public.effective_actor_uuid(), decided_at = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
   where id = p.id;
  return jsonb_build_object('id', p.id, 'status', 'cancelled');
end $fn$;

create or replace function public.placement_payout_restore(p_id uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare p public.placement_payout%rowtype; v_status text;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_restore: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_restore: record not found' using errcode = '22023'; end if;
  if p.status <> 'cancel_review' then
    raise exception 'placement_payout_restore: only a flagged record can be restored (this one is %)', p.status using errcode = '22023';
  end if;
  if public.placement_payout_has_payment(p.id) then
    raise exception 'placement_payout_restore: a payment is recorded for this placement. Void it on the Check Register first.' using errcode = '22023';
  end if;
  v_status := case when p.total_amount is null then 'needs_review' else 'active' end;
  update public.placement_payout
     set status = v_status, restored_flag_key = p.flag_key,
         flag_reason = null, flag_key = null, flag_leave_date = null, leave_date_missing = false, flagged_at = null,
         decided_by = public.effective_actor_uuid(), decided_at = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
   where id = p.id;
  return jsonb_build_object('id', p.id, 'status', v_status);
end $fn$;

create or replace function public.placement_payout_recheck(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  p public.placement_payout%rowtype;
  l public.lead%rowtype;
  v_rule text; v_total numeric; v_company text;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_recheck: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_recheck: record not found' using errcode = '22023'; end if;
  if p.status <> 'needs_review' then
    raise exception 'placement_payout_recheck: only a Needs review record can be rechecked (this one is %)', p.status using errcode = '22023';
  end if;
  if public.placement_payout_has_payment(p.id) then
    raise exception 'placement_payout_recheck: a payment is recorded for this placement, so its amount can''t be re-read.' using errcode = '22023';
  end if;
  select * into l from public.lead where id = p.lead_id;
  if not found then raise exception 'placement_payout_recheck: the lead no longer exists' using errcode = '22023'; end if;

  v_rule  := public.placement_payout_rule(l.source, l.using_agent);
  v_total := public.placement_payout_rule_total(v_rule);
  v_company := case when v_rule = 'outside_fee' then
      case when l.source = 'other' then coalesce(nullif(btrim(l.source_other), ''), 'Other') else l.source end end;

  update public.placement_payout
     set source_snapshot = l.source, source_other_snapshot = l.source_other, using_agent_snapshot = l.using_agent,
         agent_payment_type_snapshot = l.agent_payment_type, agent_payment_amount_snapshot = l.agent_payment_amount,
         assigned_agent_snapshot = l.assigned_agent, outside_company_name = v_company,
         amount_rule = v_rule, total_amount = v_total,
         status = case when v_rule = 'needs_review' then 'needs_review' else 'active' end,
         rechecked_at = now(), rechecked_by = public.effective_actor_uuid(), updated_at = now()
   where id = p.id;

  if v_rule <> 'needs_review' then
    perform public.placement_payout_make_lines(p.id);
    perform public.placement_company_item_make(p.id);
  end if;
  return jsonb_build_object('id', p.id, 'amount_rule', v_rule, 'total_amount', v_total,
                            'status', case when v_rule = 'needs_review' then 'needs_review' else 'active' end);
end $fn$;

-- The manual "Paid" marker rule (Phase A rows, 0 today):
--   * a row with a recorded payment can never be moved (void the payment instead);
--   * a row marked Paid by hand ("paid outside the CRM") can't be paid again by
--     record_placement_payout, and leaving Paid needs a note (audit_log keeps
--     the before / after). Nothing reopens silently.
create or replace function public.placement_company_item_set_state(
  p_id uuid, p_state text, p_amount numeric default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare i public.placement_company_item%rowtype; v_amount numeric(10,2);
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_item_set_state: payout access required' using errcode = '42501';
  end if;
  if p_state is null or p_state not in ('needs_terms', 'requested', 'invoice_received', 'ready_to_pay', 'paid') then
    raise exception 'placement_company_item_set_state: unknown state %', p_state using errcode = '22023';
  end if;
  if p_amount is not null and p_amount < 0 then
    raise exception 'placement_company_item_set_state: amount cannot be negative' using errcode = '22023';
  end if;
  select * into i from public.placement_company_item where id = p_id for update;
  if not found then raise exception 'placement_company_item_set_state: row not found' using errcode = '22023'; end if;
  if i.check_register_id is not null or i.contractor_payment_id is not null then
    raise exception 'placement_company_item_set_state: a payment is recorded for this row. Void it on the Check Register to change the row.' using errcode = '22023';
  end if;
  if i.state = 'paid' and p_state <> 'paid' and nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'placement_company_item_set_state: this row was marked paid outside the CRM. A note saying why is required to reopen it.' using errcode = '22023';
  end if;
  v_amount := coalesce(round(p_amount, 2), i.amount);
  if p_state in ('ready_to_pay', 'paid') and v_amount is null then
    raise exception 'placement_company_item_set_state: enter the amount before moving to %', p_state using errcode = '22023';
  end if;
  update public.placement_company_item
     set state = p_state, amount = v_amount,
         state_changed_at = case when p_state is distinct from i.state then now() else i.state_changed_at end,
         requested_at = case when p_state = 'requested' and i.requested_at is null then now() else i.requested_at end,
         invoice_received_at = case when p_state = 'invoice_received' and i.invoice_received_at is null then now() else i.invoice_received_at end,
         paid_on = case when p_state = 'paid' then coalesce(i.paid_on, public.placement_payout_today()) else null end,
         paid_by = case when p_state = 'paid' then public.effective_actor_uuid() else null end,
         note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), i.note),
         updated_at = now()
   where id = i.id;
  return jsonb_build_object('id', i.id, 'state', p_state, 'amount', v_amount);
end $fn$;

-- ── 8. what can be paid right now, and why not ───────────────────────────────
-- Read-only mirror of the flag rules in placement_payout_evaluate(): the reason
-- evaluate WOULD flag the payout for, or null. Used so a dry run (which writes
-- nothing) refuses exactly what a real run would.
create or replace function public.placement_payout_pending_flag(p_payout_id uuid)
returns text language plpgsql stable security definer set search_path = public as $fn$
declare
  p public.placement_payout%rowtype;
  r public.resident%rowtype;
  v_reason text; v_key text;
begin
  select * into p from public.placement_payout where id = p_payout_id;
  if not found then return null; end if;
  select * into r from public.resident where id = p.resident_id;
  if not found then return null; end if;
  if r.move_in_date is null then
    v_reason := 'move_in_removed'; v_key := 'move_in_removed';
  elsif r.move_in_date < public.placement_payout_cutoff() then
    v_reason := 'move_in_before_cutoff'; v_key := 'move_in_before_cutoff:' || r.move_in_date;
  elsif r.status in ('discharged', 'deceased') then
    if r.discharge_date is null then
      v_reason := 'left_date_missing'; v_key := 'left_date_missing:' || r.move_in_date;
    elsif r.discharge_date < r.move_in_date + public.placement_payout_hold_days() then
      v_reason := 'left_before_day_8'; v_key := 'left:' || r.discharge_date || ':' || r.move_in_date;
    end if;
  end if;
  if v_reason is not null and v_key is distinct from p.restored_flag_key then return v_reason; end if;
  return null;
end $fn$;
revoke all on function public.placement_payout_pending_flag(uuid) from public, anon, authenticated;

create or replace function public.placement_payment_blocker(p_kind text, p_id uuid)
returns text language plpgsql stable security definer set search_path = public as $fn$
declare
  p public.placement_payout%rowtype;
  l public.placement_payout_line%rowtype;
  i public.placement_company_item%rowtype;
  r public.resident%rowtype;
  v_ready date; v_flag text; v_vendor uuid;
begin
  if p_kind = 'line' then
    select * into l from public.placement_payout_line where id = p_id;
    if not found then return 'This line no longer exists.'; end if;
    select * into p from public.placement_payout where id = l.payout_id;
  elsif p_kind = 'company_item' then
    select * into i from public.placement_company_item where id = p_id;
    if not found then return 'This row no longer exists.'; end if;
    select * into p from public.placement_payout where id = i.payout_id;
  else
    return 'Unknown payment kind.';
  end if;
  if not found then return 'This placement record no longer exists.'; end if;
  if p.status = 'cancelled' then return 'This placement was cancelled.'; end if;
  if p.status = 'cancel_review' then return 'This placement is flagged and waiting for a decision (Cancelled - needs your confirmation).'; end if;
  if p.status <> 'active' or p.amount_rule = 'needs_review' or p.total_amount is null then
    return 'This placement needs review before it can be paid.';
  end if;
  if p.move_in_date is null then return 'This placement has no move-in date.'; end if;
  select * into r from public.resident where id = p.resident_id;
  if not found then return 'The resident record is missing.'; end if;
  if r.move_in_date is distinct from p.move_in_date then
    return 'The resident''s move-in date changed since this record was made. Reload the page.';
  end if;
  v_ready := p.move_in_date + public.placement_payout_hold_days();
  if public.placement_payout_today() < v_ready then
    return format('Not ready yet: payable from %s (8 days after move-in).', to_char(v_ready, 'Mon FMDD, YYYY'));
  end if;
  v_flag := public.placement_payout_pending_flag(p.id);
  if v_flag is not null then
    return 'This placement would be flagged (' || v_flag || '), so it can''t be paid.';
  end if;
  if p_kind = 'line' then
    if l.check_register_id is not null or l.contractor_payment_id is not null then return 'Already paid: a payment is recorded for this line.'; end if;
    if public.placement_payee_vendor_id(l.payee) is null then return 'No vendor is set up for ' || l.payee || '.'; end if;
  else
    if i.check_register_id is not null or i.contractor_payment_id is not null then return 'Already paid: a payment is recorded for this row.'; end if;
    if i.state = 'paid' then return 'Already marked paid outside the CRM, so it can''t be paid again here.'; end if;
    if i.state <> 'ready_to_pay' then return 'Move this row to Ready to pay first.'; end if;
    if i.amount is null or i.amount <= 0 then return 'Enter the amount first.'; end if;
    select t.vendor_id into v_vendor from public.placement_company_terms t where t.company_key = lower(btrim(i.company_name));
    if v_vendor is null then return 'Choose the vendor for ' || i.company_name || ' first.'; end if;
  end if;
  return null;
end $fn$;
revoke all on function public.placement_payment_blocker(text, uuid) from public, anon, authenticated;

-- ── 9. the payment ───────────────────────────────────────────────────────────
-- p_kind 'line' (Mike Her / Jose Aranda) or 'company_item' (outside company).
-- The amount, payee and vendor come from the Phase A row; the caller supplies
-- only WHEN, HOW and FROM WHERE. p_dry_run defaults to TRUE.
create or replace function public.record_placement_payout(
  p_kind text, p_id uuid, p_llc_id text, p_pay_date date, p_method text,
  p_reference text default null, p_bank_account_id uuid default null,
  p_notes text default null, p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  v_pid uuid;
  v_pay public.placement_payout%rowtype;
  v_line public.placement_payout_line%rowtype;
  v_item public.placement_company_item%rowtype;
  v_vendor public.vendor%rowtype;
  v_bank public.bank_account%rowtype;
  v_blocker text; v_payee text; v_vendor_id uuid; v_mech text; v_amount numeric(10,2);
  v_cat_code text; v_cat_id uuid; v_cat_name text; v_check_type text;
  v_llc_name text; v_vendor_nm text; v_ref text; v_memo text; v_actor text;
  v_cr_id uuid; v_cp_id uuid; v_warnings jsonb := '[]'::jsonb; v_info jsonb := '[]'::jsonb;
  v_home_fid uuid; v_home_name text; v_home_no text; v_home_llc text; v_home_llc_name text;
  v_home_label text; v_payer_differs boolean := false; v_cp_facility uuid;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to record placement payouts' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('line', 'company_item') or p_id is null then
    return jsonb_build_object('ok', false, 'error', 'Choose a payout line or an outside-company row to pay.');
  end if;
  if p_pay_date is null then return jsonb_build_object('ok', false, 'error', 'Enter the payment date.'); end if;
  if p_method is null or p_method not in ('check', 'ach', 'zelle') then
    return jsonb_build_object('ok', false, 'error', 'Payment method must be check, ACH or Zelle.');
  end if;
  if nullif(btrim(coalesce(p_llc_id, '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Choose the company the payment comes from.');
  end if;

  -- Lock the placement, then the row being paid (a second caller waits here and
  -- then sees the first one's link).
  if p_kind = 'line' then
    select payout_id into v_pid from public.placement_payout_line where id = p_id;
  else
    select payout_id into v_pid from public.placement_company_item where id = p_id;
  end if;
  if v_pid is null then return jsonb_build_object('ok', false, 'error', 'That row no longer exists. Reload the page.'); end if;
  select * into v_pay from public.placement_payout where id = v_pid for update;
  if p_kind = 'line' then
    select * into v_line from public.placement_payout_line where id = p_id for update;
  else
    select * into v_item from public.placement_company_item where id = p_id for update;
  end if;

  -- A real run refreshes the flags first (it may write); a dry run only reads.
  if not p_dry_run then
    perform public.placement_payout_evaluate(v_pid);
  end if;
  v_blocker := public.placement_payment_blocker(p_kind, p_id);
  if v_blocker is not null then return jsonb_build_object('ok', false, 'error', v_blocker); end if;

  -- ── payee, amount, mechanism: all from the row ──
  if p_kind = 'line' then
    v_payee := v_line.payee; v_amount := v_line.amount;
    v_vendor_id := public.placement_payee_vendor_id(v_line.payee);
    v_mech := public.placement_payee_mechanism(v_line.payee);
    if p_llc_id <> public.placement_pay_llc() then
      return jsonb_build_object('ok', false, 'error', format('%s is paid from %s (Sacramento Senior Placement LLC).', v_payee, public.placement_pay_llc()));
    end if;
    if v_mech = 'contractor' and p_method <> 'ach' then
      return jsonb_build_object('ok', false, 'error', format('%s is paid by ACH.', v_payee));
    end if;
    v_cat_code := case when v_mech = 'owner_draw' then '920' else '320' end;
    v_check_type := case when v_mech = 'owner_draw' then 'payment' else 'contractor' end;
  else
    v_payee := v_item.company_name; v_amount := v_item.amount;
    select t.vendor_id into v_vendor_id from public.placement_company_terms t where t.company_key = lower(btrim(v_item.company_name));
    v_mech := 'contractor'; v_cat_code := '430'; v_check_type := 'contractor';
  end if;

  select * into v_vendor from public.vendor where id = v_vendor_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'That vendor no longer exists.'); end if;
  if coalesce(v_vendor.is_active, true) is false or coalesce(v_vendor.active, true) is false then
    return jsonb_build_object('ok', false, 'error', 'That vendor is inactive.');
  end if;
  v_vendor_nm := coalesce(nullif(btrim(v_vendor.display_name), ''), v_vendor.name);
  if p_kind = 'line' and lower(btrim(v_vendor.name)) <> lower(btrim(v_payee)) and lower(btrim(coalesce(v_vendor.display_name, ''))) <> lower(btrim(v_payee)) then
    return jsonb_build_object('ok', false, 'error', format('The vendor record for %s does not carry that name, so nothing was paid.', v_payee));
  end if;

  select l.name into v_llc_name from public.llc l where l.llc_id = p_llc_id;
  if v_llc_name is null then return jsonb_build_object('ok', false, 'error', 'That company does not exist.'); end if;

  -- ── outside companies: the home the resident moved into decides the cost home
  --    and the expected paying company. A different payer WARNS, never blocks.
  --    Mike / Jose payments are not tied to a home (facility_id stays NULL). ──
  if p_kind = 'company_item' then
    select h.facility_id, h.facility_name, h.home_number, h.facility_label, h.llc_id, h.llc_name
      into v_home_fid, v_home_name, v_home_no, v_home_label, v_home_llc, v_home_llc_name
      from public.placement_resident_home(v_pay.resident_id) h;
    v_cp_facility := v_home_fid;
    if v_home_fid is null then
      v_warnings := v_warnings || to_jsonb('No home was found for this resident (Assignment, Bed, Room, Facility), so the cost is not assigned to a home and there is no home company to compare with.'::text);
    elsif v_home_llc is distinct from p_llc_id then
      v_payer_differs := true;
      v_warnings := v_warnings || to_jsonb(format(
        'The resident moved into %s, which belongs to %s (%s), but this payment is from %s (%s). Check that this is intended.',
        v_home_label, coalesce(v_home_llc_name, v_home_llc), v_home_llc, v_llc_name, p_llc_id));
    end if;
  end if;

  select id into v_cat_id from public.expense_category where code = v_cat_code and coalesce(active, true) order by created_at limit 1;
  if v_cat_id is null then
    return jsonb_build_object('ok', false, 'error', format('Expense category %s is missing or inactive.', v_cat_code));
  end if;
  select name into v_cat_name from public.expense_category where id = v_cat_id;

  -- ── bank account: the PAYING company's, chosen or its only active one ──
  select * into v_bank from public.bank_account
   where id = coalesce(p_bank_account_id, public.payout_default_bank_account(p_llc_id));
  if not found then return jsonb_build_object('ok', false, 'error', 'Choose the bank account the payment leaves from.'); end if;
  if v_bank.llc_id is distinct from p_llc_id then
    return jsonb_build_object('ok', false, 'error', 'That bank account does not belong to this company.');
  end if;
  if coalesce(v_bank.active, true) is false then
    return jsonb_build_object('ok', false, 'error', 'That bank account is not active.');
  end if;

  -- ── reference ──
  v_ref := nullif(btrim(coalesce(p_reference, '')), '');
  if v_ref is null and p_method = 'check' then
    return jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  end if;
  perform pg_advisory_xact_lock(hashtext('placement_payout_check:' || v_bank.id::text || ':' || lower(coalesce(v_ref, '')))) where v_ref is not null;
  if p_method = 'check' and exists (
       select 1 from public.check_register cr
        where cr.bank_account_id = v_bank.id and btrim(cr.check_number) = v_ref and cr.status <> 'void') then
    return jsonb_build_object('ok', false, 'error', format(
      'Check number %s is already recorded on that bank account. Void the existing entry first, or use a different number.', v_ref));
  end if;

  -- ── warnings (never block) ──
  if v_mech = 'contractor' then
    v_warnings := v_warnings || public.vendor_1099_payment_warnings(v_vendor_id, p_pay_date, v_amount);
  else
    v_info := v_info || to_jsonb('Owner draw: recorded on the Check Register only. No 1099 payment is created.'::text);
  end if;

  if v_mech = 'owner_draw' then
    v_memo := 'OWNER DRAW - placement commission - not for 1099-NEC';
  elsif p_kind = 'line' then
    v_memo := format('Placement commission - %s - move-in %s', v_vendor_nm, to_char(v_pay.move_in_date, 'MM/DD/YYYY'));
  else
    v_memo := format('Placement referral fee - %s - move-in %s', v_vendor_nm, to_char(v_pay.move_in_date, 'MM/DD/YYYY'));
  end if;
  if nullif(btrim(coalesce(p_notes, '')), '') is not null then v_memo := v_memo || ' - ' || btrim(p_notes); end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'kind', p_kind, 'payee_name', v_vendor_nm,
      'amount', v_amount, 'mechanism', v_mech, 'llc_id', p_llc_id, 'llc_name', v_llc_name,
      'bank_account_id', v_bank.id, 'bank_name', v_bank.bank_name, 'bank_account_name', v_bank.account_name, 'bank_last_four', v_bank.last_four,
      'method', p_method, 'reference', v_ref, 'pay_date', p_pay_date, 'category_code', v_cat_code, 'category_name', v_cat_name,
      'check_type', v_check_type, 'memo', v_memo,
      'home', case when v_home_fid is null then null
                   else jsonb_build_object('facility_id', v_home_fid, 'name', v_home_name, 'home_number', v_home_no,
                                           'label', v_home_label, 'llc_id', v_home_llc, 'llc_name', v_home_llc_name) end,
      'payer_differs', v_payer_differs, 'facility_id', v_cp_facility,
      'writes', case when v_mech = 'owner_draw' then jsonb_build_array('check_register') else jsonb_build_array('check_register', 'contractor_payment') end,
      'warnings', v_warnings, 'info', v_info);
  end if;

  -- ── write ──
  if v_ref is null then
    v_ref := 'NOREF-' || left(replace(gen_random_uuid()::text, '-', ''), 8);
    v_warnings := v_warnings || to_jsonb('No reference given - recorded as a placeholder.'::text);
  end if;
  select coalesce(nullif(btrim(up.display_name), ''), up.email) into v_actor from public.user_profile up where up.id = auth.uid();

  insert into public.check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, status, method, check_type, created_by_user_id)
  values
    (v_ref, v_bank.id, p_llc_id, v_vendor_id, v_cat_id, v_amount, p_pay_date,
     v_memo, 'outstanding', public.payments_ui_register_method(p_method), v_check_type, public.effective_actor_uuid())
  returning id into v_cr_id;

  perform set_config('app.placement_payout_link', 'on', true);
  if v_mech = 'contractor' then
    insert into public.contractor_payment
      (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
       method, reference, bank_account_id, gross, adjustments_total, loan_deduction, net_amount,
       payment_type, taxable_1099, check_register_id, status, source, notes, entered_by)
    values
      (v_vendor.staff_id, v_vendor_id, p_llc_id, v_cp_facility, v_pay.move_in_date, v_pay.move_in_date, p_pay_date,
       p_method, v_ref, v_bank.id, v_amount, 0, 0, v_amount,
       'placement_commission', true, v_cr_id, 'recorded', 'payments_ui', v_memo, coalesce(v_actor, 'placement payouts'))
    returning id into v_cp_id;
  end if;

  insert into public.placement_payout_payment
    (kind, payout_id, line_id, company_item_id, payee, vendor_id, mechanism, llc_id, bank_account_id, amount,
     pay_date, method, reference, check_register_id, contractor_payment_id, recorded_by)
  values
    (p_kind, v_pid, case when p_kind = 'line' then p_id end, case when p_kind = 'company_item' then p_id end,
     v_payee, v_vendor_id, v_mech, p_llc_id, v_bank.id, v_amount,
     p_pay_date, p_method, v_ref, v_cr_id, v_cp_id, public.effective_actor_uuid());

  if p_kind = 'line' then
    update public.placement_payout_line set check_register_id = v_cr_id, contractor_payment_id = v_cp_id where id = p_id;
  else
    update public.placement_company_item
       set check_register_id = v_cr_id, contractor_payment_id = v_cp_id, state = 'paid',
           paid_on = p_pay_date, paid_by = public.effective_actor_uuid(), state_changed_at = now(), updated_at = now()
     where id = p_id;
  end if;
  perform set_config('app.placement_payout_link', 'off', true);

  return jsonb_build_object('ok', true, 'dry_run', false, 'kind', p_kind, 'payee_name', v_vendor_nm, 'amount', v_amount,
    'mechanism', v_mech, 'check_register_id', v_cr_id, 'contractor_payment_id', v_cp_id, 'reference', v_ref,
    'facility_id', v_cp_facility, 'warnings', v_warnings, 'info', v_info);
end $fn$;

-- ── 10. what the page needs ──────────────────────────────────────────────────
create or replace function public.placement_payout_payments_info()
returns jsonb language sql stable security definer set search_path = public as $fn$
  select jsonb_build_object(
    'pay_llc', public.placement_pay_llc(),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'payout_id', l.payout_id, 'line_id', l.id, 'payee', l.payee, 'amount', l.amount,
        'mechanism', public.placement_payee_mechanism(l.payee),
        'check_register_id', l.check_register_id, 'contractor_payment_id', l.contractor_payment_id,
        'blocker', public.placement_payment_blocker('line', l.id),
        'payment', (select jsonb_build_object('check_number', cr.check_number, 'pay_date', cr.check_date, 'method', cr.method,
                                              'status', cr.status, 'llc_id', cr.llc_id, 'bank_last_four', ba.last_four)
                      from public.check_register cr left join public.bank_account ba on ba.id = cr.bank_account_id
                     where cr.id = l.check_register_id))
        order by l.payout_id, l.payee)
      from public.placement_payout_line l), '[]'::jsonb),
    'company_items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'payout_id', i.payout_id, 'item_id', i.id, 'company_name', i.company_name, 'amount', i.amount, 'state', i.state,
        'vendor_id', t.vendor_id, 'vendor_name', coalesce(nullif(btrim(v.display_name), ''), v.name),
        'home', (select jsonb_build_object('facility_id', h.facility_id, 'name', h.facility_name, 'home_number', h.home_number,
                                           'label', h.facility_label,
                                           'llc_id', h.llc_id, 'llc_name', h.llc_name)
                   from public.placement_resident_home(i.resident_id) h),
        'check_register_id', i.check_register_id, 'contractor_payment_id', i.contractor_payment_id,
        'blocker', public.placement_payment_blocker('company_item', i.id),
        'payment', (select jsonb_build_object('check_number', cr.check_number, 'pay_date', cr.check_date, 'method', cr.method,
                                              'status', cr.status, 'llc_id', cr.llc_id, 'bank_last_four', ba.last_four)
                      from public.check_register cr left join public.bank_account ba on ba.id = cr.bank_account_id
                     where cr.id = i.check_register_id))
        order by i.payout_id)
      from public.placement_company_item i
      left join public.placement_company_terms t on t.company_key = lower(btrim(i.company_name))
      left join public.vendor v on v.id = t.vendor_id), '[]'::jsonb),
    'payout_has_payment', coalesce((
      select jsonb_agg(p.id) from public.placement_payout p where public.placement_payout_has_payment(p.id)), '[]'::jsonb)
  )
$fn$;
revoke all on function public.placement_payout_payments_info() from public, anon, authenticated;

create or replace function public.placement_payout_overview()
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_overview: payout access required' using errcode = '42501';
  end if;
  v := public.placement_payout_overview_at(null);
  return v || jsonb_build_object('payments', public.placement_payout_payments_info());
end $fn$;

create or replace function public.placement_payout_pay_options()
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_pay_options: payout access required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'pay_llc', public.placement_pay_llc(),
    'llcs', coalesce((select jsonb_agg(jsonb_build_object('llc_id', l.llc_id, 'name', l.name) order by l.name)
                        from public.llc l where l.status is distinct from 'inactive'), '[]'::jsonb),
    'banks', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'llc_id', b.llc_id, 'account_name', b.account_name,
                                                           'bank_name', b.bank_name, 'last_four', b.last_four)
                                        order by b.llc_id, b.bank_name, b.last_four)
                         from public.bank_account b where coalesce(b.active, true)), '[]'::jsonb));
end $fn$;

-- ── 11. vendors for outside companies (names only, never tax data) ───────────
create or replace function public.placement_vendor_search(p_query text, p_limit integer default 15)
returns jsonb language plpgsql stable security definer set search_path = public as $fn$
declare v_q text := btrim(coalesce(p_query, ''));
begin
  if not public.can_run_payout() then
    raise exception 'placement_vendor_search: payout access required' using errcode = '42501';
  end if;
  if length(v_q) < 2 then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(x) from (
      select jsonb_build_object(
               'id', v.id, 'name', coalesce(nullif(btrim(v.display_name), ''), v.name), 'payee_type', v.payee_type,
               'has_w9', (coalesce(v.w9_on_file, false) or nullif(btrim(coalesce(v.w9_url, '')), '') is not null)) as x
        from public.vendor v
       where coalesce(v.is_active, true) and coalesce(v.active, true)
         and (v.name ilike '%' || v_q || '%' or coalesce(v.display_name, '') ilike '%' || v_q || '%')
       order by coalesce(nullif(btrim(v.display_name), ''), v.name)
       limit greatest(1, least(coalesce(p_limit, 15), 30))) s), '[]'::jsonb);
end $fn$;

create or replace function public.placement_company_vendor_set(p_company text, p_vendor_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v_key text := lower(btrim(coalesce(p_company, '')));
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_vendor_set: payout access required' using errcode = '42501';
  end if;
  if v_key = '' then raise exception 'placement_company_vendor_set: company name required' using errcode = '22023'; end if;
  if not exists (select 1 from public.vendor v where v.id = p_vendor_id and coalesce(v.is_active, true) and coalesce(v.active, true)) then
    raise exception 'placement_company_vendor_set: that vendor does not exist or is inactive' using errcode = '22023';
  end if;
  insert into public.placement_company_terms (company_key, company_name, vendor_id, updated_by)
  values (v_key, btrim(p_company), p_vendor_id, public.effective_actor_uuid())
  on conflict (company_key) do update
    set vendor_id = excluded.vendor_id, updated_by = excluded.updated_by, updated_at = now();
  return jsonb_build_object('company', btrim(p_company), 'vendor_id', p_vendor_id);
end $fn$;

-- Creates a vendor from a NAME only (no tax ID, W-9, address, or 1099 type;
-- those are entered on /vendors). Refuses a name an active vendor already has.
create or replace function public.placement_company_vendor_create(p_company text, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare v_name text := btrim(coalesce(p_name, '')); v_id uuid; v_existing uuid;
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_vendor_create: payout access required' using errcode = '42501';
  end if;
  if length(v_name) < 2 or length(v_name) > 120 then
    raise exception 'placement_company_vendor_create: enter the vendor name (2 to 120 characters)' using errcode = '22023';
  end if;
  select v.id into v_existing from public.vendor v
   where coalesce(v.is_active, true) and coalesce(v.active, true)
     and (lower(btrim(v.name)) = lower(v_name) or lower(btrim(coalesce(v.display_name, ''))) = lower(v_name)) limit 1;
  if v_existing is not null then
    raise exception 'placement_company_vendor_create: a vendor with that name already exists. Pick it from the list instead.' using errcode = '22023';
  end if;
  insert into public.vendor (name, display_name, created_by_user_id)
  values (v_name, v_name, public.effective_actor_uuid())
  returning id into v_id;
  perform public.placement_company_vendor_set(p_company, v_id);
  return jsonb_build_object('vendor_id', v_id, 'name', v_name, 'company', btrim(p_company));
end $fn$;

-- ── 12. who can call what ────────────────────────────────────────────────────
revoke all on function public.placement_payout_confirm_cancelled(uuid, text)  from public, anon;
revoke all on function public.placement_payout_restore(uuid, text)            from public, anon;
revoke all on function public.placement_payout_recheck(uuid)                  from public, anon;
revoke all on function public.placement_company_item_set_state(uuid, text, numeric, text) from public, anon;
revoke all on function public.placement_payout_overview()                     from public, anon;
revoke all on function public.record_placement_payout(text, uuid, text, date, text, text, uuid, text, boolean) from public, anon;
revoke all on function public.placement_payout_pay_options()                  from public, anon;
revoke all on function public.placement_vendor_search(text, integer)          from public, anon;
revoke all on function public.placement_company_vendor_set(text, uuid)        from public, anon;
revoke all on function public.placement_company_vendor_create(text, text)     from public, anon;
revoke all on function public.placement_pay_llc()                             from public, anon;
revoke all on function public.placement_payee_vendor_id(text)                 from public, anon;
revoke all on function public.placement_payee_mechanism(text)                 from public, anon;

grant execute on function public.placement_payout_confirm_cancelled(uuid, text) to authenticated;
grant execute on function public.placement_payout_restore(uuid, text)           to authenticated;
grant execute on function public.placement_payout_recheck(uuid)                 to authenticated;
grant execute on function public.placement_company_item_set_state(uuid, text, numeric, text) to authenticated;
grant execute on function public.placement_payout_overview()                    to authenticated;
grant execute on function public.record_placement_payout(text, uuid, text, date, text, text, uuid, text, boolean) to authenticated;
grant execute on function public.placement_payout_pay_options()                 to authenticated;
grant execute on function public.placement_vendor_search(text, integer)         to authenticated;
grant execute on function public.placement_company_vendor_set(text, uuid)       to authenticated;
grant execute on function public.placement_company_vendor_create(text, text)    to authenticated;

notify pgrst, 'reload schema';

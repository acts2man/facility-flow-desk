-- TKT-01057: refund a resident's cash on account, tied to the resident.
--
-- Before this, a refund was only a free-standing check_register row (check_type 'refund'); the resident's held
-- payments (accounting_payment with invoice_id null) were never reduced, so the "cash on account" figure stayed
-- wrong and would later be drawn onto a new invoice by apply_held_cash_to_invoice().
--
-- What this adds:
--   * resident_cash_refund / resident_cash_refund_part: the link between one refund check and the held payments it
--     used. RLS on; finance seats (has_finance_access(), the check_register gate) may read; nobody writes directly.
--   * refund_cash_on_account(...): one SECURITY DEFINER entry point. Dry run by default. Takes the held payments
--     oldest first (the same pool and order as apply_held_cash_to_invoice), refuses more than the held total,
--     marks the refunded portion status 'reversed' (the state every held-cash reader already skips), splits a
--     partly used payment the same way apply_held_cash_to_invoice does (the ORIGINAL row keeps its deposit link and
--     carries the refunded part; a NEW row carries what stays on account), writes one check_register 'refund' row
--     (category 970, payee = the resident in memo and allocation, never a vendor, so the 1099 flag cannot fire),
--     and one billing_audit_log row.
--   * Voiding that refund check puts the refunded portion back on account (status back to what it was).
--   * can_refund_cash_on_account(): yes/no for the screen, same gate.
--
-- Not changed: the billing engine (apply_held_cash_to_invoice and every invoice generator), statements, deposits,
-- collections, policies on existing tables. No row is touched by the migration itself.

create table if not exists public.resident_cash_refund (
  id                 uuid primary key default gen_random_uuid(),
  resident_id        uuid not null references public.resident(id),
  check_register_id  uuid not null unique references public.check_register(id),
  llc_id             text not null,
  amount             numeric(12,2) not null check (amount > 0),
  note               text check (note is null or char_length(note) <= 500),
  created_by         uuid,
  created_at         timestamptz not null default now(),
  voided_at          timestamptz
);

create table if not exists public.resident_cash_refund_part (
  id                   uuid primary key default gen_random_uuid(),
  refund_id            uuid not null references public.resident_cash_refund(id),
  payment_id           uuid not null references public.accounting_payment(id),
  leftover_payment_id  uuid references public.accounting_payment(id),
  amount               numeric(12,2) not null check (amount > 0),
  prior_status         text not null,
  restored_at          timestamptz
);

create index if not exists resident_cash_refund_resident_idx on public.resident_cash_refund(resident_id);
create index if not exists resident_cash_refund_part_refund_idx on public.resident_cash_refund_part(refund_id);
create index if not exists resident_cash_refund_part_payment_idx on public.resident_cash_refund_part(payment_id);

alter table public.resident_cash_refund enable row level security;
alter table public.resident_cash_refund_part enable row level security;

revoke all on public.resident_cash_refund from public, anon, authenticated;
revoke all on public.resident_cash_refund_part from public, anon, authenticated;
grant select on public.resident_cash_refund to authenticated;
grant select on public.resident_cash_refund_part to authenticated;
grant all on public.resident_cash_refund to service_role;
grant all on public.resident_cash_refund_part to service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'resident_cash_refund'
                    and policyname = 'resident_cash_refund_select_finance') then
    create policy resident_cash_refund_select_finance on public.resident_cash_refund
      for select to authenticated using ((select public.has_finance_access()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'resident_cash_refund_part'
                    and policyname = 'resident_cash_refund_part_select_finance') then
    create policy resident_cash_refund_part_select_finance on public.resident_cash_refund_part
      for select to authenticated using ((select public.has_finance_access()));
  end if;
end $$;

-- Yes/no for the screen: may this login refund cash on account? Same gate as the function below.
create or replace function public.can_refund_cash_on_account()
returns boolean
language sql
stable
security definer
set search_path = public
as $$ select public.has_finance_access(); $$;

revoke all on function public.can_refund_cash_on_account() from public, anon;
grant execute on function public.can_refund_cash_on_account() to authenticated, service_role;

create or replace function public.refund_cash_on_account(
  p_resident_id     uuid,
  p_llc_id          text,
  p_amount          numeric,
  p_bank_account_id uuid,
  p_check_number    text,
  p_check_date      date,
  p_method          text,
  p_note            text default null,
  p_dry_run         boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_amount     numeric;
  v_res        record;
  v_name       text;
  v_bank       record;
  v_cat        uuid;
  v_pool       numeric := 0;
  v_left       numeric;
  v_take       numeric;
  v_amt        numeric;
  v_facility   uuid;
  v_check_id   uuid;
  v_refund_id  uuid;
  v_leftover   uuid;
  v_memo       text;
  v_note       text := nullif(btrim(coalesce(p_note, '')), '');
  v_check_no   text := nullif(btrim(coalesce(p_check_number, '')), '');
  v_date       date := coalesce(p_check_date, (now() at time zone 'America/Los_Angeles')::date);
  v_parts      jsonb := '[]'::jsonb;
  hp           public.accounting_payment%rowtype;
begin
  if not public.has_finance_access() then
    raise exception 'Only finance seats can refund cash on account.' using errcode = '42501';
  end if;

  v_amount := round(coalesce(p_amount, 0), 2);
  if v_amount <= 0 or v_amount <> coalesce(p_amount, 0) then
    raise exception 'Enter a refund amount above $0.00 with at most two decimals.' using errcode = '22023';
  end if;
  if v_check_no is null then
    raise exception 'Enter the check or reference number.' using errcode = '22023';
  end if;
  if coalesce(p_method, '') not in ('live_check', 'check', 'ach', 'zelle') then
    raise exception 'Choose how the refund was paid (check, ACH or Zelle).' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note can be at most 500 characters.' using errcode = '22023';
  end if;
  if v_date > v_today + 31 then
    raise exception 'The refund date is too far in the future.' using errcode = '22023';
  end if;

  select r.id, r.first_name, r.last_name, r.assigned_facility_id into v_res
    from public.resident r where r.id = p_resident_id;
  if not found then
    raise exception 'Resident not found.' using errcode = '22023';
  end if;
  v_name := nullif(btrim(concat_ws(' ', v_res.first_name, v_res.last_name)), '');

  select b.id, b.llc_id, b.active into v_bank from public.bank_account b where b.id = p_bank_account_id;
  if not found or v_bank.llc_id is distinct from p_llc_id then
    raise exception 'Choose a bank account that belongs to the company paying the refund.' using errcode = '22023';
  end if;
  if v_bank.active is false then
    raise exception 'That bank account is inactive.' using errcode = '22023';
  end if;

  if exists (select 1 from public.check_register c
              where c.bank_account_id = p_bank_account_id
                and btrim(c.check_number) = v_check_no
                and coalesce(c.status, '') not in ('void', 'voided')) then
    raise exception 'Check #% is already recorded on that bank account.', v_check_no using errcode = '23505';
  end if;

  select id into v_cat from public.expense_category where btrim(code::text) = '970' order by created_at limit 1;

  -- The resident's held cash for this company: the same pool and order apply_held_cash_to_invoice() draws from.
  -- Locked so a concurrent apply or refund cannot use the same dollars.
  select coalesce(sum(abs(p.amount)), 0) into v_pool
    from public.accounting_payment p
   where p.resident_id = p_resident_id
     and p.invoice_id is null
     and p.applied_to_invoice_id is null
     and coalesce(p.is_soft_deleted, false) = false
     and coalesce(p.status, '') <> 'reversed'
     and coalesce(p.payment_kind, 'care') = 'care'
     and (p.llc_id is null or p.llc_id = p_llc_id)
     and abs(coalesce(p.amount, 0)) > 0;

  if v_amount > v_pool then
    raise exception 'A refund of $% is more than the $% of cash on account for this company. Nothing was recorded.',
      to_char(v_amount, 'FM999999990.00'), to_char(v_pool, 'FM999999990.00') using errcode = '22023';
  end if;

  v_memo := 'Refund to ' || coalesce(v_name, 'resident') || ' — cash on account refund'
            || case when v_note is not null then ' — ' || v_note else '' end;

  if not p_dry_run then
    insert into public.check_register (
      check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date, memo, status,
      check_type, method, allocations, created_by_user_id
    ) values (
      v_check_no, p_bank_account_id, p_llc_id, null, v_cat, v_amount, v_date, v_memo, 'outstanding',
      'refund', p_method, '[]'::jsonb, auth.uid()
    ) returning id into v_check_id;

    insert into public.resident_cash_refund (resident_id, check_register_id, llc_id, amount, note, created_by)
    values (p_resident_id, v_check_id, p_llc_id, v_amount, v_note, public.effective_actor_uuid(auth.uid()))
    returning id into v_refund_id;
  end if;

  v_left := v_amount;
  for hp in
    select p.* from public.accounting_payment p
     where p.resident_id = p_resident_id
       and p.invoice_id is null
       and p.applied_to_invoice_id is null
       and coalesce(p.is_soft_deleted, false) = false
       and coalesce(p.status, '') <> 'reversed'
       and coalesce(p.payment_kind, 'care') = 'care'
       and (p.llc_id is null or p.llc_id = p_llc_id)
       and abs(coalesce(p.amount, 0)) > 0
     order by p.payment_date asc, p.created_at asc nulls first, p.id asc
     for update
  loop
    exit when v_left <= 0;
    v_amt  := abs(coalesce(hp.amount, 0));
    v_take := least(v_amt, v_left);
    v_leftover := null;
    v_facility := coalesce(v_facility, hp.facility_id);

    if not p_dry_run then
      update public.accounting_payment
         set status = 'reversed',
             amount = v_take,
             notes  = case when coalesce(hp.notes, '') <> '' then hp.notes || ' ' else '' end
                      || format('Refunded $%s to the resident by %s #%s on %s.',
                                to_char(v_take, 'FM999999990.00'), p_method, v_check_no, to_char(v_date, 'YYYY-MM-DD'))
       where id = hp.id;

      if v_amt > v_take then
        -- What stays on account. Attribution copied; the deposit link (bank_transaction_id / check_group_id /
        -- transaction_id) stays on the original row, as in apply_held_cash_to_invoice().
        insert into public.accounting_payment (
          invoice_id, applied_to_invoice_id, status, resident_id, amount, payment_date,
          method, reference_number, notes, posted_by_email,
          customer_id, payer_alias_id, llc_id, facility_id
        ) values (
          null, null, coalesce(hp.status, 'completed'), hp.resident_id, v_amt - v_take, hp.payment_date,
          hp.method, hp.reference_number,
          format('Remainder after a $%s refund — $%s held as cash on account.',
                 to_char(v_take, 'FM999999990.00'), to_char(v_amt - v_take, 'FM999999990.00')),
          'system:cash-refund',
          hp.customer_id, hp.payer_alias_id, hp.llc_id, hp.facility_id
        ) returning id into v_leftover;
      end if;

      insert into public.resident_cash_refund_part (refund_id, payment_id, leftover_payment_id, amount, prior_status)
      values (v_refund_id, hp.id, v_leftover, v_take, coalesce(hp.status, 'completed'));
    end if;

    v_parts := v_parts || jsonb_build_object('payment_id', hp.id, 'payment_date', hp.payment_date,
                                             'held', v_amt, 'refunded', v_take, 'split', v_amt > v_take);
    v_left := round(v_left - v_take, 2);
  end loop;

  if v_left > 0 then
    -- Another save used some of this cash between the total and the lock. Undo everything.
    raise exception 'The cash on account changed while saving. Nothing was recorded; please try again.'
      using errcode = '40001';
  end if;

  v_facility := coalesce(v_facility, v_res.assigned_facility_id);

  if not p_dry_run then
    update public.check_register
       set allocations = jsonb_build_array(jsonb_build_object(
             'facility_id', v_facility, 'expense_category_id', v_cat, 'resident_id', p_resident_id,
             'staff_id', null, 'amount', v_amount, 'notes', 'Cash on account refund'))
     where id = v_check_id;

    insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by,
                                          performed_by_id, performed_at)
    values (p_resident_id::text, 'Payment', v_refund_id::text, 'cash_refunded',
            format('Refunded $%s of cash on account by %s #%s (%s payment(s) used). Cash on account now $%s.',
                   to_char(v_amount, 'FM999999990.00'), p_method, v_check_no, jsonb_array_length(v_parts),
                   to_char(v_pool - v_amount, 'FM999999990.00')),
            coalesce((select email from public.user_profile where id = auth.uid()), 'system'),
            public.effective_actor_uuid(auth.uid()), now());
  end if;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'refund_id', v_refund_id,
    'check_register_id', v_check_id,
    'resident', v_name,
    'amount', v_amount,
    'held_before', v_pool,
    'held_after', v_pool - v_amount,
    'payments', v_parts,
    'memo', v_memo
  );
end;
$$;

revoke all on function public.refund_cash_on_account(uuid, text, numeric, uuid, text, date, text, text, boolean) from public, anon;
grant execute on function public.refund_cash_on_account(uuid, text, numeric, uuid, text, date, text, text, boolean)
  to authenticated, service_role;

-- Voiding the refund check puts the refunded money back on account.
create or replace function public.tg_check_register_void_cash_refund()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund public.resident_cash_refund%rowtype;
  v_restored numeric := 0;
begin
  if coalesce(NEW.status, '') in ('void', 'voided') and coalesce(OLD.status, '') not in ('void', 'voided') then
    select * into v_refund from public.resident_cash_refund
     where check_register_id = NEW.id and voided_at is null for update;
    if found then
      update public.accounting_payment p
         set status = rp.prior_status,
             notes  = btrim(coalesce(p.notes, '') || ' ' ||
                      format('Refund check #%s voided; $%s back on account.', coalesce(NEW.check_number, '—'),
                             to_char(rp.amount, 'FM999999990.00')))
        from public.resident_cash_refund_part rp
       where rp.refund_id = v_refund.id
         and rp.restored_at is null
         and p.id = rp.payment_id
         and p.status = 'reversed';

      select coalesce(sum(amount), 0) into v_restored
        from public.resident_cash_refund_part where refund_id = v_refund.id and restored_at is null;

      update public.resident_cash_refund_part set restored_at = now()
       where refund_id = v_refund.id and restored_at is null;
      update public.resident_cash_refund set voided_at = now() where id = v_refund.id;

      insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by,
                                            performed_by_id, performed_at)
      values (v_refund.resident_id::text, 'Payment', v_refund.id::text, 'cash_refund_voided',
              format('Refund check #%s voided; $%s put back on account.', coalesce(NEW.check_number, '—'),
                     to_char(v_restored, 'FM999999990.00')),
              coalesce((select email from public.user_profile where id = auth.uid()), 'system'),
              public.effective_actor_uuid(auth.uid()), now());
    end if;
  end if;
  return NEW;
end;
$$;

revoke all on function public.tg_check_register_void_cash_refund() from public, anon;

drop trigger if exists trg_check_register_void_cash_refund on public.check_register;
create trigger trg_check_register_void_cash_refund
  after update of status on public.check_register
  for each row execute function public.tg_check_register_void_cash_refund();

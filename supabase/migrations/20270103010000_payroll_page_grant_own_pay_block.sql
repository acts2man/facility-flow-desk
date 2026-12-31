-- Full Payroll access for one named login, with that login's own pay blocked.
-- Owner decision 2026-12-30 (card choice "Rates shown, own pay blocked"): the accountant (Desiree Morales) sees every
-- Payroll page the payroll tier (office_manager) sees, rates included, but cannot record, edit, void or delete a
-- payment to herself. Backup accountants are NOT included: the grant is one row for one login.
--
-- * public.payroll_full_grant: one row per login that gets the whole Payroll section (RLS on, no policy, no client
--   grant; changes only by a migration). can_use_payout_page(page) also passes for an active login holding it, and
--   my_payout_pages() reports 'payroll' for it. payout_page_grant itself is unchanged.
-- * The functions behind the Payroll pages swap their one `public.can_run_payout()` test for
--   `public.can_use_payout_page('payroll')`, exactly like 20261231135500. Each body is otherwise the live body, read
--   at migration time; the block refuses to run unless every listed function has exactly one such test.
--   NOT widened (still can_run_payout() only): can_manage_ach_enrollment (ACH setup and bank edits), can_view_staff_pay
--   (staff pay-rate edits), create_extra_days_payout, approval_pay_rate_preview, revert_unbacked_paid_timecards,
--   can_manage_payroll_adjustments (creating or changing adjustments, the pay cycle), placement backfill and report,
--   facility lease gates, service_commitment_status, the nightly check_* jobs and payout_import_hold_reconcile.
-- * Additive permissive SELECT policies keyed on public.payroll_full_grant_holder() (the grant table itself, so they
--   widen nobody else), so the invoker read functions (preview, runs, warnings) see the same rows for her as for the
--   payroll tier. The ONE write: staff_payroll_adjustment UPDATE, which generate_disbursement_batch (invoker) needs to
--   mark the batch's adjustments applied; a trigger limits her to exactly that (applied false -> true with a batch id,
--   nothing else). Payments, voids and advances go through owner-rights functions and need no table write.
--   staff and timecard (busy tables) get their SELECT policy in the next two files, one per file.
-- * Own pay: public.payroll_self_payee lists the payee records that ARE the granted person (RLS on, no grant; seeded
--   with her vendor row); a vendor whose name, display name or legal name is her name counts too, so a new vendor
--   made under her name is caught. BEFORE triggers on contractor_payment, check_register and disbursement_entry
--   refuse (42501) a signed-in caller who inserts or deletes a payment to herself, or changes anything on one except
--   a bank match (cleared / matched fields), by any route. Moving one into or out of void is refused too. Jobs with no
--   signed-in user, and every other person (the office manager voiding her payment), pass. A vendor made under a
--   different name is NOT caught; that limit is stated in docs/CRM_MAP.md.

set local lock_timeout = '3s';

-- One row = that login gets the whole Payroll section (every page can_use_payout_page() guards). Changes only by a
-- migration: RLS on, no policy, no client grant.
create table if not exists public.payroll_full_grant (
  user_id    uuid primary key references public.user_profile(id) on delete cascade,
  granted_at timestamptz not null default now(),
  note       text
);
alter table public.payroll_full_grant enable row level security;
revoke all on table public.payroll_full_grant from public, anon, authenticated;

insert into public.payroll_full_grant (user_id, note)
select up.id, 'Owner decision 2026-12-30: full Payroll, rates shown, own pay blocked'
  from public.user_profile up
 where up.id = '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'
on conflict (user_id) do nothing;

-- Same as 20261231135500, plus: an active login with a payroll_full_grant row passes for every page, including the
-- new page key 'payroll' used by the Payroll functions below.
create or replace function public.can_use_payout_page(p_page text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.can_run_payout(), false)
      or exists (
        select 1
          from public.payout_page_grant g
          join public.user_profile up on up.id = g.user_id
         where g.user_id = auth.uid()
           and g.page = p_page
           and up.is_active is true
      )
      or exists (
        select 1
          from public.payroll_full_grant f
          join public.user_profile up on up.id = f.user_id
         where f.user_id = auth.uid()
           and up.is_active is true
      );
$$;
revoke all on function public.can_use_payout_page(text) from public, anon;
grant execute on function public.can_use_payout_page(text) to authenticated, service_role;

-- Screen hint: the side pages granted, plus 'payroll' for a full grant (which also implies the three side pages).
create or replace function public.my_payout_pages()
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with pages as (
    select g.page
      from public.payout_page_grant g
      join public.user_profile up on up.id = g.user_id
     where g.user_id = auth.uid()
       and up.is_active is true
    union
    select x.page
      from public.payroll_full_grant f
      join public.user_profile up on up.id = f.user_id
     cross join (values ('maintenance'), ('payroll'), ('placement'), ('transportation')) as x(page)
     where f.user_id = auth.uid()
       and up.is_active is true
  )
  select coalesce(array_agg(page order by page), '{}'::text[]) from pages;
$$;
revoke all on function public.my_payout_pages() from public, anon;
grant execute on function public.my_payout_pages() to authenticated, service_role;


-- Payee records that are a granted login's own pay.
create table if not exists public.payroll_self_payee (
  user_id   uuid not null references public.user_profile(id) on delete cascade,
  vendor_id uuid references public.vendor(id) on delete cascade,
  staff_id  uuid references public.staff(id) on delete cascade,
  note      text,
  check (vendor_id is not null or staff_id is not null)
);
create unique index if not exists payroll_self_payee_uniq
  on public.payroll_self_payee (user_id, coalesce(vendor_id, '00000000-0000-0000-0000-000000000000'::uuid),
                                coalesce(staff_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.payroll_self_payee enable row level security;
revoke all on table public.payroll_self_payee from public, anon, authenticated;

insert into public.payroll_self_payee (user_id, vendor_id, note)
select '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', v.id, 'Her own vendor record (1099 payouts)'
  from public.vendor v
 where v.id = '490cdb59-6e8e-437b-8ed6-353e7043023d'
   and exists (select 1 from public.user_profile up where up.id = '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0')
on conflict do nothing;

-- True for an active login holding a payroll_full_grant row. The new policies key on this, never on
-- can_use_payout_page(), so they open nothing for anyone else.
create or replace function public.payroll_full_grant_holder()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (
       select 1
         from public.payroll_full_grant f
         join public.user_profile up on up.id = f.user_id
        where f.user_id = auth.uid()
          and up.is_active is true
     );
$$;
revoke all on function public.payroll_full_grant_holder() from public, anon;
grant execute on function public.payroll_full_grant_holder() to authenticated, service_role;

-- Lower-case, single-spaced, trimmed name for comparing a vendor to a login.
create or replace function public.payroll_norm_name(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$ select nullif(btrim(regexp_replace(lower(coalesce(p, '')), '[\s\u00a0]+', ' ', 'g')), '') $$;
revoke all on function public.payroll_norm_name(text) from public, anon;
grant execute on function public.payroll_norm_name(text) to authenticated, service_role;

-- True when the signed-in caller (a login listed in payroll_self_payee) is the payee: by vendor, by staff, by the
-- staff linked to that vendor, or by a vendor whose name is the caller's own name.
create or replace function public.payroll_is_own_payee(p_staff_id uuid, p_vendor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.payroll_self_payee s0 where s0.user_id = auth.uid())
     and (
       exists (
         select 1
           from public.payroll_self_payee s
          where s.user_id = auth.uid()
            and (
              (p_vendor_id is not null and s.vendor_id = p_vendor_id)
              or (p_staff_id is not null and s.staff_id = p_staff_id)
              or (p_vendor_id is not null and s.staff_id is not null
                  and exists (select 1 from public.vendor v where v.id = p_vendor_id and v.staff_id = s.staff_id))
              or (p_staff_id is not null and s.vendor_id is not null
                  and exists (select 1 from public.vendor v where v.id = s.vendor_id and v.staff_id = p_staff_id))
            )
       )
       or (p_vendor_id is not null and exists (
         select 1
           from public.vendor v
           join public.user_profile up on up.id = auth.uid()
          where v.id = p_vendor_id
            and public.payroll_norm_name(up.first_name || ' ' || up.last_name) is not null
            and public.payroll_norm_name(up.first_name || ' ' || up.last_name)
                in (public.payroll_norm_name(v.name), public.payroll_norm_name(v.display_name),
                    public.payroll_norm_name(v.legal_name), public.payroll_norm_name(v.dba_name))
       ))
     );
$$;
revoke all on function public.payroll_is_own_payee(uuid, uuid) from public, anon;
grant execute on function public.payroll_is_own_payee(uuid, uuid) to authenticated, service_role;

-- contractor_payment: no insert or delete of her own payment; on update only the status may change, and only between
-- non-void values (recorded <-> cleared).
create or replace function public.tg_contractor_payment_own_pay_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if public.payroll_is_own_payee(new.staff_id, new.vendor_id) then
      raise exception 'You cannot record a payment to yourself. Ask another payroll person.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if public.payroll_is_own_payee(old.staff_id, old.vendor_id) then
      raise exception 'You cannot delete a payment to yourself. Ask another payroll person.' using errcode = '42501';
    end if;
    return old;
  end if;
  if public.payroll_is_own_payee(old.staff_id, old.vendor_id)
     or public.payroll_is_own_payee(new.staff_id, new.vendor_id) then
    if (to_jsonb(new) - 'status' - 'updated_at') is distinct from (to_jsonb(old) - 'status' - 'updated_at')
       or (new.status is distinct from old.status
           and (coalesce(old.status, '') in ('void', 'voided') or coalesce(new.status, '') in ('void', 'voided'))) then
      raise exception 'You cannot edit or void a payment to yourself. Ask another payroll person.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_contractor_payment_own_pay_guard() from public, anon;

create trigger contractor_payment_own_pay_guard
  before insert or update or delete on public.contractor_payment
  for each row execute function public.tg_contractor_payment_own_pay_guard();

-- check_register: the same rule for a check to her (by its vendor, or by a linked payment to her). A bank match
-- (matched_* fields and a non-void status) still passes.
create or replace function public.payroll_check_is_own(p_id uuid, p_vendor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.payroll_is_own_payee(null, p_vendor_id)
      or (p_id is not null and exists (
            select 1 from public.contractor_payment cp
             where cp.check_register_id = p_id
               and public.payroll_is_own_payee(cp.staff_id, cp.vendor_id)));
$$;
revoke all on function public.payroll_check_is_own(uuid, uuid) from public, anon;
grant execute on function public.payroll_check_is_own(uuid, uuid) to authenticated, service_role;

create or replace function public.tg_check_register_own_pay_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_free constant text[] := array['status', 'updated_at', 'matched_bank_transaction_id', 'matched_at', 'matched_by'];
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if public.payroll_check_is_own(new.id, new.vendor_id) then
      raise exception 'You cannot write a check to yourself. Ask another payroll person.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if public.payroll_check_is_own(old.id, old.vendor_id) then
      raise exception 'You cannot delete a check to yourself. Ask another payroll person.' using errcode = '42501';
    end if;
    return old;
  end if;
  if public.payroll_check_is_own(old.id, old.vendor_id) or public.payroll_check_is_own(new.id, new.vendor_id) then
    if (to_jsonb(new) - c_free) is distinct from (to_jsonb(old) - c_free)
       or (new.status is distinct from old.status
           and (coalesce(old.status, '') in ('void', 'voided') or coalesce(new.status, '') in ('void', 'voided'))) then
      raise exception 'You cannot edit or void a check to yourself. Ask another payroll person.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_check_register_own_pay_guard() from public, anon;

create trigger check_register_own_pay_guard
  before insert or update or delete on public.check_register
  for each row execute function public.tg_check_register_own_pay_guard();

create or replace function public.tg_disbursement_entry_own_pay_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;
  if tg_op in ('UPDATE', 'DELETE') and public.payroll_is_own_payee(old.staff_id, null) then
    raise exception 'You cannot change a payout line for yourself. Ask another payroll person.' using errcode = '42501';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and public.payroll_is_own_payee(new.staff_id, null) then
    raise exception 'You cannot change a payout line for yourself. Ask another payroll person.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.tg_disbursement_entry_own_pay_guard() from public, anon;

create trigger disbursement_entry_own_pay_guard
  before insert or update or delete on public.disbursement_entry
  for each row execute function public.tg_disbursement_entry_own_pay_guard();

-- staff_payroll_adjustment: the grant holder (outside the payroll tier) may only mark an unapplied adjustment applied
-- to a batch, which is what Disbursement Export's generate_disbursement_batch does as the caller. Nothing else.
create or replace function public.tg_staff_payroll_adjustment_grant_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_free constant text[] := array['applied', 'applied_at', 'applied_batch_id'];
begin
  if auth.uid() is null or public.can_manage_payroll_adjustments() or not public.payroll_full_grant_holder() then
    return new;
  end if;
  if (to_jsonb(new) - c_free) is distinct from (to_jsonb(old) - c_free)
     or coalesce(old.applied, false) <> false or new.applied is distinct from true or new.applied_batch_id is null
     or not exists (select 1 from public.disbursement_batch b where b.id = new.applied_batch_id) then
    raise exception 'Only the payroll tier can change a payroll adjustment.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_staff_payroll_adjustment_grant_guard() from public, anon;

create trigger staff_payroll_adjustment_grant_guard
  before update on public.staff_payroll_adjustment
  for each row execute function public.tg_staff_payroll_adjustment_grant_guard();

-- The Payroll page functions: one payout-tier test each, swapped for the payroll grant.
do $do$
declare
  r record;
  v_def text;
  v_n int;
  v_done int := 0;
begin
  for r in
    select p.oid, p.proname
      from unnest(array[
        'assert_loan_write_access', 'assert_payout_run_access', 'edit_contractor_payment', 'form_1099_iris_export',
        'generate_disbursement_batch', 'get_contractor_payment_edit_context', 'get_contractor_payments',
        'get_loan_schedule', 'get_loans_overview', 'get_missing_pay_rates', 'get_outstanding_payouts',
        'get_payout_run_entries', 'get_payout_runs', 'get_period_payout_preview', 'get_staff_1099_totals',
        'get_staff_loans_detail', 'get_staff_payment_history', 'get_staff_payout_entries', 'get_timecard_overlaps',
        'get_unbacked_paid_timecards', 'get_vendor_1099_ytd', 'mark_disbursement_entry_paid',
        'payout_adjustment_lines', 'payout_adjustment_lines_by_ids', 'payout_rate_at_home',
        'payout_rate_type_at_home', 'record_contractor_payment', 'reissue_disbursement_payment',
        'void_contractor_payment', 'void_disbursement_payment'
      ]) as t(proname)
      join pg_proc p on p.proname = t.proname
      join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
  loop
    v_def := pg_get_functiondef(r.oid);
    select count(*) into v_n from regexp_matches(v_def, 'public\.can_run_payout\(\)', 'g');
    if v_n <> 1 then
      raise exception 'payroll_page_grant: % has % payout tests, expected exactly 1', r.proname, v_n;
    end if;
    execute replace(v_def, 'public.can_run_payout()', 'public.can_use_payout_page(''payroll'')');
    if pg_get_functiondef(r.oid) ~ 'can_run_payout\(' then
      raise exception 'payroll_page_grant: % still tests can_run_payout', r.proname;
    end if;
    v_done := v_done + 1;
  end loop;
  if v_done <> 30 then
    raise exception 'payroll_page_grant: rewrote % functions, expected 30', v_done;
  end if;
end
$do$;

-- Marking a payout run paid and closing a run write time cards, advances and pay periods as the caller. The grant
-- holder cannot write those rows (no timecard / pay_period / advance write policy is added), so the time card
-- settlement would match 0 rows silently and the next run would pay the same days again. Until that is decided,
-- these steps refuse anyone outside the payroll tier, loudly.
do $do2$
declare
  r record;
  v_def text;
  v_new text;
  v_n int;
  c_guard constant text := E'\n  if not coalesce(public.can_run_payout(), false) then\n    raise exception ''Marking a payout run paid or closing it stays with the office manager or an executive for now.'' using errcode = ''42501'';\n  end if;';
begin
  for r in
    select p.oid, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
     where p.proname in ('payout_run_mark_paid', 'payout_run_close')
  loop
    v_def := pg_get_functiondef(r.oid);
    select count(*) into v_n from regexp_matches(v_def, 'perform public\.assert_payout_run_access\(\);', 'g');
    if v_n <> 1 then
      raise exception 'payroll_page_grant: % has % run access checks, expected 1', r.proname, v_n;
    end if;
    v_new := replace(v_def, 'perform public.assert_payout_run_access();', 'perform public.assert_payout_run_access();' || c_guard);
    execute v_new;
  end loop;
  select p.oid into r from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
   where p.proname = 'generate_disbursement_batch';
  v_def := pg_get_functiondef(r.oid);
  select count(*) into v_n from regexp_matches(v_def, '\n      if p_mark_paid then', 'g');
  if v_n <> 1 then
    raise exception 'payroll_page_grant: generate_disbursement_batch has % mark-paid branches, expected 1', v_n;
  end if;
  execute replace(v_def, E'\n      if p_mark_paid then',
    E'\n      if p_mark_paid and not coalesce(public.can_run_payout(), false) then\n        raise exception ''Marking a payout run paid stays with the office manager or an executive for now.'' using errcode = ''42501'';\n      end if;\n      if p_mark_paid then');
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
       where p.proname in ('payout_run_mark_paid', 'payout_run_close', 'generate_disbursement_batch')
         and pg_get_functiondef(p.oid) like '%stays with the office manager or an executive for now%') <> 3 then
    raise exception 'payroll_page_grant: run guards not in place';
  end if;
end
$do2$;

-- A vendor that a self-payee login edits cannot be turned into her: no name, DBA or tax ID of hers.
create or replace function public.tg_vendor_own_pay_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me text;
begin
  if auth.uid() is null or not exists (select 1 from public.payroll_self_payee s where s.user_id = auth.uid()) then
    return new;
  end if;
  if exists (select 1 from public.payroll_self_payee s where s.user_id = auth.uid() and s.vendor_id = new.id) then
    return new;
  end if;
  select public.payroll_norm_name(up.first_name || ' ' || up.last_name) into v_me
    from public.user_profile up where up.id = auth.uid();
  if (v_me is not null and v_me in (public.payroll_norm_name(new.name), public.payroll_norm_name(new.display_name),
                                    public.payroll_norm_name(new.legal_name), public.payroll_norm_name(new.dba_name)))
     or (nullif(btrim(new.tax_id), '') is not null and exists (
           select 1 from public.payroll_self_payee s join public.vendor v on v.id = s.vendor_id
            where s.user_id = auth.uid() and nullif(btrim(v.tax_id), '') = btrim(new.tax_id))) then
    raise exception 'You cannot give another vendor your own name or tax ID. Ask another payroll person.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_vendor_own_pay_guard() from public, anon;

create trigger vendor_own_pay_guard
  before insert or update on public.vendor
  for each row execute function public.tg_vendor_own_pay_guard();


-- Rows the Payroll pages read, for the granted login only (the payroll tier keeps its own policies).
create policy staff_role_assignment_select_payroll_grant on public.staff_role_assignment
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy staff_llc_ach_enrollment_select_payroll_grant on public.staff_llc_ach_enrollment
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy schedule_assignment_select_payroll_grant on public.schedule_assignment
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy pay_cycle_setting_select_payroll_grant on public.pay_cycle_setting
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy pay_period_select_payroll_grant on public.pay_period
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy staff_loan_select_payroll_grant on public.staff_loan
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy staff_loan_installment_select_payroll_grant on public.staff_loan_installment
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy staff_payroll_adjustment_select_payroll_grant on public.staff_payroll_adjustment
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy staff_payroll_adjustment_update_payroll_grant on public.staff_payroll_adjustment
  for update to authenticated
  using ((select public.payroll_full_grant_holder())) with check ((select public.payroll_full_grant_holder()));
create policy payout_check_list_dispatch_select_payroll_grant on public.payout_check_list_dispatch
  for select to authenticated using ((select public.payroll_full_grant_holder()));
create policy payout_import_hold_select_payroll_grant on public.payout_import_hold
  for select to authenticated using ((select public.payroll_full_grant_holder()));

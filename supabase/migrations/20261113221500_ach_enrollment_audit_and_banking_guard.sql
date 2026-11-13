-- ACH enrollment: audit trail + narrow guard on the banking fields.
--
-- 1. Audit: attach record_audit_event() to staff_llc_ach_enrollment, the same
--    way check_register / billing_profile are wired. Every insert / update /
--    delete now writes one audit_log row (actor, time, per-field old -> new).
--    The actor comes from effective_actor_uuid() inside record_audit_event(),
--    so Troy's id is recorded as the Executive Director seat; a write with no
--    signed-in user is recorded as "System / Automation".
--
-- 2. Guard: a signed-in user who is NOT a platform admin may not change
--    account_last4, bank_name or payee_name_at_bank on a row whose status is
--    'active'. Same people as canAccessAchSetup() on the client (platform
--    role 'admin' only). One exception, kept on purpose: a non-admin may still
--    FILL IN a blank payee_name_at_bank (blank -> a value, nothing else
--    changed). That is the payment dialog's "Record it now" capture, used by
--    payroll staff on every ACH payout. Changing an existing value is refused.
--
--    NOT blocked: service_role / postgres / SECURITY DEFINER writers (the ACH
--    inference and void-revert triggers on contractor_payment run as the
--    function owner, so current_user is not 'authenticated' inside them), any
--    INSERT, any DELETE, rows whose status is not 'active' (pending rows stay
--    editable by whoever submits them), and any update that leaves the three
--    columns unchanged (status, approved_on, notes, updated_at).
--
-- Additive only: no column, table or existing function is changed.

create or replace function public.can_edit_ach_enrollment_banking()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  -- Platform role 'admin' only: the SQL twin of canAccessAchSetup() in
  -- src/lib/permissions.js. Deliberately NOT is_role_admin(), which also
  -- admits the app_manager functional role and would widen the client gate.
  select exists (
    select 1 from public.user_profile up
     where up.id = auth.uid() and up.is_active and up.role = 'admin');
$$;

revoke all on function public.can_edit_ach_enrollment_banking() from public, anon;
grant execute on function public.can_edit_ach_enrollment_banking() to authenticated;

create or replace function public.guard_ach_enrollment_banking_fields()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
begin
  -- Only requests arriving through the API as a signed-in (or anonymous) user
  -- are checked. service_role, postgres and SECURITY DEFINER functions pass.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op <> 'UPDATE' or old.status is distinct from 'active' then
    return new;
  end if;
  if new.account_last4 is not distinct from old.account_last4
     and new.bank_name is not distinct from old.bank_name
     and new.payee_name_at_bank is not distinct from old.payee_name_at_bank then
    return new;
  end if;
  if public.can_edit_ach_enrollment_banking() then
    return new;
  end if;
  -- First-time capture of the payee name: blank -> value, nothing else moved.
  if new.account_last4 is not distinct from old.account_last4
     and new.bank_name is not distinct from old.bank_name
     and nullif(btrim(coalesce(old.payee_name_at_bank, '')), '') is null
     and nullif(btrim(coalesce(new.payee_name_at_bank, '')), '') is not null then
    return new;
  end if;
  raise exception 'Only an administrator can change the bank name, payee name or account last 4 on an approved ACH payee.'
    using errcode = '42501';
end;
$$;

create trigger guard_ach_enrollment_banking_fields
  before update on public.staff_llc_ach_enrollment
  for each row execute function public.guard_ach_enrollment_banking_fields();

create trigger trg_audit_staff_llc_ach_enrollment
  after insert or update or delete on public.staff_llc_ach_enrollment
  for each row execute function public.record_audit_event();

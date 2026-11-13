-- Live proof for 20261113221500_ach_enrollment_audit_and_banking_guard.sql.
-- One batch: BEGIN, the migration body, the checks, and a forced error at the end so it always rolls back.
-- Run on live through execute_sql; nothing is kept. Read the RAISE message for results.
BEGIN;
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
DO $t$
declare
  out text := '';
  admin_id uuid := 'd3010beb-6d93-410c-a540-d596848d8e50';      -- platform admin, not the app_manager seat
  nonadmin_id uuid := '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de';   -- office_manager (payroll tier, not admin)
  r_active uuid; r_blank uuid; r_pend uuid; p_sys record; p_usr record; n_staff uuid; n_llc text;
  b public.staff_llc_ach_enrollment; a public.staff_llc_ach_enrollment;
  n0 int; pay_id uuid; msg text;
begin
  create temp table pre_aud on commit drop as select id from public.audit_log where entity_type = 'staff_llc_ach_enrollment';
  create function pg_temp.aud(p_skip int) returns text language sql as $f$
    select coalesce(string_agg(format(E'    audit: %s by "%s" [%s] %s', action, actor_name, source, field_changes::text), E'\n' order by c), '    audit: (none)')
    from (select action, actor_name, source, field_changes, ctid as c from public.audit_log
           where entity_type = 'staff_llc_ach_enrollment' and id not in (select id from pre_aud)
           order by ctid offset p_skip) s $f$;
  create function pg_temp.audn() returns int language sql as $f$
    select count(*)::int from public.audit_log where entity_type = 'staff_llc_ach_enrollment' and id not in (select id from pre_aud) $f$;

  select id into r_active from staff_llc_ach_enrollment where status='active' and account_last4 is not null and approved_on is not null and payee_name_at_bank is not null order by id limit 1;
  select id into r_blank  from staff_llc_ach_enrollment where status='active' and payee_name_at_bank is null order by id limit 1;
  select id into r_pend   from staff_llc_ach_enrollment where status='pending' order by id limit 1;

  ---------------------------------------------------------------- (a)
  out := out || E'\n(a) ADMIN edits an ACTIVE row';
  select * into b from staff_llc_ach_enrollment where id = r_active;
  n0 := pg_temp.audn();
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', admin_id::text, true);
  set local role authenticated;
  update staff_llc_ach_enrollment set account_last4 = '0000' where id = r_active;
  reset role;
  select * into a from staff_llc_ach_enrollment where id = r_active;
  out := out || format(E'\n  last4 %s -> %s | status %s -> %s | approved_on %s -> %s', b.account_last4, a.account_last4, b.status, a.status, b.approved_on, a.approved_on);
  out := out || E'\n' || pg_temp.aud(n0);
  n0 := pg_temp.audn();
  set local role authenticated;
  update staff_llc_ach_enrollment set bank_name = 'Test Bank', payee_name_at_bank = 'Test, Payee' where id = r_active;
  reset role;
  select * into a from staff_llc_ach_enrollment where id = r_active;
  out := out || format(E'\n  swap fix: bank_name -> %s, payee -> %s | status %s | approved_on %s', a.bank_name, a.payee_name_at_bank, a.status, a.approved_on);
  out := out || E'\n' || pg_temp.aud(n0);

  ---------------------------------------------------------------- (b)
  out := out || E'\n(b) NON-ADMIN (office_manager)';
  perform set_config('request.jwt.claims', json_build_object('sub', nonadmin_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', nonadmin_id::text, true);
  begin set local role authenticated; update staff_llc_ach_enrollment set account_last4 = '1111' where id = r_active; reset role;
    out := out || E'\n  last4 on active: NOT REFUSED  <-- FAIL';
  exception when others then get stacked diagnostics msg = message_text; out := out || format(E'\n  last4 on active: REFUSED (%s) %s', sqlstate, msg); end;
  begin set local role authenticated; update staff_llc_ach_enrollment set bank_name = 'Other' where id = r_active; reset role;
    out := out || E'\n  bank_name on active: NOT REFUSED  <-- FAIL';
  exception when others then out := out || format(E'\n  bank_name on active: REFUSED (%s)', sqlstate); end;
  begin set local role authenticated; update staff_llc_ach_enrollment set payee_name_at_bank = 'Changed, Name' where id = r_active; reset role;
    out := out || E'\n  existing payee name on active: NOT REFUSED  <-- FAIL';
  exception when others then out := out || format(E'\n  existing payee name on active: REFUSED (%s)', sqlstate); end;
  begin set local role authenticated; update staff_llc_ach_enrollment set payee_name_at_bank = 'Blank Fill, Plus', account_last4 = '2222' where id = r_blank; reset role;
    out := out || E'\n  blank-fill + last4 together: NOT REFUSED  <-- FAIL';
  exception when others then out := out || format(E'\n  blank-fill + last4 together: REFUSED (%s)', sqlstate); end;
  select * into a from staff_llc_ach_enrollment where id = r_active;
  out := out || format(E'\n  active row after refusals: last4 %s bank %s payee %s', a.account_last4, a.bank_name, a.payee_name_at_bank);
  out := out || E'\n  controls that must be ALLOWED:';
  begin set local role authenticated; update staff_llc_ach_enrollment set notes = coalesce(notes,'') || ' [test]' where id = r_active; reset role; out := out || E'\n  notes-only edit on active: allowed';
  exception when others then out := out || format(E'\n  notes-only edit on active: REFUSED %s <-- FAIL', sqlstate); end;
  begin set local role authenticated; update staff_llc_ach_enrollment set payee_name_at_bank = 'Blank Fill, Only' where id = r_blank; reset role; out := out || E'\n  fill blank payee name on active: allowed';
  exception when others then out := out || format(E'\n  fill blank payee name on active: REFUSED %s <-- FAIL', sqlstate); end;
  begin set local role authenticated; update staff_llc_ach_enrollment set account_last4 = '3333', bank_name = 'Pending Bank' where id = r_pend; reset role; out := out || E'\n  last4+bank on PENDING row: allowed';
  exception when others then out := out || format(E'\n  last4+bank on PENDING row: REFUSED %s <-- FAIL', sqlstate); end;

  ---------------------------------------------------------------- (c)
  out := out || E'\n(c) INFERENCE path (contractor_payment ACH insert, then void)';
  select e.staff_id, e.llc_id into p_sys from staff_llc_ach_enrollment e where e.status='pending' and e.id <> r_pend
     and not exists (select 1 from contractor_payment c where c.staff_id=e.staff_id and c.llc_id=e.llc_id and c.method='ach' and c.status<>'voided') order by e.id limit 1;
  select e.staff_id, e.llc_id into p_usr from staff_llc_ach_enrollment e where e.status='pending' and e.id <> r_pend and e.staff_id <> p_sys.staff_id
     and not exists (select 1 from contractor_payment c where c.staff_id=e.staff_id and c.llc_id=e.llc_id and c.method='ach' and c.status<>'voided') order by e.id limit 1;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  n0 := pg_temp.audn();
  insert into contractor_payment (staff_id, llc_id, pay_date, method, net_amount, source, status, payment_type)
    values (p_sys.staff_id, p_sys.llc_id, date '2026-11-13', 'ach', 1.00, 'payments_ui', 'recorded', 'contractor_payout') returning id into pay_id;
  select * into a from staff_llc_ach_enrollment where staff_id = p_sys.staff_id and llc_id = p_sys.llc_id;
  out := out || format(E'\n  no signed-in user: status pending -> %s, approved_on %s, note has marker: %s', a.status, a.approved_on, position('[ach-inferred' in coalesce(a.notes,'')) > 0);
  out := out || E'\n' || pg_temp.aud(n0);
  n0 := pg_temp.audn();
  begin update contractor_payment set status = 'voided' where id = pay_id;
    select * into a from staff_llc_ach_enrollment where staff_id = p_sys.staff_id and llc_id = p_sys.llc_id;
    out := out || format(E'\n  after void: status -> %s, approved_on %s', a.status, a.approved_on);
    out := out || E'\n' || pg_temp.aud(n0);
  exception when others then get stacked diagnostics msg = message_text; out := out || format(E'\n  void step could not run in the test (%s): %s', sqlstate, msg); end;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', nonadmin_id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', nonadmin_id::text, true);
    n0 := pg_temp.audn();
    set local role authenticated;
    insert into contractor_payment (staff_id, llc_id, pay_date, method, net_amount, source, status, payment_type)
      values (p_usr.staff_id, p_usr.llc_id, date '2026-11-13', 'ach', 1.00, 'payments_ui', 'recorded', 'contractor_payout');
    reset role;
    select * into a from staff_llc_ach_enrollment where staff_id = p_usr.staff_id and llc_id = p_usr.llc_id;
    out := out || format(E'\n  as non-admin user: status pending -> %s', a.status);
    out := out || E'\n' || pg_temp.aud(n0);
  exception when others then get stacked diagnostics msg = message_text; out := out || format(E'\n  non-admin payment insert could not run in the test (%s): %s', sqlstate, msg); end;

  ---------------------------------------------------------------- (d)
  out := out || E'\n(d) ACH SETUPS upserts (same shapes as markSubmitted / markApproved)';
  select s.id into n_staff from staff s where not exists (select 1 from staff_llc_ach_enrollment e where e.staff_id = s.id) order by s.id limit 1;
  n_llc := 'LLC-0001';
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', admin_id::text, true);
  n0 := pg_temp.audn();
  set local role authenticated;
  insert into staff_llc_ach_enrollment (staff_id, llc_id, status, submitted_on, bank_name, account_last4, payee_name_at_bank)
    values (n_staff, n_llc, 'pending', date '2026-11-13', 'Wells Fargo', '4321', 'Test, Person')
    on conflict (staff_id, llc_id) do update set status = excluded.status, submitted_on = excluded.submitted_on, bank_name = excluded.bank_name, account_last4 = excluded.account_last4, payee_name_at_bank = excluded.payee_name_at_bank;
  insert into staff_llc_ach_enrollment (staff_id, llc_id, status, approved_on, payee_name_at_bank)
    values (n_staff, n_llc, 'active', date '2026-11-13', 'Test, Person')
    on conflict (staff_id, llc_id) do update set status = excluded.status, approved_on = excluded.approved_on, payee_name_at_bank = excluded.payee_name_at_bank;
  reset role;
  select * into a from staff_llc_ach_enrollment where staff_id = n_staff and llc_id = n_llc;
  out := out || format(E'\n  admin, new pair: submitted then approved -> status %s approved_on %s bank %s last4 %s', a.status, a.approved_on, a.bank_name, a.account_last4);
  out := out || E'\n' || pg_temp.aud(n0);
  select staff_id, llc_id into p_sys from staff_llc_ach_enrollment where id = r_pend;
  perform set_config('request.jwt.claims', json_build_object('sub', nonadmin_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', nonadmin_id::text, true);
  begin set local role authenticated;
    insert into staff_llc_ach_enrollment (staff_id, llc_id, status, submitted_on, bank_name)
      values (p_sys.staff_id, p_sys.llc_id, 'pending', date '2026-11-13', 'Chase')
      on conflict (staff_id, llc_id) do update set status = excluded.status, submitted_on = excluded.submitted_on, bank_name = excluded.bank_name;
    insert into staff_llc_ach_enrollment (staff_id, llc_id, status, approved_on, payee_name_at_bank)
      values (p_sys.staff_id, p_sys.llc_id, 'active', date '2026-11-13', 'Pending, Row')
      on conflict (staff_id, llc_id) do update set status = excluded.status, approved_on = excluded.approved_on, payee_name_at_bank = excluded.payee_name_at_bank;
    reset role; out := out || E'\n  non-admin on a pending row: submitted + approved allowed (DB-level; the page itself is admin-only)';
  exception when others then out := out || format(E'\n  non-admin on a pending row: REFUSED %s', sqlstate); end;

  raise exception E'ACH TEST RESULTS (rolled back)%', out;
end
$t$;
ROLLBACK;

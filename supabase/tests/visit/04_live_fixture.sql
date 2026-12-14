-- LIVE batch fixture for 02_live_rolled_back_proof.sql. It runs INSIDE the rolled-back batch, after the migrations and before the
-- proof, and is never run on its own.
--
-- Live has no home_overseer login yet (read-only check, 2026-12-03), so the proof needs one. This borrows ONE real, active login that
-- has no functional_assignment row and no user_facility_access row (so nothing real is deleted or changed, and the new role row is the
-- login's only one), and four real active main homes. It writes exactly five rows: one role row and four home-access rows. It touches
-- no user_profile, no facility and no auth row, so none of the live guards on those tables can fire. The two guards that DO see these
-- inserts (trg_functional_assignment_guard_role_email, and none on user_facility_access) let a session that is not `authenticated` or
-- `anon` through, and the batch runs as postgres at this point.
-- It prints no name or email. It records the borrowed login in the transaction setting proof_t.only_uid so the proof uses it.
do $fx$
declare
  v_uid uuid; v_email text; v_homes uuid[];
begin
  select up.id, up.email into v_uid, v_email
  from public.user_profile up
  where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin'
    and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email))
    and not exists (select 1 from public.user_facility_access x where x.user_id = up.id or lower(coalesce(x.user_email, '')) = lower(up.email))
  order by up.created_at, up.id
  limit 1;
  if v_uid is null then
    raise exception 'FIXTURE: no active login without a role row and without home access exists to borrow. Nothing was checked.';
  end if;
  select array_agg(z.id order by z.n) into v_homes
  from (select f.id, f.home_number::int n from public.facility f
         where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$' order by f.home_number::int limit 4) z;
  if coalesce(cardinality(v_homes), 0) < 4 then
    raise exception 'FIXTURE: fewer than 4 active main homes with a numeric home number. Nothing was checked.';
  end if;
  insert into public.functional_assignment (user_email, assigned_role) values (v_email, 'home_overseer');
  insert into public.user_facility_access (user_id, user_email, facility_id) select v_uid, v_email, h from unnest(v_homes) h;
  perform set_config('proof_t.only_uid', v_uid::text, true);
end $fx$;

-- Proof for 20261202093000_user_profile_pin_and_self_edit_guards.sql. Run AFTER 00_fixture.sql. Everything is one transaction that ends in
-- ROLLBACK. Each attempt runs FOR REAL as the simulated role (SET ROLE + auth.uid() from test.uid) inside a subtransaction undone by a
-- sentinel: 'OK' = permitted, 'refused <sqlstate>' = the real error, 'blocked' = ran and matched 0 rows.
--   :mig = the migration, :rb = the rollback (passed by scripts/verify-user-profile-pin-and-self-edit-guards-sql.sh)
\set ON_ERROR_STOP 1
begin;
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.id(n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid $$;

-- t(seat, role, sql): seat 0 = nobody signed in. Restores the superuser role afterwards.
create or replace function pg_temp.t(p_seat int, p_role text, p_sql text) returns text language plpgsql as $$
declare v_n int; v_txt text; v_msg text; v_state text; v_email text;
begin
  select email into v_email from public.user_profile where id = pg_temp.id(p_seat);
  perform set_config('test.uid', case when p_seat = 0 then '' else pg_temp.id(p_seat)::text end, true);
  perform set_config('test.email', coalesce(v_email, ''), true);
  execute 'set local role ' || quote_ident(p_role);
  begin
    if p_sql ilike 'select%' then execute 'select (' || substr(p_sql, 8) || ')::text' into v_txt; v_n := 1;
    else execute p_sql; get diagnostics v_n = row_count; end if;
    raise exception 'UNDO:%', v_n;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    reset role;
    if v_msg like 'UNDO:%' then
      return case when substring(v_msg from 6) = '0' then 'blocked' else 'OK' || coalesce(' ' || v_txt, '') end;
    end if;
    return 'refused ' || v_state;
  end;
end $$;
grant execute on function pg_temp.t(int, text, text), pg_temp.id(int) to anon, authenticated, service_role;

-- fingerprints taken BEFORE the migration: the three existing triggers and their functions
create temp table fp_before as
 select t.tgname, md5(pg_get_triggerdef(t.oid)) def_md5, md5(p.prosrc) fn_md5
   from pg_trigger t join pg_proc p on p.oid = t.tgfoid
  where t.tgrelid = 'public.user_profile'::regclass and not t.tgisinternal;
create temp table fn_before as
 select proname, md5(prosrc) m from pg_proc where pronamespace = 'public'::regnamespace and proname in ('update_user_name','update_user_profile_picture');
select pg_temp.ck((select count(*) from fp_before) = 3, 'before: user_profile has exactly the 3 existing triggers (role_email, account_fields, is_active_lock)');

-- 0a. THE FIXTURE IS THE LIVE RULE -------------------------------------------------------------------------------------------
-- md5(prosrc) values READ FROM LIVE on 2026-12-02 (project ntkmjjfjlipdqxkykrtw). Live bodies have no carriage returns, so raw = LF-normalised.
-- guard_user_profile_account_fields here comes from 20261124013238 (the version live runs now), NOT from the older 20261009030049.
select pg_temp.ck((select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='guard_user_profile_account_fields') = 'bcce7fffff2f259072dbd4ef08d3cfd0',
  'fixture = live: guard_user_profile_account_fields is the 20261124013238 version (md5 bcce7fff… read from live 2026-12-02)');
select pg_temp.ck((select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='guard_user_profile_role_email') = '0905310bafe537e50b96e386ebee8b18',
  'fixture = live: guard_user_profile_role_email (md5 0905310b… read from live 2026-12-02)');
select pg_temp.ck((select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='can_administer_user_accounts') = '8207f0900b3866d599d7db2ebd113ce4',
  'fixture = live: can_administer_user_accounts (md5 8207f090… read from live 2026-12-02)');
select pg_temp.ck((select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='is_role_admin') = '439032f2476017fdcdaed2c55c9e94cf',
  'fixture = live: is_role_admin (md5 439032f2… read from live 2026-12-02)');
select pg_temp.ck((select column_default from information_schema.columns where table_schema='public' and table_name='user_profile' and column_name='mfa_required') = 'true',
  'fixture = live: mfa_required defaults to true (set by 20261124013238, not by the fixture table)');

-- 0. BEFORE: the defects ----------------------------------------------------------------------------------------------------
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'OK',
  'BEFORE: a caregiver can plant a PIN hash on another person');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = pg_temp.id(4)$q$) = 'OK',
  'BEFORE: a caregiver can clear another person''s PIN attempts / lock');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) like 'OK%success%',
  'BEFORE: a caregiver can rename another person through update_user_name');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) like 'OK%success%',
  'BEFORE: a caregiver can change another person''s photo');

-- apply the migration for real (file under test)
\i :mig

-- 1. fingerprints: the three existing triggers are untouched ----------------------------------------------------------------
select pg_temp.ck((select count(*) from pg_trigger where tgrelid='public.user_profile'::regclass and not tgisinternal) = 4, 'after: exactly 4 triggers (3 existing + 1 new)');
select pg_temp.ck(not exists (select 1 from fp_before b left join (
    select t.tgname, md5(pg_get_triggerdef(t.oid)) d, md5(p.prosrc) f from pg_trigger t join pg_proc p on p.oid=t.tgfoid
     where t.tgrelid='public.user_profile'::regclass and not t.tgisinternal) a on a.tgname=b.tgname
   where a.d is distinct from b.def_md5 or a.f is distinct from b.fn_md5),
  'after: the 3 existing triggers and their functions are byte-identical (definition + function body md5)');
select pg_temp.ck((select tgenabled from pg_trigger where tgname='trg_user_profile_guard_ssn_pin') = 'O', 'after: new trigger is enabled');
select pg_temp.ck(not exists (select 1 from pg_policy where polrelid='public.user_profile'::regclass and polname <> 'authenticated_all')
                  and (select count(*) from pg_policy where polrelid='public.user_profile'::regclass) = 1, 'after: the single policy authenticated_all is untouched, none added');
select pg_temp.ck((select count(*) from information_schema.columns where table_name='user_profile' and table_schema='public') = 26, 'after: no column added or dropped (26, as live)');
select pg_temp.ck(has_function_privilege('anon','public.update_user_name(uuid,text,text,text)','execute')
                  and has_function_privilege('authenticated','public.update_user_name(uuid,text,text,text)','execute'), 'after: RPC grants unchanged (anon + authenticated keep EXECUTE; the check refuses anon at run time)');
select pg_temp.ck((select not prosecdef from pg_proc where proname='update_user_name') and (select not prosecdef from pg_proc where proname='update_user_profile_picture'), 'after: both RPCs are still SECURITY INVOKER');

-- 2. PIN columns: non-admins are refused ------------------------------------------------------------------------------------
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'refused 42501', 'caregiver cannot change another person''s ssn_pin_hash');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(3)$q$) = 'refused 42501', 'caregiver cannot change their OWN ssn_pin_hash');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_attempts = 0 where id = pg_temp.id(4)$q$) = 'refused 42501', 'caregiver cannot reset another person''s ssn_pin_attempts');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_locked_until = null, ssn_pin_attempts = 9 where id = pg_temp.id(3)$q$) = 'refused 42501', 'caregiver cannot change their own attempts / lock');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_locked_until = now() + interval '1 day' where id = pg_temp.id(4)$q$) = 'refused 42501', 'caregiver cannot lock another person out (ssn_pin_locked_until)');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = null where id = pg_temp.id(4)$q$) = 'refused 42501', 'caregiver cannot clear another person''s hash');
select pg_temp.ck(pg_temp.t(5,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'refused 42501', 'office_manager (not an account administrator) cannot change PIN columns');
select pg_temp.ck(pg_temp.t(7,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'refused 42501', 'it_department cannot change PIN columns');
select pg_temp.ck(pg_temp.t(6,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'refused 42501', 'an INACTIVE app_manager cannot change PIN columns');
select pg_temp.ck(pg_temp.t(0,'anon',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) like 'refused%', 'anon cannot touch the table at all');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = ssn_pin_hash, ssn_pin_attempts = ssn_pin_attempts where id = pg_temp.id(3)$q$) = 'OK', 'an UNCHANGED re-save of the PIN columns by the person is fine (NEW compared with OLD)');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'seeded-hash' where id = pg_temp.id(4)$q$) = 'OK', 'writing the value a column ALREADY holds is not a change (same-value set passes)');
-- first-login self-provisioning (INSERT) stays possible with defaults, and is refused with a hash
select pg_temp.ck(pg_temp.t(0,'authenticated',$q$insert into public.user_profile(id,email,role) values ('00000000-0000-0000-0000-0000000000aa','new@x.test','staff')$q$) like 'refused%', 'sanity: insert for a brand-new id as seat 0 is refused by the role guard (uid mismatch)');
do $$ begin perform set_config('test.uid','00000000-0000-0000-0000-0000000000aa',true); perform set_config('test.email','new@x.test',true); end $$;
create or replace function pg_temp.ins(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_state text;
begin
  perform set_config('test.uid','00000000-0000-0000-0000-0000000000aa',true); perform set_config('test.email','new@x.test',true);
  execute 'set local role authenticated';
  begin execute p_sql; raise exception 'UNDO'; exception when others then get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate; reset role;
    return case when v_msg = 'UNDO' then 'OK' else 'refused ' || v_state end; end;
end $$;
grant execute on function pg_temp.ins(text) to authenticated;
select pg_temp.ck(pg_temp.ins($q$insert into public.user_profile(id,email,role) values ('00000000-0000-0000-0000-0000000000aa','new@x.test','staff')$q$) = 'OK', 'first-login self-provisioning insert (PIN columns at defaults) still works');
select pg_temp.ck(pg_temp.ins($q$insert into public.user_profile(id,email,role,ssn_pin_hash) values ('00000000-0000-0000-0000-0000000000aa','new@x.test','staff','planted')$q$) = 'refused 42501', 'self-provisioning insert carrying a PIN hash is refused');
select pg_temp.ck(pg_temp.ins($q$insert into public.user_profile(id,email,role,ssn_pin_attempts) values ('00000000-0000-0000-0000-0000000000aa','new@x.test','staff',5)$q$) = 'refused 42501', 'self-provisioning insert with attempts <> 0 is refused');
-- the LIVE account-field guard (20261124013238) requires mfa_required = true on a first-login insert; the OLD guard required false.
-- This case fails under the old guard, so it proves the live one is what is loaded and still in force.
select pg_temp.ck(pg_temp.ins($q$insert into public.user_profile(id,email,role,mfa_required) values ('00000000-0000-0000-0000-0000000000aa','new@x.test','staff',false)$q$) = 'refused 42501', 'live guard: a self-provisioning insert that switches mfa_required OFF is refused');

-- 3. PIN columns: who still can ---------------------------------------------------------------------------------------------
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$update public.user_profile set ssn_pin_hash = null, ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = pg_temp.id(4)$q$) = 'OK', 'app_manager (account administrator) can reset another person''s PIN columns');
select pg_temp.ck(pg_temp.t(2,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'x' where id = pg_temp.id(4)$q$) = 'OK', 'platform admin can change PIN columns');
select pg_temp.ck(pg_temp.t(0,'service_role',$q$update public.user_profile set ssn_pin_hash = 'x' where id = pg_temp.id(4)$q$) = 'OK', 'service_role (not an API-user role) is not checked');
select pg_temp.ck((select pg_temp.t(0,'postgres',$q$update public.user_profile set ssn_pin_hash = 'x' where id = pg_temp.id(4)$q$)) = 'OK', 'postgres (owner / migrations / SQL editor) is not checked');
-- a SECURITY DEFINER function (how every legitimate PIN writer in this codebase runs) passes when a caregiver calls it
create or replace function public.zz_probe_pin_definer() returns void language plpgsql security definer set search_path = public as
$$ begin update public.user_profile set ssn_pin_hash = 'by-definer' where id = auth.uid(); end $$;
grant execute on function public.zz_probe_pin_definer() to authenticated;
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.zz_probe_pin_definer()$q$) like 'OK%', 'a SECURITY DEFINER writer called by a caregiver still works (runs as owner)');

-- 4. the two RPCs ----------------------------------------------------------------------------------------------------------
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) = 'refused 42501', 'caregiver cannot rename ANOTHER person');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'refused 42501', 'caregiver cannot change ANOTHER person''s photo');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_name(pg_temp.id(3),'Self','Edit')$q$) = 'OK {"success": true}', 'the person themself can rename themself');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(3),'http://x/me.png')$q$) = 'OK {"success": true}', 'the person themself can change their own photo');
select pg_temp.ck(pg_temp.t(5,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) = 'refused 42501', 'office_manager (not an account administrator) cannot rename another person');
select pg_temp.ck(pg_temp.t(7,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'refused 42501', 'it_department cannot change another person''s photo');
select pg_temp.ck(pg_temp.t(6,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) = 'refused 42501', 'an INACTIVE app_manager cannot rename another person');
select pg_temp.ck(pg_temp.t(0,'anon',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) = 'refused 42501', 'anon (no login) is refused by the check, not just by missing grants');
select pg_temp.ck(pg_temp.t(0,'anon',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'refused 42501', 'anon cannot change a photo');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_name(null,'X','Y')$q$) = 'refused 42501', 'null target id is refused for a non-admin');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_name('00000000-0000-0000-0000-0000000000ee','X','Y')$q$) = 'refused 42501', 'non-admin cannot probe whether another id exists (refused, not user_not_found)');
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'Admin','Edit')$q$) = 'OK {"success": true}', 'app_manager can rename another person');
select pg_temp.ck(pg_temp.t(2,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'Admin','Edit')$q$) = 'OK {"success": true}', 'platform admin can rename another person');
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'OK {"success": true}', 'app_manager can change another person''s photo');
select pg_temp.ck(pg_temp.t(2,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'OK {"success": true}', 'platform admin can change another person''s photo');
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$select public.update_user_name('00000000-0000-0000-0000-0000000000ee','X','Y')$q$) = 'OK {"error": "user_not_found"}', 'admin still gets {error:user_not_found} for a missing id (unchanged return shape)');
select pg_temp.ck(pg_temp.t(0,'service_role',$q$select public.update_user_name(pg_temp.id(4),'Svc','Edit')$q$) = 'OK {"success": true}', 'service_role is not checked');
-- persisted effects (not undone): admin rename and photo really write; the refused attempts wrote nothing
set local role authenticated; select set_config('test.uid', pg_temp.id(1)::text, true), set_config('test.email','appmgr@x.test',true);
select public.update_user_name(pg_temp.id(4),'Renamed','ByAdmin'), public.update_user_profile_picture(pg_temp.id(4),'http://x/admin.png');
reset role;
select pg_temp.ck((select first_name||'/'||last_name||'/'||profile_photo_url from public.user_profile where id=pg_temp.id(4)) = 'Renamed/ByAdmin/http://x/admin.png', 'admin rename + photo PERSIST on the target row');
select pg_temp.t(3,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'Hack','Hack')$q$);
select pg_temp.ck((select first_name from public.user_profile where id=pg_temp.id(4)) = 'Renamed', 'a refused rename left the row untouched');

-- 5. PER-SEAT: what /user-management does on Save for the name edit (updateUserName on the edited user), per seat -------------
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'First4','Last4')$q$) like 'OK%', 'seat app_manager: User Management name edit works');
select pg_temp.ck(pg_temp.t(2,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'First4','Last4')$q$) like 'OK%', 'seat platform admin: User Management name edit works');
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$select public.update_user_name(pg_temp.id(1),'First1','Last1')$q$) like 'OK%', 'seat app_manager editing THEIR OWN name works');
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$update public.user_profile set role='user', departments='["billing"]'::jsonb, tab_access='[]'::jsonb, inbox_email='a@x.test' where id=pg_temp.id(4)$q$) = 'OK', 'seat app_manager: the rest of the same Save (role / departments / tab_access / inbox_email patch) is unaffected');
select pg_temp.ck(pg_temp.t(1,'authenticated',$q$update public.user_profile set is_active=false where id=pg_temp.id(4)$q$) = 'OK', 'seat app_manager: is_active change still works');

-- 5b. THE LIVE RULE, SEAT BY SEAT ---------------------------------------------------------------------------------------------
-- Today (live, read 2026-12-02) exactly four logins pass can_administer_user_accounts(): the app_manager seat (seat 1 / 2 above cover the
-- two arms separately) and Nina, Mark and Javier, each an ACTIVE login with platform role 'admin' + functional role 'executive_director'.
-- They pass through the PLATFORM-ROLE arm; none holds functional app_manager. Seats 8, 9, 10 have that exact shape.
do $$
declare s int; nm text;
begin
  for s, nm in select * from (values (8, 'Nina'), (9, 'Mark'), (10, 'Javier')) v(s, nm) loop
    perform pg_temp.ck((select role = 'admin' and is_active from public.user_profile where id = pg_temp.id(s))
      and exists (select 1 from public.functional_assignment fa join public.user_profile up on lower(fa.user_email) = lower(up.email) where up.id = pg_temp.id(s) and fa.assigned_role = 'executive_director')
      and not exists (select 1 from public.functional_assignment fa join public.user_profile up on lower(fa.user_email) = lower(up.email) where up.id = pg_temp.id(s) and fa.assigned_role = 'app_manager'),
      nm || '-shaped seat is active, platform role admin, executive_director, NOT app_manager (passes through the platform-role arm)');
    perform pg_temp.ck(pg_temp.t(s,'authenticated',$q$select public.can_administer_user_accounts()$q$) = 'OK true', nm || ': can_administer_user_accounts() is true');
    perform pg_temp.ck(pg_temp.t(s,'authenticated',$q$select public.is_role_admin()$q$) = 'OK true', nm || ': is_role_admin() is true');
    perform pg_temp.ck(pg_temp.t(s,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'Admin','Edit')$q$) = 'OK {"success": true}', nm || ' passes: can rename another person');
    perform pg_temp.ck(pg_temp.t(s,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'OK {"success": true}', nm || ' passes: can change another person''s photo');
    perform pg_temp.ck(pg_temp.t(s,'authenticated',$q$update public.user_profile set ssn_pin_hash = null, ssn_pin_attempts = 0, ssn_pin_locked_until = null where id = pg_temp.id(4)$q$) = 'OK', nm || ' passes: can reset another person''s PIN columns');
    perform pg_temp.ck(pg_temp.t(s,'authenticated',$q$update public.user_profile set departments = '["billing"]'::jsonb, mfa_required = true where id = pg_temp.id(4)$q$) = 'OK', nm || ' passes: the LIVE account-field guard lets an account administrator change access fields');
  end loop;
end $$;
-- Seats that reach /user-management (every FULL_ACCESS role: executive_director, office_manager, compliance_manager, app_manager) but are NOT
-- account administrators today are refused. Live 2026-12-02: 2 active compliance_manager logins and 1 active office_manager login are in this
-- position. Pinned here so the effect is a stated fact, not a surprise.
select pg_temp.ck(pg_temp.t(5,'authenticated',$q$select public.can_administer_user_accounts()$q$) = 'OK false', 'office_manager: not an account administrator');
select pg_temp.ck(pg_temp.t(11,'authenticated',$q$select public.can_administer_user_accounts()$q$) = 'OK false', 'compliance_manager: not an account administrator');
select pg_temp.ck(pg_temp.t(11,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) = 'refused 42501', 'compliance_manager: cannot rename ANOTHER person (reaches the route, refused by the check)');
select pg_temp.ck(pg_temp.t(11,'authenticated',$q$select public.update_user_profile_picture(pg_temp.id(4),'http://x/y.png')$q$) = 'refused 42501', 'compliance_manager: cannot change ANOTHER person''s photo');
select pg_temp.ck(pg_temp.t(11,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'refused 42501', 'compliance_manager: cannot change PIN columns');
select pg_temp.ck(pg_temp.t(11,'authenticated',$q$select public.update_user_name(pg_temp.id(11),'Self','Edit')$q$) = 'OK {"success": true}', 'compliance_manager: can still rename THEMSELF');
-- the rule is the platform-role arm or functional app_manager, NOT "any executive seat"
select pg_temp.ck(pg_temp.t(12,'authenticated',$q$select public.can_administer_user_accounts()$q$) = 'OK false', 'executive_director WITHOUT platform role admin: not an account administrator (the functional role alone is not the rule)');
select pg_temp.ck(pg_temp.t(12,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) = 'refused 42501', 'executive_director without platform admin: cannot rename another person');

-- 6. the 3 existing triggers STILL FIRE -------------------------------------------------------------------------------------
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set role='admin' where id=pg_temp.id(3)$q$) = 'refused 42501', 'role_email guard fires: caregiver cannot make themself platform admin');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set email='z@x.test' where id=pg_temp.id(3)$q$) = 'refused 42501', 'role_email guard fires: caregiver cannot change email');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set departments='["accounting"]'::jsonb where id=pg_temp.id(3)$q$) = 'refused 42501', 'account_fields guard fires: caregiver cannot grant themself a department');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set is_active=false where id=pg_temp.id(3)$q$) = 'refused 42501', 'account_fields guard fires: caregiver cannot change is_active');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set tab_access='["x"]'::jsonb where id=pg_temp.id(3)$q$) = 'refused 42501', 'account_fields guard fires: caregiver cannot change tab_access');
delete from public.is_active_fired;
update public.user_profile set is_active = false where id = pg_temp.id(7);
select pg_temp.ck((select count(*) from public.is_active_fired where user_id = pg_temp.id(7)) = 1, 'is_active_lock trigger fires on an is_active change (stub function; the REAL function was not loaded)');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set first_name='Direct' where id=pg_temp.id(4)$q$) = 'OK',
  'KNOWN GAP (unchanged, out of scope): a caregiver can still write first_name on another row DIRECTLY through the table (policy authenticated_all is untouched)');

-- 7. rollback file restores the pre-migration state -------------------------------------------------------------------------
\i :rb
select pg_temp.ck(not exists (select 1 from pg_trigger where tgname='trg_user_profile_guard_ssn_pin') and not exists (select 1 from pg_proc where proname='guard_user_profile_ssn_pin_fields'), 'rollback: new trigger and function gone');
select pg_temp.ck((select count(*) from pg_trigger where tgrelid='public.user_profile'::regclass and not tgisinternal) = 3, 'rollback: back to the 3 original triggers');
select pg_temp.ck(not exists (select 1 from fn_before b join pg_proc p on p.proname=b.proname and p.pronamespace='public'::regnamespace where md5(p.prosrc) <> b.m), 'rollback: both RPC bodies byte-identical to the pre-migration (fixture) bodies');
select pg_temp.ck((select md5(replace(prosrc, E'\n', E'\r\n')) from pg_proc where proname='update_user_name') = '63999f6d451a58c2570bdd2cfe540281'
              and (select md5(replace(prosrc, E'\n', E'\r\n')) from pg_proc where proname='update_user_profile_picture') = '80dc0a9025bf813c14edc49437753d25',
  'rollback: with CRLF endings the restored bodies match the md5(prosrc) READ FROM LIVE on 2026-11-30 (63999f6d… / 80dc0a90…)');
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$select public.update_user_name(pg_temp.id(4),'X','Y')$q$) like 'OK%', 'rollback: the open behaviour is back (proves the check came from the migration)');
-- and the migration applies cleanly again over a rolled-back state
\i :mig
select pg_temp.ck(pg_temp.t(3,'authenticated',$q$update public.user_profile set ssn_pin_hash = 'planted' where id = pg_temp.id(4)$q$) = 'refused 42501', 're-apply after rollback: guard back in force (migration is re-runnable)');
rollback;

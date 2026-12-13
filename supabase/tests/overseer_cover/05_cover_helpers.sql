-- Overseer cover proof (local): helpers and the "before" snapshot. Needs the medication RBAC proof's seats (rbac_t.seat) in the same database.
create schema if not exists cover_t;
create table if not exists cover_t.out (ord serial, grp text, name text, pass boolean, detail text);
create table if not exists cover_t.snap (tag text, k text, v text, primary key (tag, k));

create or replace function cover_t.uid(p text) returns uuid language sql stable as $$ select uid from rbac_t.seat where label = p $$;
create or replace function cover_t.today() returns date language sql stable as $$ select public.overseer__today() $$;
create or replace function cover_t.ck(p_grp text, p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into cover_t.out (grp, name, pass, detail) values (p_grp, p_name, coalesce(p_ok, false), p_detail) $$;

-- Run ONE statement as a seat (database role + sign-in claim); returns its text result or 'ERR:<sqlstate>'.
create or replace function cover_t.q(p_seat text, p_sql text) returns text language plpgsql as $$
declare s record; v text;
begin
  select * into s from rbac_t.seat where label = p_seat;
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
  execute format('set local role %I', s.dbrole);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- A helper's answer for a seat, asked as the database owner with only the sign-in claim set (the helpers are not executable by signed-in roles).
create or replace function cover_t.helper_homes(p_seat text, p_fn text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', cover_t.uid(p_seat))::text, true);
  execute format('select coalesce(string_agg(h::text, '','' order by h), '''') from public.%s() h', p_fn) into v;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create or replace function cover_t.clear() returns void language plpgsql as $$
begin delete from public.overseer_cover; delete from public.user_coverage; end $$;

create or replace function cover_t.ins(cd text, cg text, so int, eo int, canc boolean default false) returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on, cancelled_at)
  values (cover_t.uid(cd), cover_t.uid(cg), cover_t.today() + so, cover_t.today() + eo, case when canc then now() end) returning id into v;
  return v;
end $$;

create or replace function cover_t.ndiff(a text, b text, p_label text default null) returns int language sql stable as $$
  select count(*)::int from rbac_t.res x join rbac_t.res y on x.ord = y.ord and x.case_ord = y.case_ord
   where x.state = a and y.state = b and x.outcome is distinct from y.outcome and (p_label is null or x.label = p_label) $$;
create or replace function cover_t.diff_seats(a text, b text) returns text language sql stable as $$
  select coalesce(string_agg(distinct x.label, ',' order by x.label), '') from rbac_t.res x join rbac_t.res y on x.ord = y.ord and x.case_ord = y.case_ord
   where x.state = a and y.state = b and x.outcome is distinct from y.outcome $$;
-- one seat's row of the matrix as tokens (case 22 counts every log row, which depends on the data, so it is shown as '-')
create or replace function cover_t.tokens(p_state text, p_label text) returns text language sql stable as $$
  select string_agg(case when case_ord = 22 then '-' else rbac_t.abbr(outcome) end, ' ' order by case_ord) from rbac_t.res where state = p_state and label = p_label $$;

-- What must be exactly the same before and after the migration: the functions it must not touch, every home-access row, and every seat's medication level.
create or replace function cover_t.snapshot(p_tag text) returns void language plpgsql as $$
declare f text; s record;
begin
  delete from cover_t.snap where tag = p_tag;
  foreach f in array array['medication_access_level', 'overseer__is_overseer', 'overseer__my_homes', 'overseer_lock_applies', 'overseer__role', 'overseer__is_leadership'] loop
    insert into cover_t.snap select p_tag, 'fn:' || f, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace and proname = f;
  end loop;
  insert into cover_t.snap select p_tag, 'ufa', coalesce(md5(string_agg(coalesce(user_id::text, '') || '|' || coalesce(user_email, '') || '|' || coalesce(facility_id::text, ''), ',' order by user_id, user_email, facility_id)), '') || ':' || count(*) from public.user_facility_access;
  for s in select label from rbac_t.seat order by ord loop
    insert into cover_t.snap values (p_tag, 'level:' || s.label, cover_t.q(s.label, 'select public.medication_access_level()::text'));
  end loop;
end $$;

-- A yes/no or text expression evaluated as the database owner with only a seat's sign-in claim set (for functions signed-in roles cannot run directly).
create or replace function cover_t.expr(p_seat text, p_expr text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', cover_t.uid(p_seat))::text, true);
  execute 'select (' || p_expr || ')::text' into v;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

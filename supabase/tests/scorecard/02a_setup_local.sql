-- Throwaway-cluster setup: makes its own logins, roles and two homes. Fills the temp tables the run file reads.
create temp table tu (label text primary key, uid uuid, email text);
create temp table tmeta (k text primary key, v uuid);
create temp table tres (n serial, ok boolean, msg text);
do $setup$
declare f1 uuid; f2 uuid; r record;
begin
  insert into public.user_profile (email, role) values
    ('a@t.test', 'user'), ('b@t.test', 'user'), ('lead@t.test', 'user'), ('care@t.test', 'user'), ('hadm@t.test', 'user'), ('out@t.test', 'user');
  insert into public.functional_assignment (user_email, assigned_role) values
    ('a@t.test', 'home_overseer'), ('b@t.test', 'home_overseer'), ('lead@t.test', 'executive_director'),
    ('care@t.test', 'caregiver'), ('hadm@t.test', 'home_admin');
  insert into tu select case email when 'a@t.test' then 'A' when 'b@t.test' then 'B' when 'lead@t.test' then 'lead'
                          when 'care@t.test' then 'care' when 'hadm@t.test' then 'hadm' else 'out' end, id, email from public.user_profile;
  insert into public.facility (name, home_number, facility_type, status) values ('Test Home Six', '6', 'main', 'active') returning id into f1;
  insert into public.facility (name, home_number, facility_type, status) values ('Test Home Seven', '7', 'main', 'active') returning id into f2;
  insert into public.user_facility_access (user_id, user_email, facility_id)
    values ((select uid from tu where label = 'A'), 'a@t.test', f1), ((select uid from tu where label = 'B'), 'b@t.test', f2);
  insert into tmeta values ('f1', f1), ('f2', f2);
  insert into public.overseer_practice_access (user_id) values ((select uid from tu where label = 'A'));
end $setup$;

-- Setup for the rolled-back live proof of 20261212194700 (see assemble.sh). Everything here lives in temp objects or is rolled back.
-- Method: ONE real active login (a placement agent) is the fixture. Inside the transaction its functional role is set to each role in turn
-- (tab grants / additional roles cleared) and every probe runs as the Postgres role `authenticated` with that login in the JWT claims, so
-- auth.uid(), RLS and the storage policies behave as for a real session. The same probe runs BEFORE the migration (today's live policies) and
-- AFTER it, and the two are compared. The fixture is linked (rolled back) to ONE home so the overseer cases are real: a resident photo in
-- that home, a resident photo in another home, task files she is a party to, a task file of a task in her home, a task file of another task.
create temp table zz_fx(k text primary key, v text);
create temp table zz_m(phase text, role text, k text, v int);

create temp table zz_photo as
  select o.name, rm.facility_id from storage.objects o
    join public.resident r on r.id::text = split_part(o.name, '/', 1)
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
    join public.facility f on f.id = rm.facility_id and f.facility_type = 'main' and f.status = 'active'
   where o.bucket_id = 'resident-photos' and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false;

do $fx1$
declare uid uuid; em text; homeA uuid; photoA text; photoB text;
begin
  select up.id, up.email into uid, em from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and fa.assigned_role = 'placement_agent' order by up.id limit 1;
  if uid is null then raise exception 'no fixture login'; end if;
  select facility_id into homeA from zz_photo order by name limit 1;
  select name into photoA from zz_photo where facility_id = homeA order by name limit 1;
  select name into photoB from zz_photo where facility_id <> homeA order by name limit 1;
  if homeA is null or photoA is null or photoB is null then raise exception 'no photo fixtures'; end if;
  -- the fixture becomes a member of ONE home (rolled back)
  insert into public.user_facility_access (user_id, user_email, facility_id) values (uid, em, homeA);
  insert into zz_fx values ('uid', uid::text), ('em', em), ('homeA', homeA::text), ('photoA', photoA), ('photoB', photoB);
  insert into zz_fx select 'staff_obj', o.name from storage.objects o where o.bucket_id = 'care-home-files' and exists (select 1 from public.care_home_file c where c.storage_path = o.name) limit 1;
  insert into zz_fx select 'staff_folder', split_part(v, '/', 1) from zz_fx where k = 'staff_obj';
  insert into zz_fx select 'prole', role from public.user_profile where id = uid;
  -- the staff-files lock (20261212190400) must be byte-identical before and after this migration: its three functions and its policy
  insert into zz_fx select 'lock_md5', md5(
      (select string_agg(p.proname || ':' || md5(p.prosrc), ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('can_use_staff_files','is_staff_file_object','staff_files_role_allowed'))
      || '|' || (select string_agg(pol.polname || ':' || pol.polpermissive::text || ':' || pg_get_expr(pol.polqual, pol.polrelid) || ':' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), ''), ',' order by pol.polname)
                   from pg_policy pol where pol.polrelid in ('storage.objects'::regclass, 'public.care_home_file'::regclass)
                    and pol.polname in ('care_home_files_staff_folder_lock','care_home_file_staff_lock')));
  insert into zz_fx select 'dis_obj', name from storage.objects where bucket_id = 'discharge-paperwork' limit 1;
  insert into zz_fx select 'comm_obj', name from storage.objects where bucket_id = 'communication-attachments' limit 1;
end $fx1$;

-- care-home-files objects listed as attachments of a task / of a comment on a task (name taken from the stored link, URL-decoded);
-- staff documents (a care_home_file row, or a first folder that is a staff id) are left out
create temp table zz_tf as
  with x as (
    select t.id tid, t.facility_id, 'task'::text src, public.overseer_url_decode(substring(e->>'url' from '/care-home-files/([^?"]+)')) nm,
           coalesce((select v::uuid from zz_fx where k = 'uid') in (t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to), false) is_party
      from public.task t, jsonb_array_elements(case when jsonb_typeof(t.attachments) = 'array' then t.attachments else '[]'::jsonb end) e
     where e->>'url' like '%/care-home-files/%'
    union all
    select t.id, t.facility_id, 'comment', public.overseer_url_decode(substring(e->>'url' from '/care-home-files/([^?"]+)')),
           coalesce((select v::uuid from zz_fx where k = 'uid') in (t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to), false)
      from public.task_comment c join public.task t on t.id = c.task_id,
           jsonb_array_elements(case when jsonb_typeof(c.attachments) = 'array' then c.attachments else '[]'::jsonb end) e
     where e->>'url' like '%/care-home-files/%')
  select * from x
   where exists (select 1 from storage.objects o where o.bucket_id = 'care-home-files' and o.name = x.nm)
     and not exists (select 1 from public.care_home_file c where c.storage_path = x.nm)
     and not exists (select 1 from public.staff s where s.id::text = split_part(x.nm, '/', 1));

do $fx2$
declare homeA uuid := (select v from zz_fx where k = 'homeA')::uuid; uid uuid := (select v from zz_fx where k = 'uid')::uuid;
  plain_obj text; o1 text; o2 text; o3 text; o4 text; t1 uuid; t3 uuid; t4 uuid; rc int;
begin
  -- an object counts for ONE task only (so one case cannot be satisfied through a second task)
  delete from zz_tf z where exists (select 1 from zz_tf y where y.nm = z.nm and (y.tid <> z.tid or y.src <> z.src));
  select tid, nm into t1, o1 from zz_tf where src = 'task' and not is_party and facility_id is distinct from homeA order by nm limit 1;          -- becomes: assigned to her
  select nm into o2 from zz_tf where src = 'task' and not is_party and facility_id is distinct from homeA and tid <> t1 order by nm limit 1;      -- stays: neither party nor her home
  select tid, nm into t3, o3 from zz_tf where src = 'task' and not is_party and facility_id is distinct from homeA and tid <> t1 and nm <> o2 order by nm limit 1;  -- becomes: in her home
  select tid, nm into t4, o4 from zz_tf where src = 'comment' and not is_party and facility_id is distinct from homeA and tid not in (t1, t3) order by nm limit 1; -- comment on a task that becomes hers
  select o.name into plain_obj from storage.objects o where o.bucket_id = 'care-home-files'
     and not exists (select 1 from public.care_home_file c where c.storage_path = o.name)
     and not exists (select 1 from public.staff s where s.id::text = split_part(o.name, '/', 1))
     and not exists (select 1 from public.task t where t.attachments is not null and strpos(public.overseer_url_decode(t.attachments::text), '/care-home-files/' || o.name) > 0)
     and not exists (select 1 from public.task_comment c where c.attachments is not null and strpos(public.overseer_url_decode(c.attachments::text), '/care-home-files/' || o.name) > 0)
   limit 1;
  if plain_obj is null or o1 is null or o2 is null or o3 is null or o4 is null or t1 is null or t3 is null or t4 is null then
    raise exception 'missing care-home-files fixtures plain=% o1=% o2=% o3=% o4=%', plain_obj, o1, o2, o3, o4;
  end if;
  update public.task set assigned_to = uid where id = t1;   get diagnostics rc = row_count; if rc <> 1 then raise exception 'fixture t1'; end if;
  update public.task set facility_id = homeA where id = t3; get diagnostics rc = row_count; if rc <> 1 then raise exception 'fixture t3'; end if;
  update public.task set assigned_to = uid where id = t4;   get diagnostics rc = row_count; if rc <> 1 then raise exception 'fixture t4'; end if;
  insert into zz_fx values ('plain_obj', plain_obj), ('o1', o1), ('o2', o2), ('o3', o3), ('o4', o4);
end $fx2$;

create function pg_temp.zz_probe(p_phase text) returns void language plpgsql as $f$
declare
  uid uuid := (select v from zz_fx where k = 'uid')::uuid;
  em text := (select v from zz_fx where k = 'em');
  roles text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator',
                        'placement_agent','home_director','home_admin','caregiver','it_department','home_overseer','inactive_executive_director',
                        'placement_agent+Workforce','placement_agent+Workforce:scheduling','caregiver+platform_admin'];
  ks text[] := array['photoA','photoB','photoW','disR','disW','commR','commW','chfStaffR','chfPlainR','chfTaskPartyR','chfTaskHomeR','chfTaskOtherR','chfCommentPartyR','chfW','chfU','chfStaffW','chfStaffD','chfPlainU'];
  fx jsonb := (select jsonb_object_agg(k, v) from zz_fx);   -- read before the role switch: `authenticated` cannot read temp tables
  r text; kk text; res jsonb; got boolean; rc int; obj text; bkt text;
begin
  foreach r in array roles loop
    -- r is a role, 'inactive_<role>', or '<role>+<extra>' where extra is a tab grant ('Workforce', 'Workforce:scheduling') or 'platform_admin'
    update public.functional_assignment set assigned_role = case when r like 'inactive_%' then substr(r, 10) else split_part(r, '+', 1) end, additional_roles = '[]'::jsonb where lower(user_email) = lower(em);
    update public.user_profile set tab_access = case when split_part(r, '+', 2) like 'Workforce%' then to_jsonb(array[split_part(r, '+', 2)]) else '[]'::jsonb end,
           role = case when split_part(r, '+', 2) = 'platform_admin' then 'admin' else fx->>'prole' end,
           is_active = (r not like 'inactive_%') where id = uid;
    res := '{}'::jsonb;
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', uid::text, true);
    foreach kk in array ks loop
      got := false;
      if kk in ('photoA','photoB','disR','commR','chfStaffR','chfPlainR','chfTaskPartyR','chfTaskHomeR','chfTaskOtherR','chfCommentPartyR') then
        bkt := case when kk like 'photo%' then 'resident-photos' when kk = 'disR' then 'discharge-paperwork' when kk = 'commR' then 'communication-attachments' else 'care-home-files' end;
        obj := fx->>(case kk when 'photoA' then 'photoA' when 'photoB' then 'photoB' when 'disR' then 'dis_obj' when 'commR' then 'comm_obj'
                 when 'chfStaffR' then 'staff_obj' when 'chfPlainR' then 'plain_obj' when 'chfTaskPartyR' then 'o1' when 'chfTaskHomeR' then 'o3'
                 when 'chfTaskOtherR' then 'o2' else 'o4' end);
        execute format('select exists(select 1 from storage.objects where bucket_id=%L and name=%L)', bkt, obj) into got;
      elsif kk in ('chfU', 'chfPlainU') then
        update storage.objects set metadata = metadata where bucket_id = 'care-home-files' and name = fx->>(case kk when 'chfU' then 'staff_obj' else 'plain_obj' end);
        get diagnostics rc = row_count; got := rc > 0;
      elsif kk = 'chfStaffD' then
        -- delete the staff document inside a sub-transaction that is always undone, so later roles still find it
        begin
          perform set_config('storage.allow_delete_query', 'true', true);
          delete from storage.objects where bucket_id = 'care-home-files' and name = fx->>'staff_obj';
          get diagnostics rc = row_count; got := rc > 0;
          raise exception 'zz_undo';
        exception when others then null; end;
      else
        begin
          insert into storage.objects (bucket_id, name, owner, owner_id)
          values (case kk when 'photoW' then 'resident-photos' when 'disW' then 'discharge-paperwork' when 'commW' then 'communication-attachments' else 'care-home-files' end,
                  case kk when 'chfStaffW' then (fx->>'staff_folder') || '/zz_proof/' || gen_random_uuid() || '/1-proof.txt'
                  else 'zz_proof/' || gen_random_uuid() || '/1-proof.txt' end, uid, uid::text);
          got := true;
        exception when others then got := false; end;
      end if;
      res := res || jsonb_build_object(kk, got::int);
    end loop;
    execute 'reset role';
    insert into zz_m select p_phase, r, e.key, e.value::int from jsonb_each_text(res) e;
  end loop;
  -- Operations-token seat: adds a correction copy to care-home-files
  update public.functional_assignment set assigned_role = 'accounting_manager', additional_roles = '["operations"]'::jsonb where lower(user_email) = lower(em);
  update public.user_profile set is_active = true, role = fx->>'prole', tab_access = '[]'::jsonb where id = uid;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  begin insert into storage.objects (bucket_id, name, owner, owner_id) values ('care-home-files', 'zz_proof/' || gen_random_uuid() || '/1-proof.txt', uid, uid::text); got := true; exception when others then got := false; end;
  execute 'reset role';
  insert into zz_m values (p_phase, 'operations_token_seat', 'chfW', got::int);
  -- anon, and an authenticated session with no login id
  execute 'set local role anon';
  select count(*) into rc from storage.objects where bucket_id in ('resident-photos','discharge-paperwork','communication-attachments','care-home-files');
  begin insert into storage.objects (bucket_id, name) values ('resident-photos', 'zz_proof/anon.txt'); got := true; exception when others then got := false; end;
  execute 'reset role';
  insert into zz_m values (p_phase, 'anon', 'seen_objects', rc), (p_phase, 'anon', 'photoW', got::int);
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  select count(*) into rc from storage.objects where bucket_id in ('resident-photos','discharge-paperwork','communication-attachments','care-home-files');
  execute 'reset role';
  insert into zz_m values (p_phase, 'authenticated_no_login', 'seen_objects', rc);
  update public.functional_assignment set assigned_role = 'placement_agent', additional_roles = '[]'::jsonb where lower(user_email) = lower(em);
  update public.user_profile set is_active = true, role = fx->>'prole', tab_access = '[]'::jsonb where id = uid;
end $f$;

-- Real overseer logins (every login holding a home_overseer row, active or not): the task-file rule is compared with an independent oracle
-- (the FIRST version's rule, evaluated set-based over the rows that list an attachment) for EVERY care-home-files object, and timed per object,
-- both directly (overseer_can_read_task_file) and through storage.objects (all policies, the restrictive overseer lock included).
-- Nothing is changed for them: read-only; only a temp table is created.
create function pg_temp.zz_real(out report text, out nbad int, out nchecks int) language plpgsql as $f$
declare names text[]; ov record; nm text; exp boolean[]; got boolean[]; e2e boolean[]; wante boolean[]; homes uuid[]; n int; x boolean;
  t0 timestamptz; t1 timestamptz; d numeric; mx numeric; mx2 numeric; tot numeric; tot2 numeric; nread int;
begin
  report := ''; nbad := 0; nchecks := 0;
  select array_agg(name order by name) into names from storage.objects where bucket_id = 'care-home-files';
  n := cardinality(names);
  drop table if exists zz_att;
  create temp table zz_att as
    select array[t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to] parties, t.facility_id fac, public.overseer_url_decode(t.attachments::text) d
      from public.task t where t.attachments <> '[]'::jsonb
    union all
    select array[t.assigned_to, t.assigned_by, t.reviewer_id, t.requested_approver_id, t.escalated_to], t.facility_id, public.overseer_url_decode(c.attachments::text)
      from public.task_comment c join public.task t on t.id = c.task_id where c.attachments <> '[]'::jsonb;
  for ov in select up.id, up.email, up.is_active from public.user_profile up
             where exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) and public.normalize_role(fa.assigned_role) = 'home_overseer')
             order by up.id loop
    select coalesce(array_agg(distinct f.id), '{}') into homes from public.user_facility_access u
      join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
     where u.user_id = ov.id or lower(coalesce(u.user_email, '')) = lower(coalesce(ov.email, '~'));
    exp := '{}'; wante := '{}';
    foreach nm in array names loop
      x := coalesce(not public.storage_is_staff_document(nm) and exists (
             select 1 from zz_att a
              where (strpos(a.d, '/care-home-files/' || nm || '"') > 0 or strpos(a.d, '/care-home-files/' || nm || '?') > 0)
                and (ov.id = any (a.parties) or a.fac = any (homes))), false);
      exp := exp || x; wante := wante || (x and ov.is_active);
    end loop;
    got := '{}'; e2e := '{}'; mx := 0; mx2 := 0;
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', ov.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', ov.id::text, true);
    t0 := clock_timestamp();
    foreach nm in array names loop
      t1 := clock_timestamp();
      got := got || coalesce(public.overseer_can_read_task_file(nm), false);
      d := extract(epoch from clock_timestamp() - t1) * 1000; if d > mx then mx := d; end if;
    end loop;
    tot := extract(epoch from clock_timestamp() - t0) * 1000;
    t0 := clock_timestamp();
    foreach nm in array names loop
      t1 := clock_timestamp();
      select exists (select 1 from storage.objects where bucket_id = 'care-home-files' and name = nm) into x;
      e2e := e2e || x;
      d := extract(epoch from clock_timestamp() - t1) * 1000; if d > mx2 then mx2 := d; end if;
    end loop;
    tot2 := extract(epoch from clock_timestamp() - t0) * 1000;
    execute 'reset role';
    nread := (select count(*) from unnest(got) y where y);
    nchecks := nchecks + 3;
    if got is distinct from exp then nbad := nbad + 1; end if;
    if e2e is distinct from wante then nbad := nbad + 1; end if;
    if tot / n > 25 then nbad := nbad + 1; end if;      -- the first version took ~640 ms per object
    report := report || format('real overseer %s active=%s homes=%s: task-file rule readable %s of %s, matches oracle %s | rule avg %s ms max %s ms | through storage.objects (all policies) readable %s, matches oracle %s, avg %s ms max %s ms',
                left(ov.id::text, 8), ov.is_active, cardinality(homes), nread, n, (got = exp), round(tot / n, 2), round(mx, 1),
                (select count(*) from unnest(e2e) y where y), (e2e = wante), round(tot2 / n, 2), round(mx2, 1)) || E'\n';
  end loop;
end $f$;

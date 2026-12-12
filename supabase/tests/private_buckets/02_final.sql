do $final$
declare
  uid uuid := (select v from zz_fx where k = 'uid')::uuid;
  roles text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator',
                        'placement_agent','home_director','home_admin','caregiver','it_department','home_overseer','inactive_executive_director'];
  ks text[] := array['photoA','photoB','photoW','disR','disW','commR','commW','chfStaffR','chfPlainR','chfTaskPartyR','chfTaskHomeR','chfTaskOtherR','chfCommentPartyR','chfW','chfU'];
  r text; kk text; b int; a int; e int; nfail int := 0; nchk int := 0; out text := ''; chg text; line text; rc int;
  P text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent','caregiver','home_admin'];
  D text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager','resident_services_coordinator','placement_agent'];
  S text[] := array['executive_director','app_manager','office_manager','compliance_manager'];
  C text[];
  pol int; pub text; cnt text;
begin
  C := D || array['it_department'];
  foreach r in array roles loop
    line := rpad(r, 30); chg := '';
    foreach kk in array ks loop
      select v into b from zz_m where phase = 'before' and role = r and zz_m.k = kk;
      select v into a from zz_m where phase = 'after' and role = r and zz_m.k = kk;
      e := case
        when r like 'inactive_%' then 0
        when kk = 'photoA' then (r = any(P) or r = 'home_overseer')::int
        when kk = 'photoB' then (r = any(P))::int
        when kk = 'photoW' then (r = any(P))::int
        when kk in ('disR','disW') then (r = any(D))::int
        when kk in ('commR','commW') then (r = any(C))::int
        when kk in ('chfStaffR','chfW','chfU') then (r = any(S))::int
        when kk in ('chfPlainR','chfTaskOtherR') then (r <> 'home_overseer')::int
        else 1 end;       -- chfTaskPartyR / chfTaskHomeR / chfCommentPartyR: every active login incl. the overseer
      nchk := nchk + 1;
      if a is distinct from e then nfail := nfail + 1; line := line || format(' %s:%s(WANT %s)', kk, a, e); else line := line || format(' %s:%s', kk, a); end if;
      if b is distinct from a then chg := chg || format(' %s %s->%s;', kk, b, a); end if;
    end loop;
    out := out || line || E'\n' || '      CHANGED vs today:' || coalesce(nullif(chg, ''), ' nothing') || E'\n';
  end loop;
  select v into a from zz_m where phase = 'after' and role = 'operations_token_seat' and k = 'chfW'; nchk := nchk + 1; if a <> 1 then nfail := nfail + 1; end if;
  out := out || format('operations-token seat adds a correction copy to care-home-files: %s (WANT 1)' || E'\n', a);
  select v into a from zz_m where phase = 'after' and role = 'anon' and k = 'seen_objects'; select v into b from zz_m where phase = 'after' and role = 'anon' and k = 'photoW';
  nchk := nchk + 2; if a <> 0 then nfail := nfail + 1; end if; if b <> 0 then nfail := nfail + 1; end if;
  out := out || format('anon: sees %s objects (WANT 0), insert=%s (WANT 0)' || E'\n', a, b);
  select v into a from zz_m where phase = 'after' and role = 'authenticated_no_login' and k = 'seen_objects'; nchk := nchk + 1; if a <> 0 then nfail := nfail + 1; end if;
  out := out || format('authenticated with no login id: sees %s objects (WANT 0)' || E'\n', a);
  select v into a from zz_m where phase = 'before' and role = 'anon' and k = 'seen_objects';
  out := out || format('TODAY anon via the Storage API sees %s objects (public LINKS open for anyone until a bucket is flipped)' || E'\n', a);
  select count(*) into rc from (values ('storage_is_active_login()'),('storage_can_read_resident_photos()'),('storage_can_write_resident_photos()'),('storage_can_use_communications()'),
     ('storage_is_staff_document(text)'),('storage_can_read_care_home_file(text)'),('storage_can_add_care_home_file(text)'),('overseer_can_read_task_file(text)'),('overseer_can_read_object(text,text)')) v(f)
     where has_function_privilege('anon', 'public.' || v.f, 'execute') or has_function_privilege('public', 'public.' || v.f, 'execute');
  nchk := nchk + 1; if rc <> 0 then nfail := nfail + 1; end if;
  out := out || format('new/changed definer functions executable by anon/PUBLIC: %s (WANT 0)' || E'\n', rc);
  select count(*) into pol from pg_policy where polrelid = 'storage.objects'::regclass;
  select string_agg(id || '=' || public::text, ',' order by id) into pub from storage.buckets where id in ('communication-attachments','care-home-files','resident-photos','discharge-paperwork');
  out := out || format('policies on storage.objects now %s (was 44); buckets: %s' || E'\n', pol, pub);
  out := out || 'fixture rows touched (all rolled back): functional_assignment[1 row, role cycled], user_profile[1 row], user_facility_access[+1 link], task[3 rows: assigned_to x2, facility_id x1], storage.objects[zz_proof test inserts]' || E'\n';
  raise exception E'DRYRUN RESULT: % checks, % failed\n%', nchk, nfail, out;
end $final$;

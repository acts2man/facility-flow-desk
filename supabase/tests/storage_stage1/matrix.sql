-- bucket x login x select / insert / update / delete, every attempt made FOR REAL under the login's role and undone by a
-- sentinel inside its own subtransaction, so a reported OK means the operation was genuinely permitted and nothing is
-- left behind. Needs one seed row 'zz_probe/seed.pdf' in each bucket tested (added by the caller as the table owner).
-- DELETE on storage.objects is blocked for everyone by storage.protect_delete() unless storage.allow_delete_query = 'true';
-- the function sets it LOCALLY so a delete's policy can be tested. Output is jsonb: { bucket: "select=sees N insert=OK ..." }.
create or replace function public.zz_storage_matrix(p_uid uuid, p_role text, p_buckets text[]) returns jsonb language plpgsql as $f$
declare b text; op text; n int; msg text; one text; res jsonb := '{}'::jsonb;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('test.uid', coalesce(p_uid::text, ''), true);
  perform set_config('storage.allow_delete_query', 'true', true);
  execute format('set local role %I', p_role);
  foreach b in array p_buckets loop
    one := '';
    foreach op in array array['select', 'insert', 'update', 'delete'] loop
      begin
        case op
          when 'select' then select count(*) into n from storage.objects where bucket_id = b and name like 'zz_probe/%';
          when 'insert' then insert into storage.objects(bucket_id, name) values (b, 'zz_probe/new.pdf'); get diagnostics n = row_count;
          when 'update' then update storage.objects set name = name where bucket_id = b and name = 'zz_probe/seed.pdf'; get diagnostics n = row_count;
          else delete from storage.objects where bucket_id = b and name = 'zz_probe/seed.pdf'; get diagnostics n = row_count;
        end case;
        raise exception 'UNDO:%', n;
      exception when others then
        get stacked diagnostics msg = message_text;
        one := one || op || '=' || case
          when msg like 'UNDO:%' then case when op = 'select' then 'sees ' || substring(msg from 6)
                                           when substring(msg from 6) = '0' then 'blocked' else 'OK' end
          else 'refused' end || ' ';
      end;
    end loop;
    res := res || jsonb_build_object(b, btrim(one));
  end loop;
  reset role;
  return res;
end $f$;

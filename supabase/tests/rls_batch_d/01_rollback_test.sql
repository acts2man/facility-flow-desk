-- Run as ONE batch: BEGIN; <migration 20261125225600>; <this block>; ROLLBACK. Always ends in RAISE EXCEPTION.
do $t$
declare v_pass int:=0; v_fail int:=0; v_rep text:=''; v_uid uuid; v_n bigint; v_tot bigint; seat text;
begin
  select count(*) into v_tot from public.llc_sender;
  foreach seat in array array['executive_director','home_director','caregiver','placement_agent','accounting_manager'] loop
    select up.id into v_uid from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
     where up.is_active and normalize_role(fa.assigned_role)=seat limit 1;
    if v_uid is null then v_rep:=v_rep||' NOSEAT '||seat||';'; continue; end if;
    perform set_config('request.jwt.claims', json_build_object('sub',v_uid,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    select count(*) into v_n from public.llc_sender;
    if v_n=v_tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s read %s/%s;',seat,v_n,v_tot); end if;
    begin update public.llc_sender set display_name=display_name; v_fail:=v_fail+1; v_rep:=v_rep||' FAIL '||seat||' update allowed;';
    exception when insufficient_privilege then v_pass:=v_pass+1; end;
    begin delete from public.llc_sender; v_fail:=v_fail+1; v_rep:=v_rep||' FAIL '||seat||' delete allowed;';
    exception when insufficient_privilege then v_pass:=v_pass+1; end;
    perform set_config('role','postgres',true);
  end loop;
  perform set_config('role','anon',true);
  begin perform 1 from public.llc_sender limit 1; v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon read;'; exception when insufficient_privilege then v_pass:=v_pass+1; end;
  perform set_config('role','postgres',true);
  select count(*) into v_n from public.llc_sender;
  if v_n=v_tot then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL postgres sees fewer rows;'; end if;
  raise exception E'RESULT pass=% fail=% %', v_pass, v_fail, v_rep;
end $t$;

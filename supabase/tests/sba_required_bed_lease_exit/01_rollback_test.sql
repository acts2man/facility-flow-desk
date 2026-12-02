-- Proof for 20261202100000_sba_required_bed_lease_exit.sql.
-- Run the migration text first in the same batch, then this block. It always
-- ends in RAISE EXCEPTION, so nothing persists. Not yet run on live.
do $t$
declare
  r uuid;
  n int;
begin
  select id into r from public.resident
   where coalesce(is_soft_deleted,false) = false
     and status not in ('deceased','discharged','voluntary_left','evicted','archived')
   limit 1;
  if r is null then raise exception 'FAIL no resident to test with'; end if;

  -- enter bed lease (trigger must NOT fire), then leave it
  update public.resident set placement_type = 'bed_lease' where id = r;
  select count(*) into n from public.system_alert where context_key = 'sba_required_bed_lease_exit_' || r;
  if n <> 0 then raise exception 'FAIL alert raised on entering bed lease'; end if;

  update public.resident set placement_type = 'in_house' where id = r;
  select count(*) into n from public.system_alert where context_key = 'sba_required_bed_lease_exit_' || r and resolved_at is null;
  if n <> 1 then raise exception 'FAIL expected 1 open alert, got %', n; end if;

  -- a second save and an unrelated edit raise nothing more
  update public.resident set placement_type = 'in_house' where id = r;
  update public.resident set first_name = first_name where id = r;
  select count(*) into n from public.system_alert where context_key = 'sba_required_bed_lease_exit_' || r;
  if n <> 1 then raise exception 'FAIL duplicate after re-save, got %', n; end if;

  -- resolved stays resolved: no function re-raises it
  update public.system_alert set resolved_at = now() where context_key = 'sba_required_bed_lease_exit_' || r;
  perform public.sync_revised_sba_alerts();
  select count(*) into n from public.system_alert where context_key = 'sba_required_bed_lease_exit_' || r and resolved_at is null;
  if n <> 0 then raise exception 'FAIL re-raised after resolve'; end if;

  raise exception 'ALL CHECKS PASSED (rolled back on purpose)';
end
$t$;

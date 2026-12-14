-- The same probes run before the migration, with the switch OFF after it, and after the rollback: the three outputs must be identical
-- where the switch is off. Each line is "seat: action -> result". Run inside a transaction that is rolled back.
create or replace function public.proof_probes() returns table (probe text) language plpgsql as $$
declare r text; n bigint;
  ova uuid := 'a0000000-0000-0000-0000-00000000000a'; ovb uuid := 'a0000000-0000-0000-0000-00000000000b';
  tl uuid := 'c0000000-0000-0000-0000-000000000001'; prim uuid := 'd0000000-0000-0000-0000-000000000001';
  hd uuid := 'e0000000-0000-0000-0000-000000000001'; ex uuid := 'e0000000-0000-0000-0000-000000000002'; cg uuid := 'e0000000-0000-0000-0000-000000000003';
begin
  set local role authenticated;
  perform public.as_user(ova);
  probe := 'overseer A: upload to her own repair task folder -> ' || public.try($q$insert into storage.objects (bucket_id, name) values ('walkthrough-photos','aaaa0000-0000-0000-0000-000000000001/5b000000-0000-0000-0000-0000000000a1.jpg')$q$); return next;
  probe := 'overseer A: upload to the care-home-files bucket (Jackee path) -> ' || public.try($q$insert into storage.objects (bucket_id, name) values ('care-home-files','aaaa0000-0000-0000-0000-000000000001/1700-photo.jpg')$q$); return next;
  probe := 'overseer A: read the stored photo of her own repair task -> ' || public.cnt($q$select count(*) from storage.objects where name like 'aaaa0000-0000-0000-0000-000000000001/%'$q$); return next;
  probe := 'overseer A: read ovB''s stored photo -> ' || public.cnt($q$select count(*) from storage.objects where name like 'aaaa0000-0000-0000-0000-000000000002/%'$q$); return next;
  probe := 'overseer A: change a walkthrough task title -> ' || public.try($q$update public.task set title = 'x' where id = 'aaaa0000-0000-0000-0000-000000000001'$q$); return next;
  probe := 'overseer A: set her own repair task straight to approved -> ' || public.try($q$update public.task set status = 'approved' where id = 'aaaa0000-0000-0000-0000-000000000001'$q$); return next;
  perform public.as_user(prim);
  probe := 'Primary: upload to his forwarded repair folder -> ' || public.try($q$insert into storage.objects (bucket_id, name) values ('walkthrough-photos','aaaa0000-0000-0000-0000-000000000005/5b000000-0000-0000-0000-0000000000b1.jpg')$q$); return next;
  probe := 'Primary: close his forwarded repair with maintenance_close -> ' || coalesce(public.js($q$select public.maintenance_close('aaaa0000-0000-0000-0000-000000000005','done',null)$q$)::text, 'null'); return next;
  perform public.as_user(tl);
  probe := 'team lead: read the photo of a forwarded repair -> ' || public.cnt($q$select count(*) from storage.objects where name like 'aaaa0000-0000-0000-0000-000000000005/%'$q$); return next;
  probe := 'team lead: read the photo of a self-handled repair -> ' || public.cnt($q$select count(*) from storage.objects where name like 'aaaa0000-0000-0000-0000-000000000001/%'$q$); return next;
  perform public.as_user(hd);
  probe := 'home director: change a walkthrough task title -> ' || public.try($q$update public.task set title = 'x' where id = 'aaaa0000-0000-0000-0000-000000000001'$q$); return next;
  probe := 'home director: approve a walkthrough task -> ' || public.try($q$update public.task set status = 'approved' where id = 'aaaa0000-0000-0000-0000-000000000001'$q$); return next;
  perform public.as_user(ex);
  probe := 'executive: approve a walkthrough task -> ' || public.try($q$update public.task set status = 'approved' where id = 'aaaa0000-0000-0000-0000-000000000001'$q$); return next;
  perform public.as_user(cg);
  probe := 'caregiver: upload to a repair task folder -> ' || public.try($q$insert into storage.objects (bucket_id, name) values ('walkthrough-photos','aaaa0000-0000-0000-0000-000000000001/5b000000-0000-0000-0000-0000000000c1.jpg')$q$); return next;
  reset role;
end $$;
grant execute on function public.proof_probes() to public;

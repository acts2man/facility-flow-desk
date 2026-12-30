-- Checks: dry run writes nothing; warning not block; swap; move to empty bed; wrong home refused; non-editor refused; assignment count unchanged.
grant select, update, insert, delete on all tables in schema public to authenticated;
set role authenticated;
select set_config('test.uid','99999999-0000-0000-0000-000000000001',false), set_config('test.role','lead',false);
do $$
declare r jsonb; n0 int; fac uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
begin
  select count(*) into n0 from public.assignment;
  -- dry run: man into the women's room bed B (empty) -> move with a warning, nothing written
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003',true);
  assert (r->>'ok')::boolean and r->>'kind'='move' and jsonb_array_length(r->'warnings')=1, 'dry run warns: '||r;
  assert (select bed_id from public.assignment where id='30000000-0000-0000-0000-000000000001')='10000000-0000-0000-0000-000000000001', 'dry run wrote';
  assert jsonb_array_length(public.home_room_log(fac))=0, 'dry run logged';
  -- real move (warning does not block)
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003',false,'move',null,'10000000-0000-0000-0000-000000000001');
  assert (r->>'ok')::boolean, 'move failed '||r;
  assert (select bed_id from public.assignment where id='30000000-0000-0000-0000-000000000001')='10000000-0000-0000-0000-000000000003';
  -- swap: woman (bed A room 2) with man (now bed B room 2)... use room 1 bed: woman -> room1 bed A is empty now, so move; then swap back
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000003',false,'swap','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002');
  assert (r->>'ok')::boolean and r->>'kind'='swap', 'swap '||r;
  assert (select bed_id from public.assignment where id='30000000-0000-0000-0000-000000000001')='10000000-0000-0000-0000-000000000002', 'swap other side';
  assert jsonb_array_length(public.home_room_log(fac))=3, 'log rows (1 move + 2 swap)';
  assert (select count(*) from public.assignment)=n0, 'assignment rows changed';
  assert (select count(*) from public.assignment where status='active')=2, 'active count changed';
  -- confirmed kind must still match: a stale 'move' preview against a now-occupied bed is refused, nothing written
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002',false,'move',null,'10000000-0000-0000-0000-000000000002');
  assert not (r->>'ok')::boolean, 'stale kind should be refused '||r;
  -- confirm without a preview, null dry run, wrong swap partner: all refused, nothing written
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',false);
  assert not (r->>'ok')::boolean, 'confirm without preview';
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',null);
  assert (r->>'ok')::boolean and (r->>'dry_run')::boolean, 'null dry run must preview '||r::text;
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003',false,'swap','20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002');
  assert not (r->>'ok')::boolean, 'wrong partner/from must be refused';
  -- tentative lead hold on the target bed: warning, not a block
  insert into public.lead(target_bed_id,status) values ('10000000-0000-0000-0000-000000000001','decision');
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',true);
  assert (r->>'ok')::boolean and r::text like '%tentative hold%', 'hold warning '||r::text;
  delete from public.lead;
  -- reserved / out-of-service bed refused
  update public.bed set status='maintenance' where id='10000000-0000-0000-0000-000000000001';
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',true);
  assert not (r->>'ok')::boolean, 'maintenance bed must be refused';
  update public.bed set status='occupied' where id='10000000-0000-0000-0000-000000000001';
  -- bed.status and the resident's copied bed/room fields after the swap
  assert (select count(*) from public.bed where id in ('10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000003') and status='occupied')=2, 'bed status after swap';
  assert (select assigned_bed_id from public.resident where id='20000000-0000-0000-0000-000000000001')='10000000-0000-0000-0000-000000000002', 'resident copy';
  -- resident with no assignment, other-home bed, same bed
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001',true);
  assert not (r->>'ok')::boolean, 'unplaced resident should be refused';
  r := public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000009',true);
  assert not (r->>'ok')::boolean, 'other-home bed should be refused';
  assert jsonb_array_length((public.home_room_occupants(fac))->'unplaced')=1, 'unplaced list';
  perform set_config('test.role','none',false);
  begin perform public.home_room_move(fac,'20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',true); assert false, 'non-editor allowed';
  exception when insufficient_privilege then null; end;
  raise notice 'ALL PASS';
end $$;
reset role;

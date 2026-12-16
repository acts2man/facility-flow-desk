-- OVERSEER COVER, LIVE ROLLED-BACK PROOF, part 1: scratch objects (all TEMP, all gone at the end) and the probe helpers.
-- Nothing here is permanent: the whole batch ends in one planned error (SQLSTATE P0777) and rolls back.
-- COMMIT GUARD: a deferred trigger that refuses COMMIT, so a batch that somehow reaches the end of the transaction cannot persist anything.
set local lock_timeout = '3s';
set local statement_timeout = '100s';
create temp table commit_guard (x int);
create function pg_temp.refuse_commit() returns trigger language plpgsql as $$ begin raise exception 'COMMIT BLOCKED: the overseer-cover proof must never commit' using errcode = 'P0778'; end $$;
create constraint trigger commit_guard_t after insert on commit_guard deferrable initially deferred for each row execute function pg_temp.refuse_commit();
insert into commit_guard values (1);
create temp table rep (ord serial, line text);
create temp table pr_t (stage text, seat text, k text, v text);
create temp table seats (label text primary key, uid uuid, home uuid, res uuid, role text);
create temp table seat_homes (label text, home uuid);
create temp table texts (k text primary key, body text, want_md5 text);
create temp table snap (tag text, k text, v text);

create function pg_temp.say(t text) returns void language sql as $$ insert into pg_temp.rep (line) values (t) $$;
create function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into pg_temp.rep (line) values (case when coalesce(p_ok, false) then 'PASS ' else 'FAIL ' end || p_name || case when coalesce(p_ok, false) or p_detail is null then '' else '  <<< ' || left(p_detail, 400) end) $$;
create function pg_temp.rec(p_stage text, p_seat text, p_k text, p_v text) returns void language sql as $$ insert into pg_temp.pr_t values (p_stage, p_seat, p_k, p_v) $$;

-- Run ONE statement as a real login (claim + database role authenticated). Write probes are undone at once (P0099 subtransaction).
create function pg_temp.pr(p_uid uuid, p_sql text, p_write boolean default false) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  set local role authenticated;
  begin
    execute p_sql into v;
    if p_write then raise exception 'undo' using errcode = 'P0099'; end if;
  exception when sqlstate 'P0099' then null; when others then v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

-- every probe, for every seat (or one seat), stored under a stage name
create function pg_temp.run_probes(p_stage text, p_only text default null) returns void language plpgsql as $$
declare s record; a record; b record; ra uuid; rb uuid; ha uuid; hb uuid; ua uuid;
begin
  select uid, home, res into a from pg_temp.seats where label = 'A';
  select uid, home, res into b from pg_temp.seats where label = 'B';
  ua := a.uid; ra := a.res; ha := a.home; rb := b.res; hb := b.home;
  for s in select * from pg_temp.seats where p_only is null or label = p_only order by label loop
    perform pg_temp.rec(p_stage, s.label, 'resident_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.resident'));
    perform pg_temp.rec(p_stage, s.label, 'medication_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.medication'));
    perform pg_temp.rec(p_stage, s.label, 'medication_A', pg_temp.pr(s.uid, format('select count(*)::text from public.medication where resident_id = %L', ra)));
    perform pg_temp.rec(p_stage, s.label, 'medlog_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.medication_log'));
    perform pg_temp.rec(p_stage, s.label, 'invoice_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.accounting_invoice'));
    perform pg_temp.rec(p_stage, s.label, 'note_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.resident_note'));
    perform pg_temp.rec(p_stage, s.label, 'staffdir_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.staff_directory'));
    perform pg_temp.rec(p_stage, s.label, 'sched_rows', pg_temp.pr(s.uid, 'select count(*)::text from public.schedule_assignment_overseer'));
    perform pg_temp.rec(p_stage, s.label, 'level', pg_temp.pr(s.uid, 'select coalesce(public.medication_access_level(), ''-'')'));
    perform pg_temp.rec(p_stage, s.label, 'my_access', pg_temp.pr(s.uid, $q$select coalesce((select string_agg(h->>'home_number', ',' order by h->>'home_number') from jsonb_array_elements(public.overseer_portal_my_access()->'homes') h), '') || '|' || (public.overseer_portal_my_access()->>'is_overseer') || '|' || (public.overseer_portal_my_access()->>'is_leadership')$q$));
    perform pg_temp.rec(p_stage, s.label, 'today_homes', pg_temp.pr(s.uid, $q$select coalesce((select string_agg(h->>'home_number', ',' order by h->>'home_number') from jsonb_array_elements(public.overseer_today(null::uuid)->'homes') h), '')$q$));
    perform pg_temp.rec(p_stage, s.label, 'today_A', pg_temp.pr(s.uid, format('select (public.overseer_today(%L::uuid)->>''ok'')', ha)));
    perform pg_temp.rec(p_stage, s.label, 'today_B', pg_temp.pr(s.uid, format('select (public.overseer_today(%L::uuid)->>''ok'')', hb)));
    perform pg_temp.rec(p_stage, s.label, 'sched_homes', pg_temp.pr(s.uid, 'select coalesce((select string_agg(x::text, '','' order by x::text) from unnest(public.overseer_schedule_homes()) x), ''-'')'));
    perform pg_temp.rec(p_stage, s.label, 'tasks_of_A', pg_temp.pr(s.uid, format('select count(*)::text from public.task where assigned_to = %L or reviewer_id = %L', ua, ua)));
    perform pg_temp.rec(p_stage, s.label, 'wlist_A', pg_temp.pr(s.uid, format('select (public.walkthrough_list_for_home(%L::uuid, 5)->>''ok'')', ha)));
    perform pg_temp.rec(p_stage, s.label, 'wlist_B', pg_temp.pr(s.uid, format('select (public.walkthrough_list_for_home(%L::uuid, 5)->>''ok'')', hb)));
    perform pg_temp.rec(p_stage, s.label, 'wstart_A', pg_temp.pr(s.uid, format('select (public.walkthrough_start(%L::uuid, null::date, gen_random_uuid())->>''ok'')', ha), true));
    perform pg_temp.rec(p_stage, s.label, 'wstart_B', pg_temp.pr(s.uid, format('select (public.walkthrough_start(%L::uuid, null::date, gen_random_uuid())->>''ok'')', hb), true));
    perform pg_temp.rec(p_stage, s.label, 'med_ins_A', pg_temp.pr(s.uid, format('insert into public.medication (resident_id, medication_name, status) values (%L, ''coverproof'', ''active'') returning ''ok''', ra), true));
    perform pg_temp.rec(p_stage, s.label, 'med_ins_B', pg_temp.pr(s.uid, format('insert into public.medication (resident_id, medication_name, status) values (%L, ''coverproof'', ''active'') returning ''ok''', rb), true));
    if s.label in ('A', 'B', 'C') then
      perform pg_temp.rec(p_stage, s.label, 'med_del_A', pg_temp.pr(s.uid, format('delete from public.medication where resident_id = %L returning ''del''', ra), true));
    end if;
  end loop;
end $$;

-- the four scheduled task makers' dry runs, as the owner role: what they would do. Must be identical at every stage (no cover can double a task).
create function pg_temp.run_gen(p_stage text) returns void language plpgsql as $$
declare v text;
begin
  begin select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) || ':' || count(*) into v from public.overseer_duty_engine(true, public.overseer__today()) x; exception when others then v := 'ERR:' || sqlstate; end;
  perform pg_temp.rec(p_stage, 'GEN', 'duty_engine', v);
  begin select md5(coalesce(string_agg(f.id::text || '=' || coalesce(public.appointment_task_overseer(f.id)::text, '-'), '|' order by f.id), '')) || ':' || count(*) into v from public.facility f where f.facility_type = 'main' and f.status = 'active'; exception when others then v := 'ERR:' || sqlstate; end;
  perform pg_temp.rec(p_stage, 'GEN', 'appointment_overseer', v);
  begin select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) || ':' || count(*) into v from public.generate_past_due_timesheet_tasks(true, public.overseer__today(), now()) x; exception when others then v := 'ERR:' || sqlstate; end;
  perform pg_temp.rec(p_stage, 'GEN', 'past_due', v);
  begin select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) || ':' || count(*) into v from public.generate_birthday_heads_up_tasks(true, public.overseer__today()) x; exception when others then v := 'ERR:' || sqlstate; end;
  perform pg_temp.rec(p_stage, 'GEN', 'birthday_heads_up', v);
end $$;

create function pg_temp.diffs(p_stage text, p_exclude text default null) returns text language sql as $$
  select coalesce(string_agg(x.seat || '.' || x.k || ' ' || coalesce(x.bv, 'null') || '->' || coalesce(x.v, 'null'), '; ' order by x.seat, x.k), '')
  from (select s.seat, s.k, b.v bv, s.v from pg_temp.pr_t s join pg_temp.pr_t b on b.stage = 'before' and b.seat = s.seat and b.k = s.k
         where s.stage = p_stage and s.v is distinct from b.v and (p_exclude is null or s.seat <> p_exclude)) x $$;
create function pg_temp.pv(p_stage text, p_seat text, p_k text) returns text language sql as $$ select v from pg_temp.pr_t where stage = p_stage and seat = p_seat and k = p_k $$;
create function pg_temp.exp_res(p_homes uuid[]) returns bigint language sql as $$
  select count(distinct r.id) from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false and rm.facility_id = any (p_homes) $$;

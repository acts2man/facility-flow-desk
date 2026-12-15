-- SYSTEM_ALERT TASK-LINK LOCK, live rolled-back proof, part 1: scratch objects (all TEMP) and probe helpers.
-- The whole batch ends in one planned error (SQLSTATE P0777) and rolls back. A deferred trigger refuses COMMIT as a second guard.
set local lock_timeout = '3s';
set local statement_timeout = '110s';
create temp table commit_guard (x int);
create function pg_temp.refuse_commit() returns trigger language plpgsql as $$ begin raise exception 'COMMIT BLOCKED: the system_alert proof must never commit' using errcode = 'P0778'; end $$;
create constraint trigger commit_guard_t after insert on commit_guard deferrable initially deferred for each row execute function pg_temp.refuse_commit();
insert into commit_guard values (1);
create temp table rep (ord serial, line text);
create temp table pr_t (stage text, vec text, seat text, v text);
create temp table seats (label text primary key, uid uuid, role text);
create temp table fx (k text primary key, v text);
create function pg_temp.say(t text) returns void language sql as $$ insert into pg_temp.rep (line) values (t) $$;
create function pg_temp.ck(p_name text, p_ok boolean, p_detail text default null) returns void language sql as $$
  insert into pg_temp.rep (line) values (case when coalesce(p_ok, false) then 'PASS ' else 'FAIL ' end || p_name || case when coalesce(p_ok, false) or p_detail is null then '' else '  <<< ' || left(p_detail, 400) end) $$;
create function pg_temp.f(p_k text) returns text language sql as $$ select v from pg_temp.fx where k = p_k $$;

-- Run ONE statement as a signed-in login (claim + role authenticated), or as anon. Write probes are undone at once (P0099).
-- NOTE: this runs the statement from inside a function, so the guard sees an extra call frame (the "trusted code" path). The top-level
-- refusals are proved separately, one statement per call (see assemble.py real_*).
create function pg_temp.pr(p_uid uuid, p_sql text, p_anon boolean default false) returns text language plpgsql as $$
declare v text;
begin
  if p_anon then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('request.jwt.claim.sub', '', true);
    set local role anon;
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', p_uid::text, true);
    set local role authenticated;
  end if;
  begin
    execute p_sql into v;
    raise exception 'undo' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null; when others then v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
  return coalesce(v, 'null');
end $$;

-- forge a resolved alert that points at a victim task, then run the server's resolve_alert_tasks(); report whether the victim got cancelled
create function pg_temp.forge_and_cancel(p_uid uuid, p_victim uuid) returns text language plpgsql as $$
declare v text; st text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  begin
    set local role authenticated;
    insert into public.system_alert (alert_type, alert_domain, severity, title, context_key, task_id, resolved_at, resolved_by, promotable)
      values ('proof_forged', 'task', 'info', 'proof', 'proof:forge:' || gen_random_uuid(), p_victim, now(), 'proof', false);
    reset role;
    begin
      perform public.resolve_alert_tasks();
      select status into st from public.task where id = p_victim;
      v := 'alert ACCEPTED; task is ' || coalesce(st, '?');
    exception when others then v := 'alert ACCEPTED; resolve_alert_tasks() ERRORED ' || sqlstate;
    end;
    raise exception 'undo' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null; when others then reset role; v := 'alert REFUSED ' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;

create function pg_temp.rec(p_stage text, p_vec text, p_seat text, p_v text) returns void language sql as $$ insert into pg_temp.pr_t values (p_stage, p_vec, p_seat, p_v) $$;
-- one line per vector: seat=result ...
create function pg_temp.matrix(p_stage text) returns text language sql as $$
  select string_agg(x.vec || E'\n    ' || x.cells, E'\n' order by x.vec) from (
    select vec, string_agg(seat || '=' || v, '  ' order by case seat when 'OV' then 1 when 'CG' then 2 when 'TL' then 3 when 'HD' then 4 when 'EX' then 5 when 'ACCT' then 6 when 'ADDR' then 7 else 9 end) cells
      from pg_temp.pr_t where stage = p_stage group by vec) x $$;

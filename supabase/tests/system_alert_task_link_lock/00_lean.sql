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

create function pg_temp.matrix(p_stage text) returns text language sql as $$ select ''::text $$;

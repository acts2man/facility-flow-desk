-- LIVE DRY RUN, part 0 of 4: the commit guard and the clocks. NOTHING in this batch is meant to persist.
-- The guard makes "the planned final error never ran" (a cut-off send, a dropped connection) fail the COMMIT instead of committing.
create temp table commit_guard (x int);
create function pg_temp.no_commit() returns trigger language plpgsql as $$
begin raise exception 'COMMIT BLOCKED: the planned final error never ran, so nothing was allowed to commit'; end $$;
create constraint trigger no_commit after insert on commit_guard deferrable initially deferred for each row execute function pg_temp.no_commit();
insert into commit_guard values (1);
-- Fail fast instead of queuing behind someone else's lock (and blocking everyone queued behind us).
set local lock_timeout = '3s';
set local statement_timeout = '120s';
create temp table pf_echo (ord serial, k text, v text);

-- LIVE DRY RUN, part 2 of 4: scaffolding. Creates ONLY new objects in a new schema (rbac_t); rolled back with everything else.
-- Same battery as supabase/tests/medication_rbac/20_battery.sql (cases 1-25; 26-27 need a resident who has left and run only on the throwaway cluster),
-- but every id comes from rbac_t.meta, so it acts on REAL residents. The functions marked "shared" are copied from the local proof files by
-- supabase/tests/medication_rbac/live/gen_scaffold.py and compared with them again by rehearse_local.sh, so the two cannot drift.
create schema rbac_t;
grant usage on schema rbac_t to public;
create table rbac_t.meta (k text primary key, v text);
create table rbac_t.pool (ord int primary key, uid uuid not null, email text not null);
create table rbac_t.seat (ord int primary key, label text unique not null, dbrole text not null, prim text, adds jsonb, pass int, uid uuid, email text, home text, note text);
create table rbac_t.res (state text, ord int, label text, case_ord int, case_name text, outcome text, primary key (state, ord, case_ord));
create table rbac_t.log (ord serial, what text, n bigint);
-- The run stores its report here; the BOOTSTRAP raises it from the top level, so the error carries no copy of the statement that produced it.
create temp table rbac_report (txt text);

-- A SOFT deadline well inside the hard caps (statement_timeout 50 s; the tool gives up at 60 s): stop cleanly instead of being cut off.
create function rbac_t.check_deadline(p_where text) returns void language plpgsql as $$
declare started timestamptz := (select t0 from pg_temp.batch_clock); secs numeric;
begin
  secs := extract(epoch from clock_timestamp() - started);
  if secs > 40 then raise exception 'MEDICATION-RBAC STOP: deadline - % s elapsed at "%" (soft limit 40 s; hard statement cap 50 s; the tool gives up at 60 s)', round(secs, 1), p_where; end if;
end $$;

-- shared: m, try, cases, abbr, expected_tokens, token_string, check_expected, try_msg, as_seat, audit_check

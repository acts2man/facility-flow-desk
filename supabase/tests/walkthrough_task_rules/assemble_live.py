#!/usr/bin/env python3
"""Builds the one batch that proves 20261212190600 on LIVE and rolls itself back: helpers + the migration text + 05_live_body.sql + a final DO
that ALWAYS raises, carrying the report in its message. Nothing is kept. Usage: python3 assemble_live.py > batch.sql
Run it through any SQL runner that sends it as ONE call (one implicit transaction). Read the error message: it is the report."""
import os
here = os.path.dirname(os.path.abspath(__file__))
repo = os.path.abspath(os.path.join(here, "..", "..", ".."))
mig = open(os.path.join(repo, "supabase/migrations/20261212190600_walkthrough_task_rules.sql")).read()
body = open(os.path.join(here, "05_live_body.sql")).read()
pre = r"""
create table public.pf_res (n serial, name text, ok boolean, detail text);
create table public.pf_ids (k text primary key, v uuid not null);
grant all on public.pf_res, public.pf_ids to public; grant all on sequence public.pf_res_n_seq to public;
create function public.pf_id(p text) returns uuid language sql stable as $$ select v from public.pf_ids where k = p $$;
create function public.pf_as(p uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), true);
  perform set_config('request.jwt.claims', case when p is null then '{}' else json_build_object('sub', p, 'role', 'authenticated')::text end, true); end $$;
create function public.pf_expect(p_name text, p_got text, p_want text) returns void language sql as
$$ insert into public.pf_res (name, ok, detail) values (p_name, p_got is not distinct from p_want, 'got ' || coalesce(p_got, 'null') || ', want ' || coalesce(p_want, 'null')) $$;
create function public.pf_try(p_sql text) returns text language plpgsql as $$ begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;
create function public.pf_js(p_sql text) returns jsonb language plpgsql as $$ declare r jsonb; begin execute p_sql into r; return r; exception when others then return jsonb_build_object('sqlstate', sqlstate, 'msg', sqlerrm); end $$;
create function public.pf_try_cancel(p_seat text, p_task text) returns text language plpgsql as $$ declare n integer; begin
  perform public.pf_as(public.pf_id(p_seat));
  update public.task set status = 'cancelled' where id = public.pf_id(p_task);
  get diagnostics n = row_count;
  return case when n = 0 then 'no rows' else 'ok' end;
exception when others then return sqlstate; end $$;
create function public.pf_rpc_cancel(p_seat text, p_task text, p_reason text) returns jsonb language plpgsql as $$ begin
  if p_seat = 'nobody' then perform public.pf_as(null); else perform public.pf_as(public.pf_id(p_seat)); end if;
  return public.pf_js(format($q$select public.walkthrough_task_cancel(%L, %L)$q$, public.pf_id(p_task), p_reason)); end $$;
create function public.pf_status(p_task text) returns text language sql as $$ select status from public.task where id = public.pf_id(p_task) $$;
create function public.pf_scope(p_seat text) returns text language plpgsql as $$ begin
  if p_seat = 'nobody' then perform public.pf_as(null); else perform public.pf_as(public.pf_id(p_seat)); end if;
  return public.maintenance_review_scope_ok(public.pf_id('h_a'))::text || '/' || public.maintenance_review_scope_ok(public.pf_id('h_b'))::text || '/' || public.maintenance_review_scope_ok(null)::text; end $$;
create function public.pf_list_count(p_seat text) returns text language plpgsql as $$ declare r jsonb; begin
  perform public.pf_as(public.pf_id(p_seat));
  r := public.pf_js($q$select public.maintenance_repair_list('all')$q$);
  if r ? 'sqlstate' then return r ->> 'sqlstate'; end if;
  return jsonb_array_length(r -> 'repairs')::text; end $$;
grant execute on all functions in schema public to public;
"""
fin = r"""
reset role;
do $$
declare v_report text; v_pass int; v_fail int;
begin
  select count(*) filter (where ok), count(*) filter (where not ok) into v_pass, v_fail from public.pf_res where name not like 'ROW %';
  select string_agg((case when name like 'ROW %' then 'ROW   ' when ok then 'PASS  ' else 'FAIL  ' end) || name || case when name like 'ROW %' or ok then '' else '   [' || detail || ']' end, E'\n' order by n)
    into v_report from public.pf_res;
  raise exception E'ROLLED BACK ON PURPOSE. checks: % pass, % fail\n%', v_pass, v_fail, v_report;
end $$;
"""
print(pre + "\n-- ===== the migration, verbatim =====\n" + mig + "\n-- ===== checks =====\n" + body + fin)

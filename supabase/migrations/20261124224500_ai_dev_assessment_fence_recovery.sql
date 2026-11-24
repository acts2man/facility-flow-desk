-- PostgreSQL regular expressions can extend their match through a nested
-- four-backtick Markdown wrapper, corrupting otherwise valid Claude assessment
-- JSON (observed on TKT-01064 / issue #1133). Extract from the first exact
-- assessment fence to the first newline + closing fence instead.
create or replace function public.ai_dev_extract_assessment_json(p_text text)
returns jsonb language plpgsql stable security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_text text;
  v_marker constant text := '```json care-hub-assessment';
  v_start integer;
  v_end integer;
  v_payload text;
begin
  if p_text is null or length(p_text) > 20000 then return null; end if;
  v_text := replace(p_text, E'\r\n', E'\n');
  v_start := strpos(v_text, v_marker);
  if v_start <= 0 then return null; end if;
  v_text := ltrim(substr(v_text, v_start + length(v_marker)), E' \t\n\r');
  if left(v_text, 1) <> '{' then return null; end if;
  v_end := strpos(v_text, E'\n```');
  if v_end <= 0 then return null; end if;
  v_payload := left(v_text, v_end - 1);
  begin
    return v_payload::jsonb;
  exception when others then
    return null;
  end;
end
$fn$;
revoke all on function public.ai_dev_extract_assessment_json(text) from public, anon, authenticated;
grant execute on function public.ai_dev_extract_assessment_json(text) to service_role;

-- Only swap the specific extraction expression, preserving all existing
-- trusted-sender checks, comment-id deduplication, RLS and audit semantics.
-- Fail rather than editing an unexpected live reducer.
do $patch$
declare
  v_old constant text := $old$(substring(v_text from '```json care-hub-assessment\s*([\s\S]*?)```'))::jsonb$old$;
  v_ddl text;
begin
  select pg_get_functiondef('public.ai_dev_gh_apply_event(text,text,text,jsonb)'::regprocedure) into v_ddl;
  if strpos(v_ddl, v_old) <= 0 then
    raise exception 'assessment reducer changed; refuse unsafe patch';
  end if;
  execute replace(v_ddl, v_old, 'public.ai_dev_extract_assessment_json(v_text)');
end
$patch$;

do $patch$
declare
  v_old constant text := $old$(substring(p_comment_text from '```json care-hub-assessment\s*([\s\S]*?)```'))::jsonb$old$;
  v_ddl text;
begin
  select pg_get_functiondef('public.ai_dev_recover_assessment(integer,bigint,text)'::regprocedure) into v_ddl;
  if strpos(v_ddl, v_old) <= 0 then
    raise exception 'assessment recovery changed; refuse unsafe patch';
  end if;
  execute replace(v_ddl, v_old, 'public.ai_dev_extract_assessment_json(p_comment_text)');
end
$patch$;

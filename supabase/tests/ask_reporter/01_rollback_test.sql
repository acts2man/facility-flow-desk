-- Proof for 20261202100000_ai_dev_talk_to_reporter.sql
--
-- Run AFTER the migration's text, in ONE batch, on live. Always ends in RAISE
-- EXCEPTION, so everything rolls back. Measured 2026-12-02: 11 passed, 0 failed.
--
-- See README.md: this proof omits the `for update` locks the committed function
-- uses, to stay inside the MCP call timeout. The locks were verified separately.

do $proof$
declare
  r jsonb; out text[]:='{}'; pass int:=0; fail int:=0;
  th uuid; tk uuid; ob int; oa int;
begin
  select t.id, tk2.id into th, tk from public.ai_developer_thread t
    join public.support_ticket tk2 on tk2.id=t.ticket_id where tk2.ticket_number='TKT-01055';
  select count(*) into ob from public.ticket_message where ticket_id=tk and not is_internal and metadata ? 'ai_developer_outcome';

  r := public.ai_dev_ask_reporter(th, true);
  if (r->>'dry_run')='true' and (r->>'body') like '%updated 604%' then
    pass:=pass+1; out:=array_append(out,'PASS dry run composed the question verbatim for '||(r->>'reporter_name'));
  else fail:=fail+1; out:=array_append(out,'FAIL dry run: '||left(r::text,120)); end if;
  if (select count(*) from public.ticket_message where ticket_id=tk and not is_internal and metadata ? 'ai_developer_question')=0 then
    pass:=pass+1; out:=array_append(out,'PASS dry run sent nothing');
  else fail:=fail+1; out:=array_append(out,'FAIL dry run sent something'); end if;

  r := public.ai_dev_ask_reporter(th, false);
  if (r->>'asked')='true' then pass:=pass+1; out:=array_append(out,'PASS asked TKT-01055');
  else fail:=fail+1; out:=array_append(out,'FAIL ask: '||left(r::text,120)); end if;

  if (select count(*) from public.ticket_message where ticket_id=tk and not is_internal and metadata ? 'ai_developer_question')=1 then
    pass:=pass+1; out:=array_append(out,'PASS exactly one question the reporter can see');
  else fail:=fail+1; out:=array_append(out,'FAIL question count'); end if;

  select count(*) into oa from public.ticket_message where ticket_id=tk and not is_internal and metadata ? 'ai_developer_outcome';
  if oa = ob then pass:=pass+1; out:=array_append(out,'PASS asking did NOT consume the single outcome reply');
  else fail:=fail+1; out:=array_append(out,'FAIL outcome reply consumed'); end if;

  if (select awaiting_reporter_since is not null from public.ai_developer_thread where id=th) then
    pass:=pass+1; out:=array_append(out,'PASS thread is now waiting on the reporter');
  else fail:=fail+1; out:=array_append(out,'FAIL not waiting'); end if;

  if (select first_response_at is not null from public.support_ticket where id=tk) then
    pass:=pass+1; out:=array_append(out,'PASS first_response_at stamped');
  else fail:=fail+1; out:=array_append(out,'FAIL first_response_at null'); end if;

  r := public.ai_dev_ask_reporter(th, false);
  if (r->>'asked')='false' then pass:=pass+1; out:=array_append(out,'PASS a second ask is refused');
  else fail:=fail+1; out:=array_append(out,'FAIL asked twice'); end if;

  insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal)
  values (tk, 'user', 'Alyssa Kerswell', 'message', 'A re-signed agreement after a rate change. Keep the old one visible.', false);

  if (select awaiting_reporter_since is null from public.ai_developer_thread where id=th) then
    pass:=pass+1; out:=array_append(out,'PASS the reply stopped the waiting');
  else fail:=fail+1; out:=array_append(out,'FAIL still waiting'); end if;

  if exists (select 1 from public.ai_developer_message where thread_id=th and body like 'The reporter answered:%') then
    pass:=pass+1; out:=array_append(out,'PASS the answer is recorded on the thread');
  else fail:=fail+1; out:=array_append(out,'FAIL answer not recorded'); end if;

  if exists (select 1 from public.ai_developer_reassessment where thread_id=th and completed_at is null) then
    pass:=pass+1; out:=array_append(out,'PASS a reassessment is queued, so the dispatcher resumes the work');
  else fail:=fail+1; out:=array_append(out,'FAIL no reassessment queued'); end if;

  raise exception E'ROLLED BACK\n%\n\npassed=% failed=%', array_to_string(out,E'\n'), pass, fail;
end $proof$;

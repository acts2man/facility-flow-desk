-- Proof for 20261202080000_recover_stalled_runs.sql
--
-- Run AFTER the migration's text, in ONE batch, on live. Always ends in RAISE
-- EXCEPTION, so everything rolls back. Measured 2026-12-02: 7 passed, 0 failed.

do $proof$
declare r jsonb; out text[]:='{}'; pass int:=0; fail int:=0; n0 int; n1 int;
begin
  n0 := jsonb_array_length(public.ai_dev_implement_candidates(20)->'candidates');
  if n0 = 0 then pass:=pass+1; out:=array_append(out,'PASS before recovery the dispatcher sees 0 candidates (the stall)');
  else fail:=fail+1; out:=array_append(out,'FAIL expected 0 before, saw '||n0); end if;

  r := public.ai_dev_recover_stalled_runs(true, 5, 2);
  if (r->>'recovered_count')::int >= 1 then
    pass:=pass+1; out:=array_append(out,'PASS dry run finds '||(r->>'recovered_count')||': '||
      (select string_agg(e->>'ticket',', ' order by e->>'ticket') from jsonb_array_elements(r->'recovered') e));
  else fail:=fail+1; out:=array_append(out,'FAIL dry run: '||r::text); end if;

  if jsonb_array_length(public.ai_dev_implement_candidates(20)->'candidates') = 0 then
    pass:=pass+1; out:=array_append(out,'PASS dry run changed nothing');
  else fail:=fail+1; out:=array_append(out,'FAIL dry run changed state'); end if;

  r := public.ai_dev_recover_stalled_runs(false, 5, 2);
  n1 := jsonb_array_length(public.ai_dev_implement_candidates(20)->'candidates');
  if n1 >= 1 then
    pass:=pass+1; out:=array_append(out,'PASS after recovery the dispatcher sees '||n1||' candidate(s): '||
      coalesce((select string_agg(e->>'ticket_number',', ' order by e->>'ticket_number')
                  from jsonb_array_elements(public.ai_dev_implement_candidates(20)->'candidates') e),''));
  else fail:=fail+1; out:=array_append(out,'FAIL dispatcher still sees 0 after recovery'); end if;

  if not exists (select 1 from public.ai_developer_thread t
                  join public.ai_developer_github_link l on l.thread_id = t.id
                 where l.status='superseded' and coalesce(l.failure,'') like 'Recovered automatically:%'
                   and t.engineering_status <> 'assessed') then
    pass:=pass+1; out:=array_append(out,'PASS every recovered thread is back at engineering_status=assessed');
  else fail:=fail+1; out:=array_append(out,'FAIL engineering_status not reset'); end if;

  if public.ai_dev_link_is_released('Report path review cleared this stopped implementation under the automatic billing policy.')
     and public.ai_dev_link_is_released('Recovered automatically: x')
     and not public.ai_dev_link_is_released('some other failure')
     and not public.ai_dev_link_is_released(null) then
    pass:=pass+1; out:=array_append(out,'PASS the release predicate honours the old reason and the new one, and nothing else');
  else fail:=fail+1; out:=array_append(out,'FAIL release predicate'); end if;

  r := public.ai_dev_recover_stalled_runs(true, 5, 2);
  if (r->>'recovered_count')::int = 0 then pass:=pass+1; out:=array_append(out,'PASS an immediate second sweep recovers nothing');
  else fail:=fail+1; out:=array_append(out,'FAIL second sweep re-recovered'); end if;

  raise exception E'ROLLED BACK PROOF\n%\n\npassed=% failed=%', array_to_string(out,E'\n'), pass, fail;
end $proof$;

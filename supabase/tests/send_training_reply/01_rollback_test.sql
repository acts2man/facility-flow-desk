-- Proof for 20261202070000_send_training_reply.sql
--
-- Run AFTER the migration's text, in ONE batch, on live. Always ends in RAISE
-- EXCEPTION, so everything rolls back. Measured 2026-12-02: 11 passed, 0 failed.

do $proof$
declare
  r jsonb; out text[] := '{}'; pass int := 0; fail int := 0;
  th1045 uuid; th_code uuid; tk1045 uuid; n_pending int;
  good text := 'Nothing is blocked - the CRM already lets accounting correct this. Use Edit Invoice to change the amount on the invoice itself, a Credit Memo if the invoice has already been paid or partly paid, or raise a New Invoice for just the difference. Which one to use is an accounting decision for Nina. Please also check the billing profile rate so the recurring invoices do not repeat the error.';
begin
  select t.id into th1045 from public.ai_developer_thread t join public.support_ticket s on s.id=t.ticket_id where s.ticket_number='TKT-01045';
  select t.id into th_code from public.ai_developer_thread t join public.support_ticket s on s.id=t.ticket_id where s.ticket_number='TKT-01060';
  select id into tk1045 from public.support_ticket where ticket_number='TKT-01045';

  select count(*) into n_pending from public.ai_dev_training_replies_pending();
  if n_pending >= 1 then
    pass:=pass+1; out:=array_append(out,'PASS pending list finds stranded tickets ('||n_pending||'): '||coalesce((select string_agg(ticket_number,', ' order by ticket_number) from public.ai_dev_training_replies_pending()),''));
  else fail:=fail+1; out:=array_append(out,'FAIL pending list empty'); end if;

  begin r := public.ai_dev_send_training_reply(th1045, 'too short', false);
    fail:=fail+1; out:=array_append(out,'FAIL short reply accepted');
  exception when sqlstate '22023' then pass:=pass+1; out:=array_append(out,'PASS short reply refused 22023 (never generated)'); end;

  begin r := public.ai_dev_send_training_reply(th_code, good, false);
    fail:=fail+1; out:=array_append(out,'FAIL a code_change ticket was answered away');
  exception when sqlstate 'P0001' then pass:=pass+1; out:=array_append(out,'PASS code_change refused: finish the work instead'); end;

  r := public.ai_dev_send_training_reply(th1045, good, true);
  if (r->>'dry_run')='true' and (r->>'ticket_number')='TKT-01045'
     and (select status from public.support_ticket where id=tk1045)='open'
     and not exists (select 1 from public.ticket_message where ticket_id=tk1045 and not is_internal and metadata ? 'ai_developer_outcome') then
    pass:=pass+1; out:=array_append(out,'PASS dry run previews for '||coalesce(r->>'reporter_name','?')||' and writes nothing');
  else fail:=fail+1; out:=array_append(out,'FAIL dry run wrote something: '||r::text); end if;

  r := public.ai_dev_send_training_reply(th1045, good, false);
  if (r->>'sent')='true' then pass:=pass+1; out:=array_append(out,'PASS sent to TKT-01045');
  else fail:=fail+1; out:=array_append(out,'FAIL send: '||r::text); end if;

  if (select status from public.support_ticket where id=tk1045)='resolved' then
    pass:=pass+1; out:=array_append(out,'PASS ticket resolved');
  else fail:=fail+1; out:=array_append(out,'FAIL ticket not resolved'); end if;

  if (select count(*) from public.ticket_message where ticket_id=tk1045 and not is_internal and metadata ? 'ai_developer_outcome')=1 then
    pass:=pass+1; out:=array_append(out,'PASS exactly ONE reply the reporter can see');
  else fail:=fail+1; out:=array_append(out,'FAIL public reply count wrong'); end if;

  if (select first_response_at is not null from public.support_ticket where id=tk1045) then
    pass:=pass+1; out:=array_append(out,'PASS first_response_at stamped by stamp_first_response');
  else fail:=fail+1; out:=array_append(out,'FAIL first_response_at still null'); end if;

  if (select count(*) from public.ticket_message where ticket_id=tk1045 and is_internal and body like '%Guidance sent%')=1 then
    pass:=pass+1; out:=array_append(out,'PASS thread status mirrored as an INTERNAL note');
  else fail:=fail+1; out:=array_append(out,'FAIL internal mirror missing'); end if;

  r := public.ai_dev_send_training_reply(th1045, good, false);
  if (r->>'sent')='false' then pass:=pass+1; out:=array_append(out,'PASS second send refused: '||(r->>'reason'));
  else fail:=fail+1; out:=array_append(out,'FAIL second send went out'); end if;

  if not exists (select 1 from public.ai_dev_training_replies_pending() where ticket_number='TKT-01045') then
    pass:=pass+1; out:=array_append(out,'PASS answered ticket leaves the pending list');
  else fail:=fail+1; out:=array_append(out,'FAIL still pending'); end if;

  raise exception E'ROLLED BACK PROOF\n%\n\npassed=% failed=%', array_to_string(out, E'\n'), pass, fail;
end $proof$;

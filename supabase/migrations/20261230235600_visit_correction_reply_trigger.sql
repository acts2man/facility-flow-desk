-- The evaluator's replies to a proof-of-correction email (20261230235500) reach the citation.
-- One AFTER INSERT trigger on communication_message, inbound rows only. It hands the row's thread to
-- facility_visit_correction_reply_task(), which does nothing for any thread that is not a proof-of-correction
-- conversation. A fault there only raises a WARNING: an inbound email is never refused because of this.
set local lock_timeout = '3s';

create or replace function public.facility_visit_correction_on_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.direction = 'inbound' and new.thread_id is not null then
    begin
      perform public.facility_visit_correction_reply_task(new.thread_id, coalesce(new.created_at, now()));
    exception when others then
      raise warning 'facility_visit_correction_on_message: %', sqlerrm;
    end;
  end if;
  return new;
end;
$$;
revoke all on function public.facility_visit_correction_on_message() from public, anon, authenticated;

drop trigger if exists trg_comm_message_visit_correction_reply on public.communication_message;
create trigger trg_comm_message_visit_correction_reply
  after insert on public.communication_message
  for each row when (new.direction = 'inbound')
  execute function public.facility_visit_correction_on_message();

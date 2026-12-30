-- A lead with a restricted or prohibited condition cannot be set to Placed until a Home Director / Executive Director
-- has approved it. Until now this was only a screen rule (stageMoveBlock); a direct write skipped it.
-- Checks the NEW row, so an approver who approves and places in the same update still passes.
-- Writes nothing; touches no billing object.
set local lock_timeout = '3s';

create or replace function public.lead_placed_needs_approval_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.status = 'placed'
     and new.status is distinct from old.status
     and new.screening_result in ('restricted_flagged', 'prohibited_hold')
     and coalesce(new.approval_status, '') <> 'approved'
     and coalesce(current_setting('app.suppress_placement_approval_check', true), '') not in ('on', '1', 'true') then
    raise exception 'This lead has a restricted or prohibited condition and needs approval before it can be placed.'
      using errcode = 'check_violation', hint = 'placement_approval_required';
  end if;
  return new;
end;
$$;

drop trigger if exists lead_placed_needs_approval on public.lead;
create trigger lead_placed_needs_approval
  before update of status on public.lead
  for each row execute function public.lead_placed_needs_approval_guard();

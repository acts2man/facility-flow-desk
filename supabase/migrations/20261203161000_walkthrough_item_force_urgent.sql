-- Overseer portal Slice 2 (S2), migration 1 of 3: walkthrough_item.force_urgent and the trigger that honours it.
-- Contract section 3. Adds one column and one new trigger function. It replaces no Slice 1 function body and edits no Slice 1 migration.
-- Meaning: an item flagged force_urgent is always urgent when it is answered Needs attention or Not met, whatever the client sent.
-- The trigger only ever turns urgent ON for those two statuses; it never turns it off, and it ignores every other item and status.

alter table public.walkthrough_item
  add column if not exists force_urgent boolean not null default false;

-- Contract v1.4/v1.5 section 3: one bucket per item (the later priority-home ranking reads it). Null until the seed sets it.
alter table public.walkthrough_item
  add column if not exists bucket text check (bucket in ('health_safety', 'licensing_compliance', 'other'));

create or replace function public.walkthrough_answer_force_urgent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('needs_attention', 'not_met')
     and exists (select 1 from public.walkthrough_item i where i.id = new.item_id and i.force_urgent) then
    new.urgent := true;
  end if;
  return new;
end $$;
revoke all on function public.walkthrough_answer_force_urgent() from public, anon;

drop trigger if exists trg_walkthrough_answer_force_urgent on public.walkthrough_answer;
create trigger trg_walkthrough_answer_force_urgent
  before insert or update on public.walkthrough_answer
  for each row execute function public.walkthrough_answer_force_urgent();

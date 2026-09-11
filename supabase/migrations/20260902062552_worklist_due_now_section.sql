-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table collections_worklist_item drop constraint if exists cwi_section_check;
alter table collections_worklist_item add constraint cwi_section_check
  check (section in ('overdue','due_now','due_soon','mastercare','remittance'));

comment on column collections_worklist_item.section is
  'due_soon  = before the due date (7/3/1 reminder ladder)
   due_now   = due date has passed but still inside the grace period; no late
               fee yet. A nudge, not a collections call.
   overdue   = past the grace period; late fee applies. Real collections.
   mastercare= Friday batch lane.
   remittance= unmatched remittance lines.';

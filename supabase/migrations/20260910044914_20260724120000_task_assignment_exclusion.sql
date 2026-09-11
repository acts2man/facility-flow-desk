-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Task module — opt a user out of being offered as a task assignee/reviewer.
--
-- IMPORTANT: This migration MUST be applied to the Supabase project BEFORE this
-- change is merged/published. It is additive (a new nullable-defaulted column)
-- and does NOT touch is_active, authentication, permissions, roles, or
-- tab_access. Flagged users remain fully active CRM users everywhere else — the
-- flag only removes them from the Tasks page "Assign to" / "Reviewer" dropdowns.
--
-- No values are seeded here; the flags are set manually.

alter table public.user_profile
  add column if not exists exclude_from_task_assignment boolean not null default false;

comment on column public.user_profile.exclude_from_task_assignment is
  'When true, this user is not offered as an assignee or reviewer in the Tasks
   module. Affects the Tasks page dropdowns ONLY. Does not affect is_active,
   login, permissions, or visibility anywhere else in the CRM.';

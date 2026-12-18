-- Rollback for 20261218130600: remove the guard. The column is left in place (dropping it would lose any label set;
-- drop it by hand only after checking select count(*) from user_profile where display_role_label is not null).
drop trigger if exists trg_user_profile_guard_display_role_label on public.user_profile;
drop function if exists public.guard_user_profile_display_role_label();

-- ROLLBACK for supabase/migrations/20261212053000_user_profile_pin_and_self_edit_guards.sql. Emergency undo; not applied.
--
-- This file lives in supabase/rollbacks/, NOT supabase/migrations/, on purpose (the production applier runs every pending
-- file in supabase/migrations on merge). To use it: copy it to supabase/migrations/ under a version LATER than max(version)
-- in the live ledger (CLAUDE.md section 0A rules 1 and 3), merge, and verify. Break-glass over MCP follows section 0A rule 7.
--
-- RESTORES: update_user_name and update_user_profile_picture to the bodies read from live on 2026-11-30 (no ownership check,
-- unqualified `user_profile`), and removes the PIN-column trigger and its function. Live's original bodies carry CRLF line
-- endings; these are the same text with LF endings, so md5(prosrc) differs from the pre-migration value ONLY by the carriage
-- returns (the proof compares after stripping them). The three existing triggers are untouched. No row, grant or policy changes.
--
-- WHAT ROLLING BACK REOPENS: with the migration in place, update_user_name / update_user_profile_picture are refused unless it is
-- the person themself or an account administrator (can_administer_user_accounts), and the three PIN columns can be changed only by
-- an account administrator. After this file, any signed-in login can again rename or re-photo another person and change those
-- columns (the state live was in before the migration).

create or replace function public.update_user_name(p_user_id uuid, p_first_name text, p_last_name text, p_full_name text default null::text)
 returns jsonb
 language plpgsql
as $function$
begin
  update user_profile
    set first_name = p_first_name, last_name = p_last_name, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;

create or replace function public.update_user_profile_picture(p_user_id uuid, p_profile_picture_url text)
 returns jsonb
 language plpgsql
as $function$
begin
  update user_profile
    set profile_photo_url = p_profile_picture_url, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;

drop trigger if exists trg_user_profile_guard_ssn_pin on public.user_profile;
drop function if exists public.guard_user_profile_ssn_pin_fields();

notify pgrst, 'reload schema';

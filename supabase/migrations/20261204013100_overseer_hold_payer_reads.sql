-- Overseer portal: payer facts for the shared Place on Hold dialog (owner decision 2026-12-04).
--
-- WHY: HoldEventDialog (the staff dialog, now also hers) records which payer a hold belongs to and shows the billing-impact card. It takes the
-- resident's billing profiles as a prop and reads payer_alias itself. An overseer may read neither table (billing_profile / payer_alias select
-- policies use can_read_billing_data(), which she fails), so her holds were saved with no payer (15 such holds exist; they are NOT backfilled).
--
-- WHAT IT DOES: two read-only SECURITY DEFINER functions. They change no policy or view on billing_profile or payer_alias.
--   overseer_resident_payer_profiles(p_resident uuid): for ONE resident she may access (overseer_can_access_resident), returns only
--     id, status, is_primary, payer_type, payer_alias_id, payer_canonical, payer_name. No dollar amount, contact or note column.
--   overseer_payer_aliases(): returns only id, canonical, alias (the payer's display name), for an overseer.
-- Both return ZERO rows for every login that is not an Administrator Overseer, and zero rows for a resident outside her homes.
-- GRANTS: signed-in users only (authenticated, service_role); PUBLIC and anon revoked.
-- NOT RETURNED: pause_logic_type. The dialog uses it only as a fallback after the canonical name; on live (2026-12-04) all 13 payer aliases
-- agree (mastercare_recuperative = recuperative_rules, mastercare_long_term = long_term_rules, every other payer = none).
-- ROLLBACK: supabase/rollbacks/20261204013100_rollback_overseer_hold_payer_reads.sql

create or replace function public.overseer_resident_payer_profiles(p_resident uuid)
returns table (id uuid, status text, is_primary boolean, payer_type text, payer_alias_id uuid, payer_canonical text, payer_name text)
language sql stable security definer set search_path = public as $$
  select bp.id, bp.status, bp.is_primary, bp.payer_type, bp.payer_alias_id, pa.canonical, bp.payer_name
    from public.billing_profile bp
    left join public.payer_alias pa on pa.id = bp.payer_alias_id
   where bp.resident_id = p_resident
     and public.overseer_can_access_resident(p_resident::text)
$$;

create or replace function public.overseer_payer_aliases()
returns table (id uuid, canonical text, alias text)
language sql stable security definer set search_path = public as $$
  select pa.id, pa.canonical, pa.alias
    from public.payer_alias pa
   where public.overseer__is_overseer()
   order by pa.alias
$$;

revoke all on function public.overseer_resident_payer_profiles(uuid) from public, anon;
revoke all on function public.overseer_payer_aliases() from public, anon;
grant execute on function public.overseer_resident_payer_profiles(uuid) to authenticated, service_role;
grant execute on function public.overseer_payer_aliases() to authenticated, service_role;

notify pgrst, 'reload schema';

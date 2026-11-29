-- Rollback for 20261128020000_security_definer_views_audit.sql.
-- Restores, exactly as read from live on 2026-11-28 before the change:
--   * v_active_resident_holds: the ungated owner-rights definition, no reloptions
--   * accounting_corrections_weekly / v_delivery_queue / legacy_import_drift_check: no reloptions
--   * authenticated holds SELECT and MAINTAIN on all four (the ACL entry was authenticated=rm)
--   * public.can_view_resident_holds() is dropped
-- Lives outside supabase/migrations on purpose (a deploy must never run it). The rollback test applies it after the
-- migration inside its rolled-back batch and checks that the fingerprint equals the one taken before.

create or replace view public.v_active_resident_holds as
select h.id as hold_id,
       h.resident_id,
       trim(both from (r.first_name || ' '::text) || r.last_name) as resident_name,
       f.name as facility_name,
       l.name as llc_name,
       h.payer_name,
       h.payer_alias_canonical,
       h.hold_reason,
       h.hold_start,
       h.notes,
       h.discharge_pending_doc,
       round(extract(epoch from now() - h.hold_start) / 3600.0, 1) as hours_out,
       floor(extract(epoch from now() - h.hold_start) / 86400.0) as days_out,
       case
         when (now() - h.hold_start) >= '72:00:00'::interval then 'critical'::text
         when (now() - h.hold_start) >= '24:00:00'::interval then 'escalate'::text
         when (now() - h.hold_start) >= '04:00:00'::interval then 'follow_up'::text
         else 'monitor'::text
       end as follow_up_tier
  from resident_hold_event h
  join resident r on r.id = h.resident_id
  left join facility f on f.id = r.assigned_facility_id
  left join llc l on l.llc_id = r.llc_id
 where h.status = 'active'::text;

alter view public.v_active_resident_holds reset (security_invoker);
alter view public.accounting_corrections_weekly reset (security_invoker);
alter view public.v_delivery_queue reset (security_invoker);
alter view public.legacy_import_drift_check reset (security_invoker);

drop function public.can_view_resident_holds();

revoke all on public.v_active_resident_holds from authenticated;
revoke all on public.accounting_corrections_weekly from authenticated;
revoke all on public.v_delivery_queue from authenticated;
revoke all on public.legacy_import_drift_check from authenticated;
grant select, maintain on public.v_active_resident_holds to authenticated;
grant select, maintain on public.accounting_corrections_weekly to authenticated;
grant select, maintain on public.v_delivery_queue to authenticated;
grant select, maintain on public.legacy_import_drift_check to authenticated;

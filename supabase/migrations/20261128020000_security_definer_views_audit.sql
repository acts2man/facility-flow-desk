-- SECURITY DEFINER views audit (security lane, 2026-11-28).
--
-- A view reads its tables as its OWNER (postgres, BYPASSRLS) unless it is security_invoker. Ten public views
-- were readable by every signed-in login that way. This migration fixes the four that were open by accident
-- and leaves the six that are deliberate, with the reason recorded below.
--
-- WHO CAN READ / WRITE AFTER THIS  (anon: nothing, on all ten, before and after)
--
--   v_delivery_queue                 was: any signed-in login read 4 invoices (resident name, balance, PDF link, payer).
--                                    now: NO signed-in login. service_role / postgres only. security_invoker on.
--                                    Nothing in src/ or any edge function reads it; the one reader is
--                                    notify_delivery_queues() (SECURITY DEFINER, runs as postgres from cron).
--   legacy_import_drift_check        was: any signed-in login read 47 legacy-import invoices (totals, balances).
--                                    now: NO signed-in login. service_role / postgres only. security_invoker on.
--                                    No caller anywhere in the repo; it is a maintenance diagnostic run as owner.
--   accounting_corrections_weekly    was: any signed-in login read who edited or deleted payments / checks, by week (72 rows).
--                                    now: exactly the seats audit_log's own policy lets read audit_log
--                                    (_can_read_audit_log(): platform admin, executive_director, app_manager,
--                                    it_department, compliance_manager); everyone else gets zero rows.
--                                    security_invoker on, so the view FOLLOWS audit_log_read_restricted from now on.
--                                    No caller in the app.
--   v_active_resident_holds          was: any signed-in login read every active hold (resident name, home, LLC, payer, hold
--                                    reason, notes).
--                                    now: primary role executive_director, office_manager, compliance_manager,
--                                    app_manager, accounting_manager, resident_services_coordinator or placement_agent,
--                                    a "Residents" tab grant, or a platform admin with no functional role
--                                    (public.can_view_resident_holds()). That is exactly the rule canAccess applies to
--                                    /residents-on-hold. placement_agent is in it on the owner's instruction (2026-11-28:
--                                    Jose and Mike keep seeing who is on hold); the same pull request adds
--                                    "/residents-on-hold" to ROLE_NAV_ACCESS.placement_agent in src/lib/permissions.js
--                                    (commit 3bc76a3), so the page route and this function agree. The route line is
--                                    frontend only; it is not part of this migration.
--                                    Also readable by service_role, postgres and ai_readonly_reader, which have no login:
--                                    ai-help-assistant reads it with its service client and ai-triage-ticket through
--                                    ai_readonly_query. security_invoker on, so it also follows the resident / hold tables
--                                    when their policies tighten.
--
-- LEFT ALONE ON PURPOSE (a fix here would break a screen, or there is nothing to fix)
--   billing_profile_operational      nine non-money columns, built in 20261123034500 as the narrow door that Dashboard.jsx and
--                                    Pipeline.jsx read for EVERY seat (a caregiver's dashboard calls it). security_invoker
--                                    would send those reads to billing_profile, which only billing seats may read.
--   staff_directory,                 built in 20261126031049 as the non-pay door every staff screen reads
--   staff_role_assignment_directory  (src/lib/staffTables.js). Pay, payment method and tax id are reduced to has_* booleans.
--   staff_editor,                    gated INSIDE the view by can_edit_staff_nonpay() with security_barrier and
--   staff_role_assignment_editor     check_option = cascaded; the only write door for seats that are not pay seats.
--                                    security_invoker would need those seats to pass staff's own policy (can_view_staff_pay()).
--   staff_payroll_adjustment_floor   gated INSIDE the view by can_adjust_staff_pay(staff_id, llc_id); amount and description
--                                    are blanked on extra-day rows.
--   The Supabase linter will keep flagging these six; the rollback test proves each one's gate per seat.
--
-- No table, policy, row or data is touched. Frontend: one line, in src/lib/permissions.js, opens /residents-on-hold to
-- placement_agent (see above); nothing else changes (no caller of v_delivery_queue, legacy_import_drift_check or
-- accounting_corrections_weekly exists; /residents-on-hold is reachable only by the seats above).

-- 1. The page rule for holds, as a function the invoker view can call (batch_c_seat itself is not granted to signed-in roles).
create or replace function public.can_view_resident_holds()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.batch_c_seat(
    array['executive_director','office_manager','compliance_manager','app_manager','accounting_manager','resident_services_coordinator','placement_agent'],
    array['Residents']);
$$;

revoke all on function public.can_view_resident_holds() from public, anon;
grant execute on function public.can_view_resident_holds() to authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ai_readonly_reader') then
    grant execute on function public.can_view_resident_holds() to ai_readonly_reader;
  end if;
end $$;

-- 2. v_active_resident_holds: same 14 columns in the same order; only the WHERE and the security option change.
create or replace view public.v_active_resident_holds
with (security_invoker = true)
as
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
 where h.status = 'active'::text
   and (public.can_view_resident_holds()
        or current_user in ('postgres', 'service_role', 'ai_readonly_reader'));

-- 3. accounting_corrections_weekly: read audit_log as the caller, so audit_log_read_restricted applies.
alter view public.accounting_corrections_weekly set (security_invoker = true);

-- 4. Views with no signed-in caller: run as the caller AND take the signed-in grant away.
alter view public.v_delivery_queue set (security_invoker = true);
alter view public.legacy_import_drift_check set (security_invoker = true);
revoke all on public.v_delivery_queue from authenticated;
revoke all on public.legacy_import_drift_check from authenticated;

-- 5. Signed-in SELECT only (also drops the unused MAINTAIN privilege) on the two views that stay readable.
revoke all on public.accounting_corrections_weekly from authenticated;
grant select on public.accounting_corrections_weekly to authenticated;
revoke all on public.v_active_resident_holds from authenticated;
grant select on public.v_active_resident_holds to authenticated;

-- Self-check: abort the whole migration if the result is not what is claimed above.
do $$
declare
  v text;
  bad text := '';
begin
  foreach v in array array['v_active_resident_holds','accounting_corrections_weekly','v_delivery_queue','legacy_import_drift_check'] loop
    if not coalesce((select 'security_invoker=true' = any (reloptions) from pg_class where oid = ('public.' || v)::regclass), false)
      then bad := bad || v || ' is not security_invoker; '; end if;
  end loop;
  foreach v in array array['v_delivery_queue','legacy_import_drift_check'] loop
    if has_table_privilege('authenticated', 'public.' || v, 'SELECT') then bad := bad || 'authenticated can still read ' || v || '; '; end if;
    if not has_table_privilege('service_role', 'public.' || v, 'SELECT') then bad := bad || 'service_role lost ' || v || '; '; end if;
  end loop;
  foreach v in array array['v_active_resident_holds','accounting_corrections_weekly'] loop
    if not has_table_privilege('authenticated', 'public.' || v, 'SELECT') then bad := bad || 'authenticated lost SELECT on ' || v || '; '; end if;
    if has_table_privilege('authenticated', 'public.' || v, 'INSERT') or has_table_privilege('authenticated', 'public.' || v, 'UPDATE')
       or has_table_privilege('authenticated', 'public.' || v, 'DELETE') then bad := bad || 'authenticated can write ' || v || '; '; end if;
  end loop;
  foreach v in array array['v_active_resident_holds','accounting_corrections_weekly','v_delivery_queue','legacy_import_drift_check'] loop
    if has_table_privilege('anon', 'public.' || v, 'SELECT') then bad := bad || 'anon can read ' || v || '; '; end if;
  end loop;
  if has_function_privilege('anon', 'public.can_view_resident_holds()', 'EXECUTE')
     or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where p.oid = 'public.can_view_resident_holds()'::regprocedure and a.grantee = 0)
    then bad := bad || 'can_view_resident_holds is executable by anon/PUBLIC; '; end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'v_active_resident_holds') <> 14
    then bad := bad || 'v_active_resident_holds column count changed; '; end if;
  if bad <> '' then raise exception 'security definer views audit self-check failed: %', bad; end if;
end $$;

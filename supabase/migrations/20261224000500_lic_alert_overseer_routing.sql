-- LIC 602 / 603 / 625 expiry reminders: route to the home's Administrator Overseer (RSC department when the home has none) and
-- escalate to the Team Leads when a reminder stays open a week. Same rule as the TB test reminders (20261223163000).
--
-- The reminders themselves are still raised, updated and auto-resolved by sync_compliance_system_alerts() (untouched; 30-day window,
-- stages expired / expiring_1/3/7/15/30). This adds one step that runs right after it inside refresh_compliance_alerts():
--   1. ROUTING: each open lic602/603/625 reminder is assigned to the one active Administrator Overseer of the resident's home
--      (appointment_task_home() / appointment_task_overseer(): active Assignment -> Bed -> Room -> Facility; none or two overseers
--      -> unchanged RSC role). Re-checked every run, so a resident moving homes moves the reminder. NO FLOOD for overseers either: of the 273
--      reminders open at the time, 122 belong to an overseer's home (one overseer would have got 48 at once), so at most 10 reminders per
--      overseer move to her per daily run, oldest first; the rest stay with the RSC department until their turn.
--   2. ESCALATION: a reminder open for a week raises one '<form>_escalated_<resident>' alert to the compliance_manager role (Team Leads);
--      it closes with the reminder. NO FLOOD ON DAY ONE: 273 reminders were already open when this was written (270 older than a week),
--      so (a) the week is counted from the later of the reminder's creation and 2026-12-23, i.e. nothing escalates before 2026-12-30, and
--      (b) at most 20 new escalations are raised per daily run, oldest reminders first, so the backlog reaches the Team Leads over about
--      two weeks instead of as one burst.
--   Alert text never carries health detail. Alert Center only (no task, no email), like the existing reminders.
-- refresh_compliance_alerts() is replaced with the live text (including the TB step) plus one guarded call; a failure here never stops
-- the other reminders. EXECUTE on the new function is revoked from everyone; only the daily job (postgres) runs it.

create or replace function public.sync_lic_alert_routing()
 returns text
 language plpgsql
 security definer
 set search_path = public, pg_temp
as $function$
declare
  c_go_live constant timestamptz := timestamptz '2026-12-23 00:00:00-08';
  c_escalate_after constant interval := interval '7 days';
  c_daily_cap constant int := 20;
  c_overseer_cap constant int := 10;
  v_routed int := 0; v_esc int := 0; v_closed int := 0; n int;
begin
  drop table if exists pg_temp._lic_route;
  create temp table _lic_route on commit drop as
  select r.resident_id, public.appointment_task_overseer(public.appointment_task_home(r.resident_id)) as overseer
    from (select distinct sa.resident_id
            from public.system_alert sa
           where sa.alert_domain = 'compliance' and sa.resolved_at is null and sa.resident_id is not null
             and sa.context_key ~ '^lic(602|603|625)_expiry_') r;

  -- Moving a reminder TO an overseer is capped per overseer per run (backlog reaches her over several days, oldest first);
  -- moving one back to the RSC department is never capped.
  with todo as (
    select sa.id, lr.overseer,
           row_number() over (partition by lr.overseer order by sa.created_at, sa.id) as rn
      from public.system_alert sa
      join _lic_route lr on lr.resident_id = sa.resident_id
     where sa.alert_domain = 'compliance' and sa.resolved_at is null
       and sa.context_key ~ '^lic(602|603|625)_expiry_'
       and (sa.assigned_to_user_id is distinct from lr.overseer::text
            or sa.assigned_role is distinct from (case when lr.overseer is null then 'resident_services_coordinator' end)))
  update public.system_alert sa
     set assigned_to_user_id = t.overseer::text,
         assigned_role = case when t.overseer is null then 'resident_services_coordinator' end,
         notify_roles = case when t.overseer is null then array['resident_services_coordinator'] else '{}'::text[] end,
         updated_at = now()
    from todo t
   where sa.id = t.id and (t.overseer is null or t.rn <= c_overseer_cap);
  get diagnostics n = row_count; v_routed := n;

  -- Escalations whose reminder is closed.
  update public.system_alert e
     set resolved_at = now(), resolved_by = 'sync_lic_alert_routing',
         resolved_notes = 'Auto-resolved: reminder closed', updated_at = now()
   where e.alert_domain = 'compliance' and e.resolved_at is null
     and e.context_key ~ '^lic(602|603|625)_escalated_'
     and not exists (select 1 from public.system_alert p
                      where p.alert_domain = 'compliance' and p.resolved_at is null
                        and p.context_key = replace(e.context_key, '_escalated_', '_expiry_'));
  get diagnostics n = row_count; v_closed := n;

  -- Escalate, oldest reminder first, capped.
  insert into public.system_alert
    (alert_domain, alert_type, severity, assigned_role, notify_roles, resident_id, facility_id, llc_id,
     triggered_at, triggered_by_action, context_key, title, description, action_url,
     source_entity_type, source_entity_id, escalation_status)
  select 'compliance', 'lic_form_escalated',
         case when s.alert_type in ('expired','expiring_1','expiring_3') then 'critical' else 'warning' end,
         'compliance_manager', array['compliance_manager'], s.resident_id, s.facility_id, s.llc_id, now(),
         'sync_lic_alert_routing', replace(s.context_key, '_expiry_', '_escalated_'),
         'LIC ' || substr(s.context_key, 4, 3) || ' not renewed — ' || trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,'')),
         'The LIC ' || substr(s.context_key, 4, 3) || ' reminder for this resident has been open for over a week. Follow up so the renewed form is uploaded on the resident''s Compliance tab.',
         '/residents/' || s.resident_id || '?tab=compliance', s.source_entity_type, s.source_entity_id, 'none'
    from (select sa.*
            from public.system_alert sa
           where sa.alert_domain = 'compliance' and sa.resolved_at is null and sa.resident_id is not null
             and sa.context_key ~ '^lic(602|603|625)_expiry_'
             and greatest(sa.created_at, c_go_live) + c_escalate_after <= now()
             and not exists (select 1 from public.system_alert x
                              where x.alert_domain = 'compliance' and x.resolved_at is null
                                and x.context_key = replace(sa.context_key, '_expiry_', '_escalated_'))
           order by sa.created_at, sa.context_key
           limit c_daily_cap) s
    join public.resident res on res.id = s.resident_id
  on conflict (context_key) where resolved_at is null do nothing;
  get diagnostics n = row_count; v_esc := n;

  return 'lic_routing: routed ' || v_routed || ', escalated ' || v_esc || ', escalations closed ' || v_closed;
end;
$function$;

revoke execute on function public.sync_lic_alert_routing() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.refresh_compliance_alerts()
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare a text; b text; c text; d text; e text; f text; g text; h text; i text; j text; k text;
begin
  a := public.generate_compliance_alerts();
  b := public.sync_compliance_system_alerts();
  c := public.sync_income_followup_alerts();
  d := public.sync_motivecare_prep_alerts();
  e := public.sync_revised_sba_alerts();
  f := public.sync_insurance_address_verify_alerts();
  g := public.sync_insurance_renewal_due_alerts();
  h := public.sync_ils_auth_expiry_alerts();
  begin
    i := public.sync_cpr_renewal_alerts();
  exception when others then
    i := 'cpr_renewal: FAILED ' || sqlerrm;
    begin
      perform public.cpr_renewal_job_failed_alert(sqlerrm);
    exception when others then
      i := i || ' (failure alert not written: ' || sqlerrm || ')';
    end;
  end;
  begin
    j := public.sync_tb_test_alerts();
  exception when others then
    j := 'tb_test: FAILED ' || sqlerrm;
  end;
  begin
    k := public.sync_lic_alert_routing();
  exception when others then
    k := 'lic_routing: FAILED ' || sqlerrm;
  end;
  return a||'  ||  '||b||'  ||  '||c||'  ||  '||d||'  ||  '||e||'  ||  '||f||'  ||  '||g||'  ||  '||h||'  ||  '||i||'  ||  '||j||'  ||  '||k;
end; $function$;

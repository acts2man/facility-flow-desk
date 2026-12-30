set local lock_timeout = '3s';
-- Placement and lead-pipeline tasks and their reminders show the person's FULL name (owner request 2026-12-30).
-- Before, these titles carried initials: "Approve placement (RR)", "Lead timer due: Decision (CC)",
-- "Chase placement (C.B.): ...", "MasterCare follow-up (C.B.): ...", and so on.
--
-- Method: each creator below is re-created from its LIVE body (pg_get_functiondef) with only the title expression
-- replaced, and every replacement is asserted to have matched, so a body that drifted aborts the migration instead of
-- silently doing nothing. Grants, owner and search_path are untouched (create or replace keeps them).
-- Creators changed: lead_convert_tasks_open, lead_flag_review_task_trigger, lead_followup_set, lead_sla_sync,
-- mc_lt_followup_sync (follow-up, chase and overdue-alert titles), mc_lt_score_reminder_sync,
-- mc_lt_anthem_task_trigger ("Anthem is active"), placement_approval_tasks_open, placement_decision_notice_open,
-- recup_duty_sync. Payout-queue, wrap-packet and SBA tasks already carry full names.
-- Then open copies are renamed in place, and the open task alerts (due today, overdue, escalated) that quote the old
-- title are updated to match. Task and alert text only; no billing, payment or payout object is touched, no email is sent.
-- Outside emails: none of these tasks or alerts is sent outside the company (reminders go to the assigned staff only).

do $m$
declare
  r record;
  v_def text;
  v_new text;
  v_old text;
  v_cnt int;
  v_edits constant jsonb := jsonb_build_array(
    jsonb_build_object('fn', 'lead_convert_tasks_open', 'edits', jsonb_build_array(
      jsonb_build_array($a$'Convert placed lead to resident (' || v_initials ||$a$,
                        $a$'Convert placed lead to resident (' || regexp_replace(v_name, '\s+', ' ', 'g') ||$a$))),
    jsonb_build_object('fn', 'lead_flag_review_task_trigger', 'edits', jsonb_build_array(
      jsonb_build_array($a$coalesce(nullif(upper(left(btrim(coalesce(l.first_name,'')),1) || left(btrim(coalesce(l.last_name,'')),1)),''),'lead')$a$,
                        $a$coalesce(nullif(btrim(regexp_replace(coalesce(l.first_name,'') || ' ' || coalesce(l.last_name,''), '\s+', ' ', 'g')),''),'lead')$a$))),
    jsonb_build_object('fn', 'lead_followup_set', 'edits', jsonb_build_array(
      jsonb_build_array($a$'Lead follow-up (' || v_initials ||$a$,
                        $a$'Lead follow-up (' || coalesce(nullif(regexp_replace(v_name, '\s+', ' ', 'g'), ''), v_initials) ||$a$))),
    jsonb_build_object('fn', 'lead_sla_sync', 'edits', jsonb_build_array(
      jsonb_build_array($a$' (' || v_init || ')'$a$,
                        $a$' (' || coalesce(regexp_replace(v_name, '\s+', ' ', 'g'), v_init) || ')'$a$))),
    jsonb_build_object('fn', 'mc_lt_followup_sync', 'edits', jsonb_build_array(
      jsonb_build_array($a$'MasterCare follow-up (' || r.initials ||$a$,
                        $a$'MasterCare follow-up (' || coalesce(nullif(regexp_replace(btrim(r.lead_name), '\s+', ' ', 'g'), ''), r.initials) ||$a$),
      jsonb_build_array($a$'Chase placement (' || r.initials ||$a$,
                        $a$'Chase placement (' || coalesce(nullif(regexp_replace(btrim(r.lead_name), '\s+', ' ', 'g'), ''), r.initials) ||$a$),
      jsonb_build_array($a$business days (' || r.initials ||$a$,
                        $a$business days (' || coalesce(nullif(regexp_replace(btrim(r.lead_name), '\s+', ' ', 'g'), ''), r.initials) ||$a$))),
    jsonb_build_object('fn', 'mc_lt_score_reminder_sync', 'edits', jsonb_build_array(
      jsonb_build_array($a$left(coalesce(r.first_name, ''), 1) || '.' || left(coalesce(r.last_name, ''), 1) || '.)'$a$,
                        $a$coalesce(nullif(btrim(regexp_replace(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, ''), '\s+', ' ', 'g')), ''), 'lead') || ')'$a$))),
    jsonb_build_object('fn', 'mc_lt_anthem_task_trigger', 'edits', jsonb_build_array(
      jsonb_build_array($a$'Anthem is active (' || v_ini ||$a$,
                        $a$'Anthem is active (' || coalesce(nullif(regexp_replace(v_name, '\s+', ' ', 'g'), ''), v_ini) ||$a$))),
    jsonb_build_object('fn', 'placement_approval_tasks_open', 'edits', jsonb_build_array(
      jsonb_build_array($a$'Approve placement (' || v_initials ||$a$,
                        $a$'Approve placement (' || coalesce(regexp_replace(v_name, '\s+', ' ', 'g'), v_initials) ||$a$))),
    jsonb_build_object('fn', 'placement_decision_notice_open', 'edits', jsonb_build_array(
      jsonb_build_array($a$end || v_initials || ')'$a$,
                        $a$end || regexp_replace(v_name, '\s+', ' ', 'g') || ')'$a$))),
    jsonb_build_object('fn', 'recup_duty_sync', 'edits', jsonb_build_array(
      jsonb_build_array($a$'Recuperative Care (' || r.initials ||$a$,
                        $a$'Recuperative Care (' || coalesce(nullif(regexp_replace(btrim(r.lead_name), '\s+', ' ', 'g'), ''), r.initials) ||$a$)))
  );
  e jsonb;
  pair jsonb;
begin
  for e in select * from jsonb_array_elements(v_edits) loop
    select count(*) into v_cnt from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = e->>'fn';
    if v_cnt <> 1 then
      raise exception 'expected exactly one public.% , found %', e->>'fn', v_cnt;
    end if;
    select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = e->>'fn';
    v_new := v_def;
    for pair in select * from jsonb_array_elements(e->'edits') loop
      v_old := v_new;
      v_new := replace(v_new, pair->>0, pair->>1);
      if v_new = v_old then
        raise exception 'public.%: expected text not found: %', e->>'fn', pair->>0;
      end if;
    end loop;
    execute v_new;
  end loop;
end
$m$;

-- Open copies: rename the "(initials)" token to the lead's full name. A task is matched to its lead by
-- source_entity_id (lead) or by the /leads/<id> link in its description, and only when the token really is that
-- lead's initials, so nothing else is touched.
do $m$
declare
  t record;
  v_new text;
  v_n int := 0;
begin
  for t in
    select tk.id, tk.title,
           l.first_name, l.last_name,
           btrim(regexp_replace(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, ''), '\s+', ' ', 'g')) as full_name
      from public.task tk
      join public.lead l on l.id = case
             when tk.source_entity_type = 'lead' then tk.source_entity_id
             else nullif(substring(tk.description from '/leads/([0-9a-fA-F-]{36})'), '')::uuid end
     where tk.status not in ('approved', 'cancelled', 'completed', 'closed')
       and tk.title ~ ' \(([A-Z?]{1,3}|[A-Z]\.[A-Z]\.|lead)\)'
  loop
    continue when t.full_name = '';
    v_new := regexp_replace(
               t.title,
               ' \((' || upper(left(btrim(coalesce(t.first_name, '')), 1) || left(btrim(coalesce(t.last_name, '')), 1))
                      || '|' || upper(left(btrim(coalesce(t.first_name, '')), 1)) || '\.' || upper(left(btrim(coalesce(t.last_name, '')), 1)) || '\.'
                      || '|lead)\)',
               ' (' || replace(t.full_name, '\', '\\') || ')');
    if v_new is distinct from t.title then
      update public.task set title = v_new where id = t.id;
      update public.system_alert
         set title = replace(title, t.title, v_new),
             description = replace(coalesce(description, ''), t.title, v_new)
       where resolved_at is null
         and (task_id = t.id or context_key like '%' || t.id::text || '%')
         and (position(t.title in title) > 0 or position(t.title in coalesce(description, '')) > 0);
      v_n := v_n + 1;
    end if;
  end loop;
  raise notice 'renamed % open task(s) to full names', v_n;
end
$m$;

notify pgrst, 'reload schema';

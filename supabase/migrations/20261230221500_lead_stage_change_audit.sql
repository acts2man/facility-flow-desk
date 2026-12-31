-- Lead stage moves now show in the audit log (who, when, old, new).
--
-- Before this, a lead's stage (lead.status) was recorded only in lead_event
-- (written by the pipeline screens), never in audit_log, so /audit-log showed
-- intake edits but not a card moved from one stage to another.
--
-- 1. AFTER UPDATE OF status trigger writes one audit_log row (same shape as
--    lead_intake_audit; a failure raises a WARNING and never blocks the save).
-- 2. Backfill: every earlier lead_event 'stage_change' becomes one audit_log
--    row (occurred_at and actor kept; idempotent through a marker in notes).
-- No lead row, billing table or existing audit row is changed.

create or replace function public.lead_status_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor_id    uuid := public.effective_actor_uuid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_actor_email text;
  v_actor_name  text;
  v_source      text;
begin
  begin
    if v_actor_id is not null then
      select up.email,
             coalesce(
               nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
               nullif(btrim(up.display_name), ''),
               'Unknown User (' || left(up.id::text, 8) || ')'
             )
        into v_actor_email, v_actor_name
        from public.user_profile up
       where up.id = v_actor_id;
      v_source := 'user';
      v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
      v_actor_name  := coalesce(v_actor_name, v_claims ->> 'email', 'Unknown User');
    else
      v_source := 'automation';
      v_actor_name := 'System / Automation';
    end if;

    insert into public.audit_log (
      occurred_at, actor_id, actor_email, actor_name, source,
      event_category, action, entity_type, entity_id, resident_id,
      field_changes, ip_address, user_agent, notes
    ) values (
      now(), v_actor_id, v_actor_email, v_actor_name, v_source,
      'mutation', 'update', 'lead', NEW.id::text, null,
      jsonb_build_object('status', jsonb_build_object('old', to_jsonb(OLD.status), 'new', to_jsonb(NEW.status))),
      nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
      v_headers ->> 'user-agent',
      'Lead stage changed (' || coalesce(OLD.status, '-') || ' to ' || coalesce(NEW.status, '-')
        || ') for lead ' || btrim(coalesce(NEW.first_name, '') || ' ' || coalesce(NEW.last_name, ''))
    );
  exception when others then
    raise warning 'lead_status_audit failed for lead %: % (SQLSTATE %)', NEW.id, sqlerrm, sqlstate;
  end;
  return NEW;
end;
$fn$;

revoke all on function public.lead_status_audit() from public, anon, authenticated;

drop trigger if exists lead_status_audit on public.lead;
create trigger lead_status_audit
  after update of status on public.lead
  for each row
  when (old.status is distinct from new.status)
  execute function public.lead_status_audit();

-- Backfill earlier stage moves from lead_event (idempotent).
insert into public.audit_log (
  occurred_at, actor_id, actor_email, actor_name, source,
  event_category, action, entity_type, entity_id, resident_id,
  field_changes, notes
)
select e.occurred_at,
       up.id,
       up.email,
       case when up.id is null then 'Unknown User'
            else coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                          nullif(btrim(up.display_name), ''),
                          'Unknown User (' || left(up.id::text, 8) || ')') end,
       'user',
       'mutation', 'update', 'lead', e.lead_id::text, null,
       jsonb_build_object('status', jsonb_build_object('old', to_jsonb(e.from_stage), 'new', to_jsonb(e.to_stage))),
       'Lead stage changed (' || coalesce(e.from_stage, '-') || ' to ' || coalesce(e.to_stage, '-')
         || ') for lead ' || btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, ''))
         || ' [from lead history ' || e.id::text || ']'
  from public.lead_event e
  join public.lead l on l.id = e.lead_id
  left join public.user_profile up on up.id::text = e.actor_user_id
 where e.event_type = 'stage_change'
   and not exists (
     select 1 from public.audit_log a
      where a.entity_type = 'lead' and a.notes like '%[from lead history ' || e.id::text || ']'
   );

notify pgrst, 'reload schema';

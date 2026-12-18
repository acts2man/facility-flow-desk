-- MasterCare Long-Term track: starting the track hands the Anthem check to the Resident Services Coordinator,
-- and clearing it tells placement to send the referral (owner, 2026-12-18).
--
--   1. AFTER INSERT on mc_lt_track: one task (task_type 'mc_lt_anthem_verify') per active login holding the
--      resident_services_coordinator role (primary or additional), due the next work day. "Check the Availity portal; if active, move the track to
--      Submit Referral Packet on the lead; if not active, log a follow-up note and tell placement."
--      Assignee = reviewer, so Mark done closes it.
--   2. AFTER UPDATE when stage moves verify_eligibility -> referral_packet: closes any open Anthem task for that lead
--      (approved, "closed automatically") and gives each active placement agent a task "Anthem is active: submit the
--      referral packet" (task_type 'mc_lt_anthem_cleared').
--   The manual "Move to Submit Referral Packet" button is unchanged and works with or without the task.
--   Writes task rows only. No email, no alert, no billing object. A failure here only raises a WARNING and never blocks
--   the track write. Recipients come from the role, never a name.

create unique index if not exists uq_task_mc_lt_anthem_verify_once
  on public.task (source_entity_id, assigned_to) where task_type = 'mc_lt_anthem_verify';
create unique index if not exists uq_task_mc_lt_anthem_cleared_once
  on public.task (source_entity_id, assigned_to) where task_type = 'mc_lt_anthem_cleared';

create or replace function public.mc_lt_anthem_task_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_name text; v_ini text; p record; v_due date;
begin
  begin
    select btrim(coalesce(l.first_name,'') || ' ' || coalesce(l.last_name,'')),
           upper(left(btrim(coalesce(l.last_name,'')), 1)) || '.'
      into v_name, v_ini from public.lead l where l.id = new.lead_id;
    v_due := public.add_work_days((now() at time zone 'America/Los_Angeles')::date, 1);

    if tg_op = 'INSERT' and new.stage = 'verify_eligibility' then
      for p in
        select distinct up.id from public.user_profile up
          join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
         where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
           and (public.normalize_role(fa.assigned_role) = 'resident_services_coordinator'
                or exists (select 1 from jsonb_array_elements_text(
                             case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) x
                            where public.normalize_role(x) = 'resident_services_coordinator'))
      loop
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Verify Anthem eligibility (' || v_ini || ')',
                'Check ' || coalesce(v_name, 'this lead') || ' on the Availity portal. Lead: /leads/' || new.lead_id ||
                E'\nIf Anthem is active: open the lead and move the MasterCare Long-Term track to Submit Referral Packet (placement is told automatically).' ||
                E'\nIf not active: log a follow-up note on the MasterCare Long-Term card and tell the placement agent.',
                'Closes by itself when the track moves to Submit Referral Packet. Mark done also closes it.',
                v_due, 'normal', 'auto', 'mc_lt_anthem_verify', p.id, p.id, 'pending',
                'mc_lt_anthem_verify', new.lead_id, 'resident_services', now())
        on conflict do nothing;
      end loop;
    elsif tg_op = 'UPDATE' and old.stage = 'verify_eligibility' and new.stage = 'referral_packet' then
      update public.task t
         set status = 'approved', closed_at = now(), reviewed_at = now(), last_activity_at = now(),
             review_note = 'Closed automatically: Anthem eligibility was checked and the track moved on.'
       where t.task_type = 'mc_lt_anthem_verify' and t.source_entity_id = new.lead_id
         and t.status in ('pending', 'rework', 'submitted');
      for p in
        select distinct up.id from public.user_profile up
          join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
         where up.is_active and not coalesce(up.exclude_from_task_assignment, false)
           and public.normalize_role(fa.assigned_role) = 'placement_agent'
      loop
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, reviewer_id, status, source_entity_type, source_entity_id,
                                 department, last_activity_at)
        values ('Anthem is active (' || v_ini || '): submit the referral packet',
                'Anthem eligibility is cleared for ' || coalesce(v_name, 'this lead') ||
                '. Upload the referral document and send it from the MasterCare Long-Term card. Lead: /leads/' || new.lead_id,
                'Mark done once the referral packet is sent.',
                (now() at time zone 'America/Los_Angeles')::date, 'normal', 'auto', 'mc_lt_anthem_cleared', p.id, p.id,
                'pending', 'mc_lt_anthem_cleared', new.lead_id, 'placement', now())
        on conflict do nothing;
      end loop;
    end if;
  exception when others then
    raise warning 'mc_lt_anthem_task_trigger failed: %', sqlerrm;
  end;
  return null;
end;
$fn$;

revoke all on function public.mc_lt_anthem_task_trigger() from public, anon, authenticated;

create or replace trigger trg_mc_lt_track_anthem_task_ins after insert on public.mc_lt_track
  for each row execute function public.mc_lt_anthem_task_trigger();
create or replace trigger trg_mc_lt_track_anthem_task_upd after update of stage on public.mc_lt_track
  for each row when (old.stage is distinct from new.stage) execute function public.mc_lt_anthem_task_trigger();

-- Tentative hold: a status on the hold (lead pipeline build 2b, "Tentative card").
--
-- Adds a reason/status to a lead's tentative hold (#911: lead.target_room_id,
-- target_bed_id, expected_move_in_date). Still a NOTE ON THE LEAD only: no
-- assignment, no bed / room / resident write, no effect on occupancy, bookable
-- openings, billing or the room Mismatch flag.
--
-- Before (read from live 2026-10-13, project ntkmjjfjlipdqxkykrtw):
--   * ledger max(version) = 20261012192323; #911's columns, CHECKs and the two
--     triggers (lead_tentative_hold_validate, lead_tentative_hold_audit) live.
--   * public.lead: 38 rows, 1 with a hold. No tentative_status column.
--
-- Changes (nothing existing is dropped):
--   1. lead.tentative_status text NULL, lead.tentative_status_other text NULL.
--   2. CHECKs, every NULL path guarded explicitly:
--        lead_tentative_status_check:        NULL or one of the 8 values below
--        lead_tentative_status_other_check:  'other' -> non-blank free text;
--                                            anything else (NULL incl.) -> NULL
--        lead_tentative_status_requires_room_check: status only with a room
--   3. public.lead_tentative_status_label(text): the display label per value.
--      The 8 values + labels are mirrored in src/lib/tentativeHold.js
--      (TENTATIVE_STATUSES); src/lib/__tests__/tentativeHold.test.js fails if
--      the CHECK, this function and the JS list drift.
--   4. lead_tentative_hold_audit() replaced (CREATE OR REPLACE) so a status
--      change lands in the SAME single audit_log row as the other hold fields;
--      the trigger is re-declared with CREATE OR REPLACE TRIGGER to also fire on
--      the two new columns. Still fail-safe: an audit failure raises a WARNING
--      and never blocks the lead save.
--
-- The three row CHECKs are validated against existing rows when added; live has
-- no tentative_status yet, so every row passes.

alter table public.lead
  add column if not exists tentative_status text,
  add column if not exists tentative_status_other text;

alter table public.lead drop constraint if exists lead_tentative_status_check;
alter table public.lead add constraint lead_tentative_status_check check (
  tentative_status is null
  or tentative_status in (
    'pending_mastercare_approval',
    'pending_discharge',
    'waiting_move_out',
    'waiting_paperwork',
    'move_in_confirmed',
    'pending_loa',
    'pending_transition_plan',
    'other'
  )
);

-- 'other' needs non-blank text; every other status (and NULL) must have none.
-- CASE sends a NULL status to ELSE, and coalesce() keeps the THEN branch from
-- ever evaluating to NULL, so no path can slip through as "unknown".
alter table public.lead drop constraint if exists lead_tentative_status_other_check;
alter table public.lead add constraint lead_tentative_status_other_check check (
  case
    when tentative_status is not null and tentative_status = 'other'
      then coalesce(btrim(tentative_status_other), '') <> ''
    else tentative_status_other is null
  end
);

alter table public.lead drop constraint if exists lead_tentative_status_requires_room_check;
alter table public.lead add constraint lead_tentative_status_requires_room_check check (
  tentative_status is null or target_room_id is not null
);

create or replace function public.lead_tentative_status_label(p_status text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select case p_status
    when 'pending_mastercare_approval' then 'Pending MasterCare Approval'
    when 'pending_discharge'           then 'Pending hospital/SNF discharge'
    when 'waiting_move_out'            then 'Waiting on current resident to move out'
    when 'waiting_paperwork'           then 'Waiting on paperwork/signing'
    when 'move_in_confirmed'           then 'Move-in confirmed'
    when 'pending_loa'                 then 'Pending LOA from payer'
    when 'pending_transition_plan'     then 'Pending approved transition plan'
    when 'other'                       then 'Other'
  end
$fn$;

revoke all on function public.lead_tentative_status_label(text) from public, anon;
grant execute on function public.lead_tentative_status_label(text) to authenticated;

-- Audit: one audit_log row per hold set / changed / cleared, now including the
-- status. Same body as #911 plus the two status columns.
create or replace function public.lead_tentative_hold_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor_id    uuid := auth.uid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_actor_email text;
  v_actor_name  text;
  v_source      text;
  v_had         boolean := false;
  v_has         boolean := NEW.target_room_id is not null;
  v_kind        text;
  v_changes     jsonb := jsonb_build_object();
  v_where       text;
  v_status      text;
begin
  begin
    if TG_OP = 'UPDATE' then
      v_had := OLD.target_room_id is not null;
      if OLD.target_room_id is not distinct from NEW.target_room_id
         and OLD.target_bed_id is not distinct from NEW.target_bed_id
         and OLD.expected_move_in_date is not distinct from NEW.expected_move_in_date
         and OLD.tentative_status is not distinct from NEW.tentative_status
         and OLD.tentative_status_other is not distinct from NEW.tentative_status_other then
        return NEW;
      end if;
    end if;

    if not v_had and not v_has then
      return NEW;
    end if;
    v_kind := case when not v_had then 'set' when not v_has then 'cleared' else 'changed' end;

    if TG_OP = 'UPDATE' then
      if OLD.target_room_id is distinct from NEW.target_room_id then
        v_changes := v_changes || jsonb_build_object('target_room_id', jsonb_build_object('old', OLD.target_room_id, 'new', NEW.target_room_id));
      end if;
      if OLD.target_bed_id is distinct from NEW.target_bed_id then
        v_changes := v_changes || jsonb_build_object('target_bed_id', jsonb_build_object('old', OLD.target_bed_id, 'new', NEW.target_bed_id));
      end if;
      if OLD.expected_move_in_date is distinct from NEW.expected_move_in_date then
        v_changes := v_changes || jsonb_build_object('expected_move_in_date', jsonb_build_object('old', OLD.expected_move_in_date, 'new', NEW.expected_move_in_date));
      end if;
      if OLD.tentative_status is distinct from NEW.tentative_status then
        v_changes := v_changes || jsonb_build_object('tentative_status', jsonb_build_object('old', OLD.tentative_status, 'new', NEW.tentative_status));
      end if;
      if OLD.tentative_status_other is distinct from NEW.tentative_status_other then
        v_changes := v_changes || jsonb_build_object('tentative_status_other', jsonb_build_object('old', OLD.tentative_status_other, 'new', NEW.tentative_status_other));
      end if;
    else
      v_changes := jsonb_build_object(
        'target_room_id',         jsonb_build_object('old', null, 'new', NEW.target_room_id),
        'target_bed_id',          jsonb_build_object('old', null, 'new', NEW.target_bed_id),
        'expected_move_in_date',  jsonb_build_object('old', null, 'new', NEW.expected_move_in_date),
        'tentative_status',       jsonb_build_object('old', null, 'new', NEW.tentative_status),
        'tentative_status_other', jsonb_build_object('old', null, 'new', NEW.tentative_status_other));
    end if;

    if v_has then
      select coalesce(f.name, 'unknown home') || ' Rm ' || coalesce(r.room_number, '?')
             || coalesce(' Bed ' || b.bed_label, ' (room only)')
             || ', expected ' || coalesce(to_char(NEW.expected_move_in_date, 'Mon FMDD, YYYY'), 'date not set')
        into v_where
        from public.room r
        left join public.facility f on f.id = r.facility_id
        left join public.bed b on b.id = NEW.target_bed_id
       where r.id = NEW.target_room_id;
      v_status := case
        when NEW.tentative_status is null then null
        when NEW.tentative_status = 'other' then 'Other: ' || coalesce(NEW.tentative_status_other, '')
        else public.lead_tentative_status_label(NEW.tentative_status)
      end;
      if v_status is not null then
        v_where := coalesce(v_where, '') || ', status ' || v_status;
      end if;
    end if;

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
      v_changes,
      nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
      v_headers ->> 'user-agent',
      'Tentative hold ' || v_kind || ' for lead '
        || btrim(coalesce(NEW.first_name, '') || ' ' || coalesce(NEW.last_name, ''))
        || coalesce(': ' || v_where, '')
    );
  exception when others then
    raise warning 'lead_tentative_hold_audit failed for lead % (op=%): % (SQLSTATE %)',
      NEW.id, TG_OP, sqlerrm, sqlstate;
  end;
  return NEW;
end;
$fn$;

revoke all on function public.lead_tentative_hold_audit() from public, anon;

-- Re-declared in place (no DROP) so it also fires on the two status columns.
create or replace trigger lead_tentative_hold_audit
  after insert or update of target_room_id, target_bed_id, expected_move_in_date,
                            tentative_status, tentative_status_other
  on public.lead
  for each row execute function public.lead_tentative_hold_audit();

comment on column public.lead.tentative_status is
  'Why the tentative hold is still tentative. One of: pending_mastercare_approval, pending_discharge, waiting_move_out, waiting_paperwork, move_in_confirmed, pending_loa, pending_transition_plan, other (labels: public.lead_tentative_status_label; mirrored in src/lib/tentativeHold.js). Only with a target room. Display only.';
comment on column public.lead.tentative_status_other is
  'Free-text status, required (non-blank) when tentative_status = ''other'' and NULL otherwise. Display only.';

-- ─────────────────────────────────────────────────────────────────────────────
-- ROLLBACK (manual; run only with the owner's OK, via a NEW migration file):
--   restore lead_tentative_hold_audit() and its trigger from
--   20261012133304_lead_tentative_hold.sql, then
--   drop function if exists public.lead_tentative_status_label(text);
--   alter table public.lead drop constraint if exists lead_tentative_status_requires_room_check;
--   alter table public.lead drop constraint if exists lead_tentative_status_other_check;
--   alter table public.lead drop constraint if exists lead_tentative_status_check;
--   alter table public.lead drop column if exists tentative_status_other,
--                           drop column if exists tentative_status;
-- ─────────────────────────────────────────────────────────────────────────────

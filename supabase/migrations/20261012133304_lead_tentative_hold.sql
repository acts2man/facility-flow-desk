-- Lead pipeline build 2: a TENTATIVE hold on a target room / bed.
--
-- A lead can name the room (and optionally the bed) it is expected to move
-- into, plus an expected move-in date. The target bed may still be occupied by
-- someone getting ready to move out, so the hold is a NOTE ON THE LEAD only:
--
--   * It never creates an assignment, never writes bed.status, room or
--     resident, and never feeds roster/occupancy counts, billing, bookable
--     openings (src/lib/bookableOpenings.js) or the room Mismatch flag.
--     Placement truth stays Assignment -> Bed -> Room -> Facility.
--   * The Vacancy Tracker shows it while the lead is open and hides it when
--     lead.status is 'placed' or 'closed_lost' (derived on the client from the
--     status; nothing here clears it and no job is added).
--   * Two leads may hold the same bed; nothing blocks it (the UI warns).
--
-- Before (read from live 2026-10-12, project ntkmjjfjlipdqxkykrtw):
--   * public.lead: 38 rows, one trigger (trg_lead_updated -> set_updated_at),
--     RLS policy authenticated_all. No lead -> room/bed column existed (the only
--     lead -> bed link was backfill_plan.incoming_lead_id + bed_id, untouched).
--   * bed.room_id -> room ON DELETE RESTRICT; room.facility_id -> facility
--     ON DELETE RESTRICT; lead.target_facility_id -> facility ON DELETE SET NULL.
--
-- Changes:
--   1. lead.target_room_id (fk room, on delete set null), lead.target_bed_id
--      (fk bed, on delete set null; NULL = room-only hold) and
--      lead.expected_move_in_date (date). Nullable, no backfill.
--   2. CHECKs with explicit NULL guards (no comparison against a NULL member,
--      the #908 lesson):
--        lead_target_bed_requires_room_check:      bed set  -> room set
--        lead_target_room_requires_facility_check: room set -> facility set
--   3. BEFORE INSERT/UPDATE trigger lead_tentative_hold_validate: the bed must
--      sit in that room, and the room's facility must equal
--      lead.target_facility_id. A CHECK cannot read another table, and a
--      composite FK would make a hold block later bed/room edits, so this is a
--      trigger that reads only and refuses with SQLSTATE 23514 (check_violation).
--   4. AFTER INSERT/UPDATE trigger lead_tentative_hold_audit: one audit_log row
--      per hold set / changed / cleared (entity_type 'lead', field_changes =
--      only the hold columns, notes = "Tentative hold set|changed|cleared ...").
--      Actor resolved the same way as record_audit_event() / set_room_type().
--      Fail-safe like record_audit_event(): an audit failure raises a WARNING
--      and never blocks the lead save.
--
-- Not touched: assignment, bed, room, resident, billing, the lead RLS policy,
-- bookable-opening logic, set_room_type, backfill_plan.

alter table public.lead
  add column if not exists target_room_id uuid
    references public.room(id) on delete set null,
  add column if not exists target_bed_id uuid
    references public.bed(id) on delete set null,
  add column if not exists expected_move_in_date date;

alter table public.lead drop constraint if exists lead_target_bed_requires_room_check;
alter table public.lead add constraint lead_target_bed_requires_room_check check (
  target_bed_id is null or target_room_id is not null
);

alter table public.lead drop constraint if exists lead_target_room_requires_facility_check;
alter table public.lead add constraint lead_target_room_requires_facility_check check (
  target_room_id is null or target_facility_id is not null
);

-- Same-facility / same-room rules. Reads room and bed; writes nothing.
create or replace function public.lead_tentative_hold_validate()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_room_facility uuid;
  v_bed_room      uuid;
begin
  if NEW.target_room_id is not null then
    select facility_id into v_room_facility from public.room where id = NEW.target_room_id;
    -- NEW.target_facility_id is non-null here (lead_target_room_requires_facility_check),
    -- but compare with IS DISTINCT FROM so a NULL on either side can never pass.
    if v_room_facility is null or v_room_facility is distinct from NEW.target_facility_id then
      raise exception 'Tentative hold: the room is not in the lead''s target home.'
        using errcode = '23514';
    end if;
  end if;

  if NEW.target_bed_id is not null then
    select room_id into v_bed_room from public.bed where id = NEW.target_bed_id;
    if v_bed_room is null or v_bed_room is distinct from NEW.target_room_id then
      raise exception 'Tentative hold: the bed is not in the chosen room.'
        using errcode = '23514';
    end if;
  end if;

  return NEW;
end;
$fn$;

drop trigger if exists lead_tentative_hold_validate on public.lead;
create trigger lead_tentative_hold_validate
  before insert or update of target_facility_id, target_room_id, target_bed_id
  on public.lead
  for each row execute function public.lead_tentative_hold_validate();

-- Audit: hold set / changed / cleared -> one audit_log row. SECURITY DEFINER
-- because audit_log has no insert policy (append-only, written by definers).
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
begin
  begin
    if TG_OP = 'UPDATE' then
      v_had := OLD.target_room_id is not null;
      if OLD.target_room_id is not distinct from NEW.target_room_id
         and OLD.target_bed_id is not distinct from NEW.target_bed_id
         and OLD.expected_move_in_date is not distinct from NEW.expected_move_in_date then
        return NEW;
      end if;
    end if;

    if not v_had and not v_has then
      return NEW; -- a date alone, with no room, is not a hold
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
    else
      v_changes := jsonb_build_object(
        'target_room_id',        jsonb_build_object('old', null, 'new', NEW.target_room_id),
        'target_bed_id',         jsonb_build_object('old', null, 'new', NEW.target_bed_id),
        'expected_move_in_date', jsonb_build_object('old', null, 'new', NEW.expected_move_in_date));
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
revoke all on function public.lead_tentative_hold_validate() from public, anon;

drop trigger if exists lead_tentative_hold_audit on public.lead;
create trigger lead_tentative_hold_audit
  after insert or update of target_room_id, target_bed_id, expected_move_in_date
  on public.lead
  for each row execute function public.lead_tentative_hold_audit();

comment on column public.lead.target_room_id is
  'TENTATIVE hold: room this lead is expected to move into (lead pipeline build 2). Display only on the Vacancy Tracker while the lead is open: never creates an assignment, never changes bed.status, never counts toward occupancy, openings, billing or the room Mismatch flag. Must be in lead.target_facility_id.';
comment on column public.lead.target_bed_id is
  'TENTATIVE hold: bed within target_room_id (NULL = room-only hold). The bed may still be occupied by someone moving out. Display only; see target_room_id.';
comment on column public.lead.expected_move_in_date is
  'Expected move-in date for the tentative hold (Pacific calendar date). Past + lead still open shows "overdue" on the Vacancy Tracker; nothing is cleared automatically.';

-- ─────────────────────────────────────────────────────────────────────────────
-- ROLLBACK (manual; run only with the owner's OK, via a NEW migration file):
--
--   drop trigger if exists lead_tentative_hold_audit on public.lead;
--   drop trigger if exists lead_tentative_hold_validate on public.lead;
--   drop function if exists public.lead_tentative_hold_audit();
--   drop function if exists public.lead_tentative_hold_validate();
--   alter table public.lead drop constraint if exists lead_target_room_requires_facility_check;
--   alter table public.lead drop constraint if exists lead_target_bed_requires_room_check;
--   alter table public.lead
--     drop column if exists expected_move_in_date,
--     drop column if exists target_bed_id,
--     drop column if exists target_room_id;
-- ─────────────────────────────────────────────────────────────────────────────

-- Duplicate person check for leads and residents (2026-10-29).
--
-- Why: people were created on four client paths with no fuzzy check. The real
-- case: lead "George " / "Cortiz-Chavez" (DOB 1962-05-28) was entered on
-- 2026-10-23 while the same man was already an active resident as
-- "George Cortez " / "Chavez". find_possible_duplicate_residents() scores that
-- pair only 0.665 (middle name typed into first_name, respelled hyphenated
-- last name), below the 0.75 alert threshold.
--
-- What this adds (find_possible_duplicate_residents and
-- trg_flag_duplicate_resident are left exactly as they are):
--   * public.find_possible_duplicate_people(first, last, dob, exclude_kind,
--     exclude_id): one shared search over residents (any status, not
--     soft-deleted) and open leads (not placed / closed_lost, not converted).
--     Names are normalized (trim, collapse spaces, lowercase, strip accents
--     and punctuation); the FIRST first-name token and every last-name part
--     (split on spaces and hyphens) are compared, with the full strings kept
--     as a fallback.
--     strong = both DOBs present AND (exact DOB AND (first token matches
--              exactly or by dmetaphone OR any last-name part matches exactly
--              or by dmetaphone) OR score >= 0.75);
--              a DOB blank on either side: name score alone >= 0.85.
--   * BEFORE INSERT trigger on lead and resident: a strong match with no
--     duplicate_override_reason is refused (check_violation, hint
--     'duplicate_person'). With a reason the row is saved, the strong matches
--     and who/when are stamped server side, and one Administrative note is
--     written (resident_note for residents; appended to lead.notes for leads,
--     which have no note table).
--   * Import escape hatch: set app.suppress_duplicate_check to on/1/true/yes
--     (same pattern as app.suppress_discharge_task).
--   * resident.source_lead_id: the lead a resident was converted from, so the
--     conversion is not stopped by its own (still open) lead.

-- ── Columns ──────────────────────────────────────────────────────────────────
alter table public.lead
  add column if not exists duplicate_override_reason  text,
  add column if not exists duplicate_override_matches jsonb,
  add column if not exists duplicate_override_by      uuid,
  add column if not exists duplicate_override_at      timestamptz;

alter table public.resident
  add column if not exists duplicate_override_reason  text,
  add column if not exists duplicate_override_matches jsonb,
  add column if not exists duplicate_override_by      uuid,
  add column if not exists duplicate_override_at      timestamptz,
  add column if not exists source_lead_id             uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'resident_source_lead_id_fkey') then
    alter table public.resident
      add constraint resident_source_lead_id_fkey
      foreign key (source_lead_id) references public.lead(id) on delete set null;
  end if;
end $$;

comment on column public.lead.duplicate_override_reason is
  'Why the person was saved despite a strong duplicate match (duplicate person check). NULL = no override.';
comment on column public.lead.duplicate_override_matches is
  'The strong matches the duplicate person check found when this row was saved with an override. Stamped by the trigger.';
comment on column public.resident.duplicate_override_reason is
  'Why the person was saved despite a strong duplicate match (duplicate person check). NULL = no override.';
comment on column public.resident.duplicate_override_matches is
  'The strong matches the duplicate person check found when this row was saved with an override. Stamped by the trigger.';
comment on column public.resident.source_lead_id is
  'The lead this resident was converted from. The duplicate person check ignores that lead.';

-- ── Helpers ──────────────────────────────────────────────────────────────────
-- Normalize a name: strip accents, lowercase, drop apostrophes/periods, other
-- punctuation -> space, collapse spaces, trim.
create or replace function public.dup_norm_name(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(
           regexp_replace(
             regexp_replace(
               lower(translate(coalesce(p, ''),
                 'ÁÀÂÄÃÅáàâäãåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÖÕØóòôöõøÚÙÛÜúùûüÑñÇçÝýÿ',
                 'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuNnCcYyy')),
               '[''’`.]', '', 'g'),
             '[^a-z -]', ' ', 'g'),
           '\s+', ' ', 'g'))
$$;

-- Last-name parts: split on spaces and hyphens, drop one-letter parts and
-- name particles (de, la, van, ...) so "De La Cruz" never matches on "de".
create or replace function public.dup_name_parts(p text)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(t.part order by t.ord), '{}'::text[])
  from regexp_split_to_table(public.dup_norm_name(p), '[\s-]+') with ordinality as t(part, ord)
  where length(t.part) >= 2
    and t.part <> all (array['de','del','la','las','los','da','das','do','dos','di','du',
                             'van','von','der','den','le','st','jr','sr','ii','iii','iv'])
$$;

-- Same name scoring as find_possible_duplicate_residents (trigram, dmetaphone
-- 0.85, levenshtein <= 2 -> 0.80), plus exact = 1. Blank -> 0.
create or replace function public.dup_name_score(a text, b text)
returns numeric
language sql
stable
set search_path = public
as $$
  select case
    when coalesce(a, '') = '' or coalesce(b, '') = '' then 0::numeric
    else greatest(
      case when a = b then 1 else 0 end,
      similarity(a, b),
      case when dmetaphone(a) <> '' and dmetaphone(a) = dmetaphone(b) then 0.85 else 0 end,
      case when least(length(a), length(b)) >= 4
            and levenshtein(left(a, 255), left(b, 255)) <= 2 then 0.80 else 0 end
    )::numeric
  end
$$;

-- Exact or dmetaphone match of two single tokens.
create or replace function public.dup_token_hit(a text, b text)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(a, '') <> '' and coalesce(b, '') <> ''
     and (a = b or (dmetaphone(a) <> '' and dmetaphone(a) = dmetaphone(b)))
$$;

-- ── The shared search ────────────────────────────────────────────────────────
create or replace function public.find_possible_duplicate_people(
  p_first        text,
  p_last         text,
  p_dob          date default null,
  p_exclude_kind text default null,
  p_exclude_id   uuid default null)
returns table(
  kind           text,
  id             uuid,
  display_name   text,
  date_of_birth  date,
  status         text,
  home_or_stage  text,
  discharge_date date,
  match_score    numeric,
  match_reasons  text[],
  strong         boolean)
language sql
stable
set search_path = public
as $$
with me as (
  select public.dup_norm_name(p_first)                    as f,
         split_part(public.dup_norm_name(p_first), ' ', 1) as ft,
         public.dup_norm_name(p_last)                     as l,
         public.dup_name_parts(p_last)                    as lp,
         p_dob                                            as d
), people as (
  -- Residents, any status. Home = Assignment -> Bed -> Room -> Facility (the
  -- active assignment, else the latest); assigned_facility_id only when the
  -- resident has no assignment at all.
  select 'resident'::text as kind, r.id, r.first_name, r.last_name, r.date_of_birth,
         r.status, r.discharge_date,
         coalesce(h.name, case when h.has_any is null
                               then (select f.name from facility f where f.id = r.assigned_facility_id) end) as home_or_stage
  from resident r
  left join lateral (
    select f.name, true as has_any
    from assignment a
    join bed b      on b.id = a.bed_id
    join room rm    on rm.id = b.room_id
    join facility f on f.id = rm.facility_id
    where a.resident_id = r.id
    order by (a.status = 'active') desc, coalesce(a.end_date, a.start_date) desc nulls last, a.created_at desc
    limit 1
  ) h on true
  where coalesce(r.is_soft_deleted, false) = false
    and not coalesce(p_exclude_kind = 'resident' and r.id = p_exclude_id, false)
  union all
  -- Open leads. A placed (or converted) lead is covered by its resident.
  select 'lead'::text, ld.id, ld.first_name, ld.last_name, ld.date_of_birth,
         ld.status, null::date,
         case ld.status
           when 'lead'            then 'Lead'
           when 'pre_assessment'  then 'Pre-Assessment'
           when 'full_assessment' then 'Full Assessment'
           when 'facility_tour'   then 'Facility Tour'
           when 'decision'        then 'Decision'
           when 'on_hold_recheck' then 'On Hold – Recheck'
           else initcap(replace(coalesce(ld.status, 'lead'), '_', ' '))
         end
  from lead ld
  where coalesce(ld.status, '') not in ('placed', 'closed_lost')
    and ld.converted_resident_id is null
    and not coalesce(p_exclude_kind = 'lead' and ld.id = p_exclude_id, false)
), cand as (
  select p.*,
         public.dup_norm_name(p.first_name)                    as cf,
         split_part(public.dup_norm_name(p.first_name), ' ', 1) as cft,
         public.dup_norm_name(p.last_name)                     as cl,
         public.dup_name_parts(p.last_name)                    as clp
  from people p
), scored as (
  select c.*, me.f, me.ft, me.l, me.lp, me.d,
    greatest(public.dup_name_score(c.cf, me.f), public.dup_name_score(c.cft, me.ft)) as first_sc,
    greatest(public.dup_name_score(c.cl, me.l),
             coalesce((select max(public.dup_name_score(x, y)) from unnest(c.clp) x, unnest(me.lp) y), 0)) as last_sc,
    public.dup_token_hit(c.cft, me.ft) as first_tok_hit,
    coalesce((select bool_or(public.dup_token_hit(x, y)) from unnest(c.clp) x, unnest(me.lp) y), false) as last_part_hit,
    case
      when me.d is null or c.date_of_birth is null then 0.50
      when c.date_of_birth = me.d then 1.00
      when extract(month from c.date_of_birth) = extract(month from me.d)
       and extract(day   from c.date_of_birth) = extract(day   from me.d) then 0.75
      when extract(year  from c.date_of_birth) = extract(year  from me.d)
       and extract(month from c.date_of_birth) = extract(month from me.d) then 0.70
      when abs(c.date_of_birth - me.d) <= 3 then 0.65
      else 0.00
    end::numeric as dob_sc
  from cand c cross join me
  where me.f <> '' or me.l <> ''
), judged as (
  select s.*,
    round(s.last_sc * 0.40 + s.first_sc * 0.30 + s.dob_sc * 0.30, 3) as score,
    round((s.last_sc * 0.40 + s.first_sc * 0.30) / 0.70, 3)          as name_score
  from scored s
), flagged as (
  select j.*,
    case
      when j.d is not null and j.date_of_birth is not null then
        (j.date_of_birth = j.d and (j.first_tok_hit or j.last_part_hit)) or j.score >= 0.75
      else j.name_score >= 0.85
    end as is_strong
  from judged j
)
select x.kind, x.id,
       btrim(regexp_replace(coalesce(x.first_name, '') || ' ' || coalesce(x.last_name, ''), '\s+', ' ', 'g')),
       x.date_of_birth, x.status, x.home_or_stage, x.discharge_date,
       x.score,
       array_remove(array[
         case when x.cl = x.l and x.l <> '' then 'exact last name'
              when x.last_part_hit then 'last name part matches (' || btrim(x.last_name) || ')'
              when x.last_sc >= 0.80 then 'similar last name (' || btrim(x.last_name) || ')' end,
         case when x.cf = x.f and x.f <> '' then 'exact first name'
              when x.first_tok_hit then 'first name matches (' || btrim(x.first_name) || ')'
              when x.first_sc >= 0.80 then 'similar first name (' || btrim(x.first_name) || ')' end,
         case when x.dob_sc = 1.00 then 'exact DOB'
              when x.d is null or x.date_of_birth is null then 'DOB missing on one record'
              when x.dob_sc >= 0.65 then 'near DOB' end,
         case when x.kind = 'resident' and x.status in ('deceased','discharged','voluntary_left','evicted','archived')
              then 'NOTE: prior record is ' || x.status end
       ], null),
       x.is_strong
from flagged x
where x.score >= 0.55 or x.is_strong
order by x.is_strong desc, x.score desc, 3
limit 10;
$$;

comment on function public.find_possible_duplicate_people(text, text, date, text, uuid) is
  'Duplicate person check (2026-10-29): residents (any status, not soft-deleted) + open leads, scored on normalized first token / last-name parts / DOB. strong = save is refused without an override reason.';

-- One line per match for messages and notes.
create or replace function public.dup_match_list(p_matches jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select string_agg(
           (m->>'display_name')
           || ' (DOB ' || coalesce(m->>'date_of_birth', 'unknown') || ', '
           || case
                when m->>'kind' = 'lead' then 'open lead — ' || coalesce(m->>'home_or_stage', 'lead')
                when m->>'status' = 'active' then 'active resident' || coalesce(' at ' || (m->>'home_or_stage'), '')
                when m->>'status' = 'discharged' then 'discharged' || coalesce(' ' || (m->>'discharge_date'), '')
                                                       || coalesce(' from ' || (m->>'home_or_stage'), '')
                else coalesce(m->>'status', 'unknown') || ' resident' || coalesce(' at ' || (m->>'home_or_stage'), '')
              end || ')',
           '; ' order by ord)
  from jsonb_array_elements(coalesce(p_matches, '[]'::jsonb)) with ordinality as t(m, ord)
$$;

create or replace function public.dup_override_note_text(
  p_matches jsonb, p_reason text, p_actor uuid, p_at timestamptz)
returns text
language sql
stable
set search_path = public
as $$
  select 'Duplicate check overridden '
         || to_char(coalesce(p_at, now()) at time zone 'America/Los_Angeles', 'Mon DD, YYYY')
         || coalesce(' by ' || (select coalesce(nullif(btrim(up.display_name), ''),
                                                nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                                                up.email)
                                from user_profile up where up.id = p_actor), '')
         || E'.\nPossible match: ' || coalesce(public.dup_match_list(p_matches), 'none')
         || E'\nReason given: ' || coalesce(p_reason, '')
$$;

-- ── BEFORE INSERT guard (lead + resident) ───────────────────────────────────
create or replace function public.guard_duplicate_person()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind        text := case when TG_TABLE_NAME = 'lead' then 'lead' else 'resident' end;
  v_source_lead uuid;
  v_matches     jsonb;
  v_reason      text := nullif(btrim(coalesce(NEW.duplicate_override_reason, '')), '');
begin
  if lower(coalesce(current_setting('app.suppress_duplicate_check', true), '')) in ('on', '1', 'true', 'yes') then
    return NEW;
  end if;

  if v_kind = 'resident' then
    v_source_lead := nullif(to_jsonb(NEW)->>'source_lead_id', '')::uuid;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', m.kind, 'id', m.id, 'display_name', m.display_name,
           'date_of_birth', m.date_of_birth, 'status', m.status,
           'home_or_stage', m.home_or_stage, 'discharge_date', m.discharge_date,
           'match_score', m.match_score, 'match_reasons', to_jsonb(m.match_reasons))
           order by m.match_score desc), '[]'::jsonb)
    into v_matches
  from public.find_possible_duplicate_people(NEW.first_name, NEW.last_name, NEW.date_of_birth, v_kind, NEW.id) m
  where m.strong
    and not (m.kind = 'lead' and m.id is not distinct from v_source_lead);

  if jsonb_array_length(v_matches) = 0 then
    -- Nothing was overridden; never keep a stray reason.
    NEW.duplicate_override_reason  := null;
    NEW.duplicate_override_matches := null;
    NEW.duplicate_override_by      := null;
    NEW.duplicate_override_at      := null;
    return NEW;
  end if;

  if v_reason is null then
    raise exception using
      errcode = 'check_violation',
      message = 'Possible duplicate person: ' || public.dup_match_list(v_matches)
                || '. Open the existing record, or confirm this is a different person and give a reason.',
      detail  = v_matches::text,
      hint    = 'duplicate_person';
  end if;

  NEW.duplicate_override_reason  := v_reason;
  NEW.duplicate_override_matches := v_matches;
  NEW.duplicate_override_by      := auth.uid();
  NEW.duplicate_override_at      := now();

  if v_kind = 'lead' then
    -- Leads have no note table: the Administrative note goes on lead.notes.
    NEW.notes := concat_ws(E'\n\n',
                   nullif(btrim(coalesce(NEW.notes, '')), ''),
                   'Administrative note — ' || public.dup_override_note_text(
                     v_matches, v_reason, NEW.duplicate_override_by, NEW.duplicate_override_at));
  end if;

  return NEW;
end;
$$;

-- ── AFTER INSERT note (resident) ─────────────────────────────────────────────
create or replace function public.note_duplicate_override_resident()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into resident_note (resident_id, llc_id, note_type, body, author_user_id, pinned)
  values (NEW.id, NEW.llc_id, 'administrative',
          public.dup_override_note_text(NEW.duplicate_override_matches, NEW.duplicate_override_reason,
                                        NEW.duplicate_override_by, NEW.duplicate_override_at),
          (select up.id from user_profile up where up.id = NEW.duplicate_override_by),
          false);
  return NEW;
end;
$$;

create or replace trigger trg_lead_duplicate_person_guard
  before insert on public.lead
  for each row execute function public.guard_duplicate_person();

create or replace trigger trg_resident_duplicate_person_guard
  before insert on public.resident
  for each row execute function public.guard_duplicate_person();

create or replace trigger trg_resident_duplicate_override_note
  after insert on public.resident
  for each row
  when (NEW.duplicate_override_reason is not null and NEW.duplicate_override_matches is not null)
  execute function public.note_duplicate_override_resident();

-- ── Grants ───────────────────────────────────────────────────────────────────
revoke all on function public.find_possible_duplicate_people(text, text, date, text, uuid) from public, anon;
grant execute on function public.find_possible_duplicate_people(text, text, date, text, uuid) to authenticated, service_role;

revoke all on function public.dup_norm_name(text)             from public, anon;
revoke all on function public.dup_name_parts(text)            from public, anon;
revoke all on function public.dup_name_score(text, text)      from public, anon;
revoke all on function public.dup_token_hit(text, text)       from public, anon;
revoke all on function public.dup_match_list(jsonb)           from public, anon;
revoke all on function public.dup_override_note_text(jsonb, text, uuid, timestamptz) from public, anon;
grant execute on function public.dup_norm_name(text)          to authenticated, service_role;
grant execute on function public.dup_name_parts(text)         to authenticated, service_role;
grant execute on function public.dup_name_score(text, text)   to authenticated, service_role;
grant execute on function public.dup_token_hit(text, text)    to authenticated, service_role;
grant execute on function public.dup_match_list(jsonb)        to authenticated, service_role;
grant execute on function public.dup_override_note_text(jsonb, text, uuid, timestamptz) to authenticated, service_role;

revoke all on function public.guard_duplicate_person()           from public, anon, authenticated;
revoke all on function public.note_duplicate_override_resident() from public, anon, authenticated;

notify pgrst, 'reload schema';

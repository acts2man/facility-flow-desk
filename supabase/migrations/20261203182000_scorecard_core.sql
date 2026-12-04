-- Overseer portal, Slice 2, S3a: scorecard core (database only).
-- Contract: "Slice 2 build contract v1.3", section 4 and section 0, with addenda A1 and A2.
--
--   * Four new tables (scorecard_item, scorecard_item_source, scorecard, scorecard_answer). Row security ON, NO policy and
--     NO grant for anon or authenticated. The browser reaches them only through the functions below.
--   * Every function is SECURITY DEFINER with search_path = public. PUBLIC and anon are revoked; client functions are granted to
--     authenticated, the four INTERNAL ones (and the helpers prefixed overseer__) are not granted to any client role.
--   * Every number that scores a scorecard is READ from public.overseer_rule (created by the S1 migration, applied earlier):
--     score_points, item_bands, min_reason_chars, gap_flag_threshold, combine_rule, late_flags_start_week. None is hard-coded here.
--   * The item list and its walkthrough sources are seeded by the S2 scorecard seed, not here. This file creates no rows.
--   * No stamp number appears in this file; the stamp lives only in the file name.
--   * Reads public.walkthrough / walkthrough_answer / walkthrough_item (Slice 1) and the work-day helpers is_work_day() and
--     prev_work_day_on_or_before(), which already exist: they are created by the recurring-tasks migration on main
--     (the file named recurring_tasks, stamped 20261117, which also seeds public.holidays). Edits none of them.

-- ── 1. tables ───────────────────────────────────────────────────────────────
create table if not exists public.scorecard_item (
  code text primary key,
  scorecard text not null check (scorecard in ('resident', 'facility', 'staff')),
  sort integer not null default 0,
  label text not null,
  kind text not null check (kind in ('rated', 'rating_only')),
  starts_na boolean not null default false,
  active boolean not null default true
);

create table if not exists public.scorecard_item_source (
  scorecard_item_code text not null references public.scorecard_item(code),
  walkthrough_item_code text not null references public.walkthrough_item(code),
  primary key (scorecard_item_code, walkthrough_item_code)
);

create table if not exists public.scorecard (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid references public.facility(id),
  is_practice boolean not null default false,
  overseer_id uuid not null references public.user_profile(id),
  kind text not null check (kind in ('resident', 'facility', 'staff')),
  week_start date not null check (extract(isodow from week_start) = 1),
  client_key uuid not null,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'cancelled')),
  due_date date,
  submitted_at timestamptz,
  basis text not null default 'monday' check (basis in ('monday', 'latest')),
  computed_score numeric(5, 2),
  overseer_score numeric(5, 2),
  gap numeric(5, 2),
  gap_flag boolean not null default false,
  counted_items integer,
  notes text,
  created_at timestamptz not null default now(),
  constraint scorecard_practice_ck check ((is_practice and facility_id is null) or (not is_practice and facility_id is not null)),
  constraint scorecard_notes_len check (char_length(coalesce(notes, '')) <= 2000),
  constraint scorecard_client_key_uk unique (overseer_id, client_key)
);
create unique index if not exists scorecard_one_per_home_kind_week
  on public.scorecard (facility_id, kind, week_start) where not is_practice and status <> 'cancelled';

create table if not exists public.scorecard_answer (
  id uuid primary key default gen_random_uuid(),
  scorecard_id uuid not null references public.scorecard(id) on delete cascade,
  item_code text not null references public.scorecard_item(code),
  rating integer check (rating between 1 and 10),
  status text check (status in ('met', 'needs_attention', 'not_met', 'na')),
  reason text,
  computed_status text check (computed_status in ('met', 'needs_attention', 'not_met')),
  computed_points integer,
  source_answer_ids uuid[] not null default '{}',
  constraint scorecard_answer_reason_len check (char_length(coalesce(reason, '')) <= 300),
  constraint scorecard_answer_one unique (scorecard_id, item_code)
);

alter table public.scorecard_item enable row level security;
revoke all on public.scorecard_item from public, anon, authenticated;
alter table public.scorecard_item_source enable row level security;
revoke all on public.scorecard_item_source from public, anon, authenticated;
alter table public.scorecard enable row level security;
revoke all on public.scorecard from public, anon, authenticated;
alter table public.scorecard_answer enable row level security;
revoke all on public.scorecard_answer from public, anon, authenticated;

-- ── 2. internal helpers (no grant to any client role) ───────────────────────
-- One rule from S1's table. A missing rule is a deployment error, never a silent default.
create or replace function public.overseer__rule(p_key text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  select r.value into v from public.overseer_rule r where r.key = p_key;
  if v is null then raise exception 'overseer_rule % is missing', p_key using errcode = '22023'; end if;
  return v;
end $$;

-- INTERNAL (contract): the scorecard's due date for a week. Interim body; the rhythm builder replaces it later.
create or replace function public.overseer__scorecard_due(p_date date) returns date
language plpgsql stable security definer set search_path = public as $$
begin
  return public.prev_work_day_on_or_before(public.overseer__week_start(p_date) + 4);
end $$;

-- INTERNAL (contract): work days past the due date, counted up to p_on (default today, Pacific).
-- 0 for a due date in a week before the late_flags_start_week rule.
create or replace function public.overseer_late_work_days(p_due date, p_on date default null) returns integer
language plpgsql stable security definer set search_path = public as $$
declare v_on date := coalesce(p_on, public.overseer__today()); v_start date; n integer;
begin
  if p_due is null then return 0; end if;
  v_start := (public.overseer__rule('late_flags_start_week') #>> '{}')::date;
  if public.overseer__week_start(p_due) < v_start then return 0; end if;
  if v_on <= p_due then return 0; end if;
  select count(*)::integer into n
  from generate_series(p_due + 1, least(v_on, p_due + 400), interval '1 day') g(d)
  where public.is_work_day(g.d::date);
  return coalesce(n, 0);
end $$;

-- INTERNAL (contract): the answer that counts for one walkthrough answer. Today that is the Monday answer itself.
create or replace function public.walkthrough_latest_answer(p_answer_id uuid)
returns table (status text, note text, basis text)
language sql stable security definer set search_path = public as $$
  select a.status, a.note, 'monday'::text from public.walkthrough_answer a where a.id = p_answer_id
$$;

-- INTERNAL (contract): runs after a scorecard is submitted. Nothing to do yet.
create or replace function public.overseer__scorecard_after_submit(p_scorecard_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  return;
end $$;

-- The submitted walkthrough a scorecard is computed from (null = none). A real home: any submitted walkthrough for that
-- home and week (latest submitted wins). Practice: the caller's own practice walkthrough for that week.
create or replace function public.overseer__scorecard_walkthrough(p_facility uuid, p_owner uuid, p_week date) returns uuid
language sql stable security definer set search_path = public as $$
  select w.id from public.walkthrough w
  where w.week_start = p_week and w.status = 'submitted'
    and ((p_facility is not null and w.facility_id = p_facility and not w.is_practice)
      or (p_facility is null and w.is_practice and w.overseer_id = p_owner))
  order by w.submitted_at desc nulls last, w.created_at desc limit 1
$$;

-- Prefill rows for one kind from one walkthrough (null walkthrough = every computed value null).
-- Item points = the combine_rule of the points of its sources' answers; N/A answers are left out; unanswered sources count for nothing.
create or replace function public.overseer__scorecard_prefill(p_walkthrough uuid, p_kind text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  pts jsonb := public.overseer__rule('score_points');
  comb text := public.overseer__rule('combine_rule') #>> '{}';
  it record; v_codes text[]; v_labels text[]; v_ids uuid[]; v_status text; v_points integer; v_basis text;
  out_rows jsonb := '[]'::jsonb;
begin
  if comb not in ('worst', 'best') then raise exception 'combine_rule % is not supported', comb using errcode = '22023'; end if;
  for it in select si.code from public.scorecard_item si where si.scorecard = p_kind and si.active order by si.sort, si.code loop
    select coalesce(array_agg(s.walkthrough_item_code order by wi.sort, wi.code), '{}'),
           coalesce(array_agg(wi.label order by wi.sort, wi.code), '{}')
      into v_codes, v_labels
    from public.scorecard_item_source s join public.walkthrough_item wi on wi.code = s.walkthrough_item_code
    where s.scorecard_item_code = it.code;
    v_status := null; v_points := null; v_basis := null; v_ids := '{}';
    if p_walkthrough is not null then
      select x.status, x.p, x.basis into v_status, v_points, v_basis from (
        select l.status, (pts ->> l.status)::integer as p, l.basis
        from public.walkthrough_answer a
        join public.walkthrough_item wi on wi.id = a.item_id
        join public.scorecard_item_source s on s.walkthrough_item_code = wi.code and s.scorecard_item_code = it.code
        cross join lateral public.walkthrough_latest_answer(a.id) l
        where a.walkthrough_id = p_walkthrough and l.status <> 'na' and pts ? l.status
        order by case when comb = 'worst' then (pts ->> l.status)::integer else -(pts ->> l.status)::integer end, l.status
        limit 1) x;
      select coalesce(array_agg(a.id order by a.id), '{}') into v_ids
      from public.walkthrough_answer a
      join public.walkthrough_item wi on wi.id = a.item_id
      join public.scorecard_item_source s on s.walkthrough_item_code = wi.code and s.scorecard_item_code = it.code
      cross join lateral public.walkthrough_latest_answer(a.id) l
      where a.walkthrough_id = p_walkthrough and l.status <> 'na' and pts ? l.status;
    end if;
    out_rows := out_rows || jsonb_build_array(jsonb_build_object(
      'item_code', it.code, 'computed_status', v_status, 'computed_points', v_points,
      'source_codes', to_jsonb(v_codes), 'source_labels', to_jsonb(v_labels), 'basis', v_basis,
      'source_answer_ids', to_jsonb(v_ids)));
  end loop;
  return out_rows;
end $$;

-- Recompute the stored prefill of one scorecard (drafts at start, and again at submit). Never touches the overseer's own entries.
create or replace function public.overseer__scorecard_refresh(p_scorecard_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.scorecard; v_wt uuid; v_rows jsonb;
begin
  select * into s from public.scorecard where id = p_scorecard_id;
  v_wt := public.overseer__scorecard_walkthrough(s.facility_id, s.overseer_id, s.week_start);
  v_rows := public.overseer__scorecard_prefill(v_wt, s.kind);
  insert into public.scorecard_answer (scorecard_id, item_code, status, computed_status, computed_points, source_answer_ids)
  select s.id, e ->> 'item_code', case when si.starts_na then 'na' end, e ->> 'computed_status',
         (e ->> 'computed_points')::integer,
         coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(e -> 'source_answer_ids') x), '{}')
  from jsonb_array_elements(v_rows) e join public.scorecard_item si on si.code = e ->> 'item_code'
  on conflict (scorecard_id, item_code) do update
    set computed_status = excluded.computed_status, computed_points = excluded.computed_points,
        source_answer_ids = excluded.source_answer_ids;
  return jsonb_build_object('no_walkthrough', v_wt is null,
    'prefill', coalesce((select jsonb_agg(e - 'source_answer_ids') from jsonb_array_elements(v_rows) e), '[]'::jsonb));
end $$;

-- The one rule that judges an answer. Returns the blocking code, or null when the answer is complete and consistent.
create or replace function public.overseer__scorecard_item_issue(p_kind text, p_rating integer, p_status text, p_reason text,
                                                                 p_bands jsonb, p_min integer) returns text
language plpgsql immutable security definer set search_path = public as $$
declare v_lo integer; v_hi integer; v_len integer := char_length(btrim(coalesce(p_reason, '')));
begin
  if p_kind = 'rating_only' then
    if p_status is not null then return 'status_not_allowed'; end if;
    if p_rating is null then return 'answer_missing'; end if;
    return null;
  end if;
  if p_status is null then return 'answer_missing'; end if;
  if p_status = 'na' then
    if p_rating is not null then return 'rating_status_disagree'; end if;
    return null;
  end if;
  if p_rating is null then return 'answer_missing'; end if;
  if p_rating < 1 or p_rating > 10 then return 'rating_out_of_range'; end if;
  v_lo := (p_bands -> p_status ->> 0)::integer; v_hi := (p_bands -> p_status ->> 1)::integer;
  if p_rating < v_lo or p_rating > v_hi then
    if v_len = 0 then return 'rating_status_disagree'; end if;
    if v_len < p_min then return 'reason_too_short'; end if;
  end if;
  return null;
end $$;

create or replace function public.overseer__scorecard_msg(p_code text, p_min integer) returns text
language sql immutable security definer set search_path = public as $$
  select case p_code
    when 'answer_missing' then 'This item needs an answer.'
    when 'rating_out_of_range' then 'A rating is a whole number from 1 to 10.'
    when 'rating_status_disagree' then 'The rating and the status do not match. Explain why, or change one of them.'
    when 'reason_too_short' then 'Add a reason of at least ' || p_min || ' characters.'
    when 'status_not_allowed' then 'This item takes a rating only, or the status is not one of the allowed values.'
    when 'unknown_item' then 'This item is not on this scorecard.'
    when 'invalid_value' then 'That value cannot be saved.'
    else 'Check this item.' end
$$;

create or replace function public.overseer__sc_late(s public.scorecard) returns integer
language sql stable security definer set search_path = public as $$
  select public.overseer_late_work_days(s.due_date,
    case when s.status = 'submitted' then (s.submitted_at at time zone 'America/Los_Angeles')::date end)
$$;

create or replace function public.overseer__sc_json(s public.scorecard) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'status', s.status, 'kind', s.kind, 'facility_id', s.facility_id,
    'is_practice', s.is_practice, 'week_start', s.week_start, 'due_date', s.due_date, 'late_work_days', public.overseer__sc_late(s))
$$;

create or replace function public.overseer__sc_scores(s public.scorecard) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('computed', s.computed_score, 'overseer', s.overseer_score, 'gap', s.gap, 'gap_flag', s.gap_flag,
    'counted_items', s.counted_items, 'basis', s.basis,
    'rating_only', coalesce((select jsonb_agg(jsonb_build_object('item_code', a.item_code, 'rating', a.rating) order by i.sort, i.code)
       from public.scorecard_answer a join public.scorecard_item i on i.code = a.item_code
       where a.scorecard_id = s.id and i.kind = 'rating_only' and a.rating is not null), '[]'::jsonb))
$$;

-- ── 3. client functions ─────────────────────────────────────────────────────
create or replace function public.scorecard_items_list(p_kind text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_overseer() or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_kind is not null and p_kind not in ('resident', 'facility', 'staff') then
    raise exception 'Unknown scorecard kind.' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('code', i.code, 'scorecard', i.scorecard, 'sort', i.sort, 'label', i.label, 'kind', i.kind,
      'starts_na', i.starts_na,
      'sources', coalesce((select jsonb_agg(s.walkthrough_item_code order by s.walkthrough_item_code)
                           from public.scorecard_item_source s where s.scorecard_item_code = i.code), '[]'::jsonb))
      order by i.scorecard, i.sort, i.code)
    from public.scorecard_item i where i.active and (p_kind is null or i.scorecard = p_kind)), '[]'::jsonb));
end $$;

create or replace function public.scorecard_start(p_facility_id uuid, p_kind text, p_week_start date, p_client_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.scorecard; r jsonb; v_uid uuid := auth.uid();
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('resident', 'facility', 'staff') then raise exception 'Unknown scorecard kind.' using errcode = '22023'; end if;
  if p_client_key is null or p_week_start is null then raise exception 'Missing request key or week.' using errcode = '22023'; end if;
  if p_facility_id is null then
    if not public.overseer__practice_ok() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not public.overseer__home_ok(p_facility_id) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  -- the same key returns the same scorecard
  select * into s from public.scorecard where overseer_id = v_uid and client_key = p_client_key;
  if not found then
    if extract(isodow from p_week_start) <> 1 then
      return jsonb_build_object('ok', false, 'code', 'wrong_week', 'error', 'A scorecard week starts on a Monday.');
    end if;
    if p_facility_id is not null then
      select * into s from public.scorecard
        where facility_id = p_facility_id and kind = p_kind and week_start = p_week_start and status <> 'cancelled';
      if found then
        return jsonb_build_object('ok', false, 'code', 'already_exists',
          'error', 'There is already a scorecard for this home, kind and week.',
          'scorecard', case when s.overseer_id = v_uid then public.overseer__sc_json(s) end);
      end if;
    end if;
    begin
      insert into public.scorecard (facility_id, is_practice, overseer_id, kind, week_start, client_key, due_date)
      values (p_facility_id, p_facility_id is null, v_uid, p_kind, p_week_start, p_client_key, public.overseer__scorecard_due(p_week_start))
      returning * into s;
    exception when unique_violation then
      select * into s from public.scorecard where overseer_id = v_uid and client_key = p_client_key;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'already_exists', 'error', 'There is already a scorecard for this home, kind and week.');
      end if;
    end;
  end if;
  if s.status = 'draft' then
    r := public.overseer__scorecard_refresh(s.id);
  else
    r := jsonb_build_object('no_walkthrough', public.overseer__scorecard_walkthrough(s.facility_id, s.overseer_id, s.week_start) is null,
      'prefill', coalesce((select jsonb_agg(jsonb_build_object('item_code', a.item_code, 'computed_status', a.computed_status,
          'computed_points', a.computed_points,
          'source_codes', coalesce((select jsonb_agg(x.walkthrough_item_code order by x.walkthrough_item_code) from public.scorecard_item_source x where x.scorecard_item_code = a.item_code), '[]'::jsonb),
          'source_labels', coalesce((select jsonb_agg(wi.label order by wi.sort, wi.code) from public.scorecard_item_source x join public.walkthrough_item wi on wi.code = x.walkthrough_item_code where x.scorecard_item_code = a.item_code), '[]'::jsonb),
          'basis', case when a.computed_status is not null then s.basis end) order by i.sort, i.code)
        from public.scorecard_answer a join public.scorecard_item i on i.code = a.item_code where a.scorecard_id = s.id), '[]'::jsonb));
  end if;
  return jsonb_build_object('ok', true, 'scorecard', public.overseer__sc_json(s),
    'no_walkthrough', (r ->> 'no_walkthrough')::boolean, 'prefill', r -> 'prefill');
end $$;

-- p_notes (optional) is the notes box, up to 2000 characters. A null leaves the notes as they are.
create or replace function public.scorecard_save(p_scorecard_id uuid, p_answers jsonb, p_notes text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.scorecard; el jsonb; v_code text; it public.scorecard_item; cur public.scorecard_answer;
  bands jsonb := public.overseer__rule('item_bands');
  minc integer := (public.overseer__rule('min_reason_chars') #>> '{}')::integer;
  warns jsonb := '[]'::jsonb; v_saved integer := 0; v_rating integer; v_status text; v_reason text; v_issue text; v_txt text;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into s from public.scorecard where id = p_scorecard_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if s.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This scorecard was already submitted.'); end if;
  if s.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This scorecard was cancelled.'); end if;
  if p_answers is null then p_answers := '[]'::jsonb; end if;
  if jsonb_typeof(p_answers) <> 'array' then raise exception 'p_answers must be an array.' using errcode = '22023'; end if;

  for el in select value from jsonb_array_elements(p_answers) loop
    if jsonb_typeof(el) <> 'object' then
      warns := warns || jsonb_build_array(jsonb_build_object('item_code', null, 'code', 'invalid_value', 'message', public.overseer__scorecard_msg('invalid_value', minc)));
      continue;
    end if;
    v_code := el ->> 'item_code';
    select * into it from public.scorecard_item where code = v_code and scorecard = s.kind and active;
    if not found then
      warns := warns || jsonb_build_array(jsonb_build_object('item_code', v_code, 'code', 'unknown_item', 'message', public.overseer__scorecard_msg('unknown_item', minc)));
      continue;
    end if;
    insert into public.scorecard_answer (scorecard_id, item_code) values (s.id, it.code) on conflict (scorecard_id, item_code) do nothing;
    select * into cur from public.scorecard_answer where scorecard_id = s.id and item_code = it.code;
    v_rating := cur.rating; v_status := cur.status; v_reason := cur.reason;

    if el ? 'rating' then
      if jsonb_typeof(el -> 'rating') = 'null' then v_rating := null;
      elsif jsonb_typeof(el -> 'rating') = 'number' and (el ->> 'rating') ~ '^-?\d+$' then
        if char_length(el ->> 'rating') <= 3 and (el ->> 'rating')::integer between 1 and 10 then v_rating := (el ->> 'rating')::integer;
        else warns := warns || jsonb_build_array(jsonb_build_object('item_code', it.code, 'code', 'rating_out_of_range', 'message', public.overseer__scorecard_msg('rating_out_of_range', minc))); end if;
      else
        warns := warns || jsonb_build_array(jsonb_build_object('item_code', it.code, 'code', 'invalid_value', 'message', public.overseer__scorecard_msg('invalid_value', minc)));
      end if;
    end if;
    if el ? 'status' then
      if jsonb_typeof(el -> 'status') = 'null' then v_status := null;
      elsif jsonb_typeof(el -> 'status') = 'string' and it.kind = 'rated' and (el ->> 'status') in ('met', 'needs_attention', 'not_met', 'na') then
        v_status := el ->> 'status';
      else
        warns := warns || jsonb_build_array(jsonb_build_object('item_code', it.code, 'code', 'status_not_allowed', 'message', public.overseer__scorecard_msg('status_not_allowed', minc)));
      end if;
    end if;
    if el ? 'reason' then
      if jsonb_typeof(el -> 'reason') = 'null' then v_reason := null;
      elsif jsonb_typeof(el -> 'reason') = 'string' and char_length(btrim(el ->> 'reason')) <= 300 then
        v_reason := nullif(btrim(el ->> 'reason'), '');
      else
        warns := warns || jsonb_build_array(jsonb_build_object('item_code', it.code, 'code', 'invalid_value', 'message', public.overseer__scorecard_msg('invalid_value', minc)));
      end if;
    end if;
    update public.scorecard_answer set rating = v_rating, status = v_status, reason = v_reason where id = cur.id;
    v_saved := v_saved + 1;

    v_issue := public.overseer__scorecard_item_issue(it.kind, v_rating, v_status, v_reason, bands, minc);
    if v_issue is not null and not (v_issue = 'answer_missing' and v_rating is null and v_status is null) then
      warns := warns || jsonb_build_array(jsonb_build_object('item_code', it.code, 'code', v_issue, 'message', public.overseer__scorecard_msg(v_issue, minc)));
    end if;
  end loop;

  if p_notes is not null then
    v_txt := btrim(p_notes);
    if char_length(v_txt) > 2000 then
      warns := warns || jsonb_build_array(jsonb_build_object('item_code', null, 'code', 'invalid_value', 'message', 'The notes are longer than 2000 characters, so they were not saved.'));
    else
      update public.scorecard set notes = nullif(v_txt, '') where id = s.id;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'saved', v_saved, 'warnings', warns);
end $$;

create or replace function public.scorecard_submit(p_scorecard_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.scorecard; it record; v_issue text; blockers jsonb := '[]'::jsonb; r jsonb;
  bands jsonb := public.overseer__rule('item_bands');
  minc integer := (public.overseer__rule('min_reason_chars') #>> '{}')::integer;
  thr numeric := (public.overseer__rule('gap_flag_threshold') #>> '{}')::numeric;
  v_n integer; v_c numeric; v_o numeric; v_gap numeric; v_flag boolean := false; v_none boolean;
begin
  if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into s from public.scorecard where id = p_scorecard_id and overseer_id = auth.uid() for update;
  if not found then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if s.status = 'submitted' then
    return jsonb_build_object('ok', true, 'already_submitted', true, 'scores', public.overseer__sc_scores(s));
  end if;
  if s.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This scorecard was cancelled.'); end if;
  if not s.is_practice and not public.overseer__portal_open() then
    return jsonb_build_object('ok', false, 'code', 'window_closed',
      'error', 'Submit opens ' || to_char(public.overseer__setting('portal_opens_on')::date, 'FMDay Mon FMDD') || '. Your answers are saved as a draft.');
  end if;

  for it in
    select i.code, i.kind, a.rating, a.status, a.reason
    from public.scorecard_item i
    left join public.scorecard_answer a on a.scorecard_id = s.id and a.item_code = i.code
    where i.scorecard = s.kind and i.active order by i.sort, i.code
  loop
    v_issue := public.overseer__scorecard_item_issue(it.kind, it.rating, it.status, it.reason, bands, minc);
    if v_issue is not null then
      blockers := blockers || jsonb_build_array(jsonb_build_object('item_code', it.code, 'code', v_issue));
    end if;
  end loop;
  if jsonb_array_length(blockers) > 0 then
    return jsonb_build_object('ok', false, 'code', 'blockers', 'blockers', blockers);
  end if;

  r := public.overseer__scorecard_refresh(s.id);
  v_none := (r ->> 'no_walkthrough')::boolean;
  if v_none then
    -- Addendum A1: no submitted walkthrough, so there is nothing to compare with.
    select count(*), avg(a.rating) into v_n, v_o
    from public.scorecard_answer a join public.scorecard_item i on i.code = a.item_code
    where a.scorecard_id = s.id and i.kind = 'rated' and i.active and a.status <> 'na';
    v_c := null; v_gap := null; v_flag := false;
  else
    select count(*), avg(a.computed_points), avg(a.rating) into v_n, v_c, v_o
    from public.scorecard_answer a join public.scorecard_item i on i.code = a.item_code
    where a.scorecard_id = s.id and i.kind = 'rated' and i.active and a.status <> 'na' and a.computed_points is not null;
    if v_n > 0 then
      v_gap := abs(v_c - v_o);
      v_flag := v_gap >= thr;
    else
      v_c := null; v_o := null; v_gap := null; v_flag := false;
    end if;
  end if;
  if v_n = 0 then v_o := null; end if;

  update public.scorecard
     set status = 'submitted', submitted_at = now(), basis = 'monday',
         computed_score = round(v_c, 2), overseer_score = round(v_o, 2), gap = round(v_gap, 2),
         gap_flag = v_flag, counted_items = v_n
   where id = s.id returning * into s;
  perform public.overseer__scorecard_after_submit(s.id);
  return jsonb_build_object('ok', true, 'already_submitted', false, 'scores', public.overseer__sc_scores(s));
end $$;

create or replace function public.scorecard_get(p_scorecard_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.scorecard;
begin
  select * into s from public.scorecard where id = p_scorecard_id;
  -- Addendum A2: an overseer reads only her own home's scorecards (her own practice ones); leadership reads real ones, read only.
  if not found or not (
       (public.overseer__is_overseer() and ((s.is_practice and s.overseer_id = auth.uid()) or (not s.is_practice and public.overseer__home_ok(s.facility_id))))
    or (public.overseer__is_leadership() and not s.is_practice)) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true,
    'scorecard', public.overseer__sc_json(s) || jsonb_build_object('notes', s.notes, 'submitted_at', s.submitted_at, 'basis', s.basis),
    'scores', public.overseer__sc_scores(s),
    'answers', coalesce((
      select jsonb_agg(jsonb_build_object('item_code', i.code, 'label', i.label, 'kind', i.kind, 'starts_na', i.starts_na,
        'rating', a.rating, 'status', a.status, 'reason', a.reason, 'computed_status', a.computed_status, 'computed_points', a.computed_points,
        'source_codes', coalesce((select jsonb_agg(x.walkthrough_item_code order by x.walkthrough_item_code) from public.scorecard_item_source x where x.scorecard_item_code = i.code), '[]'::jsonb),
        'source_labels', coalesce((select jsonb_agg(wi.label order by wi.sort, wi.code) from public.scorecard_item_source x join public.walkthrough_item wi on wi.code = x.walkthrough_item_code where x.scorecard_item_code = i.code), '[]'::jsonb))
        order by i.sort, i.code)
      from public.scorecard_item i left join public.scorecard_answer a on a.scorecard_id = s.id and a.item_code = i.code
      where i.scorecard = s.kind and (i.active or a.id is not null)), '[]'::jsonb));
end $$;

create or replace function public.scorecard_list_for_home(p_facility_id uuid, p_week_start date default null, p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if p_facility_id is null then
    if not public.overseer__is_overseer() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  elsif not ((public.overseer__is_overseer() and public.overseer__home_ok(p_facility_id)) or public.overseer__is_leadership()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'scorecards', coalesce((
    select jsonb_agg(public.overseer__sc_json(x.r) || jsonb_build_object('submitted_at', (x.r).submitted_at, 'scores', public.overseer__sc_scores(x.r) - 'rating_only')
                     order by (x.r).week_start desc, (x.r).kind)
    from (select sc as r from public.scorecard sc
          where sc.status <> 'cancelled'
            and (p_week_start is null or sc.week_start = p_week_start)
            and ((p_facility_id is null and sc.is_practice and sc.overseer_id = auth.uid())
              or (p_facility_id is not null and sc.facility_id = p_facility_id and not sc.is_practice))
          order by sc.week_start desc, sc.kind
          limit greatest(least(coalesce(p_limit, 20), 100), 1)) x), '[]'::jsonb));
end $$;

create or replace function public.scorecard_week_overview(p_week_start date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.overseer__is_leadership() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  if p_week_start is null then raise exception 'Missing week.' using errcode = '22023'; end if;
  if extract(isodow from p_week_start) <> 1 then
    return jsonb_build_object('ok', false, 'code', 'wrong_week', 'error', 'A scorecard week starts on a Monday.');
  end if;
  return jsonb_build_object('ok', true, 'homes', coalesce((
    select jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number, 'name', f.name, 'kinds', coalesce((
        select jsonb_object_agg(sc.kind, jsonb_build_object('id', sc.id, 'status', sc.status,
          'scores', public.overseer__sc_scores(sc) - 'rating_only', 'due_date', sc.due_date,
          'late_work_days', public.overseer__sc_late(sc), 'submitted_at', sc.submitted_at))
        from public.scorecard sc
        where sc.facility_id = f.id and sc.week_start = p_week_start and not sc.is_practice and sc.status <> 'cancelled'), '{}'::jsonb))
      order by case when f.home_number ~ '^\d+$' then f.home_number::integer end nulls last, f.home_number)
    from public.facility f where f.facility_type = 'main' and f.status = 'active'), '[]'::jsonb));
end $$;

-- ── 4. grants: PUBLIC and anon revoked on every function; client functions to authenticated only ──
do $grants$
declare
  r record;
  v_client text[] := array[
    'scorecard_items_list', 'scorecard_start', 'scorecard_save', 'scorecard_submit', 'scorecard_get',
    'scorecard_list_for_home', 'scorecard_week_overview'];
  v_internal text[] := array[
    'overseer__rule', 'overseer__scorecard_due', 'overseer_late_work_days', 'walkthrough_latest_answer',
    'overseer__scorecard_after_submit', 'overseer__scorecard_walkthrough', 'overseer__scorecard_prefill',
    'overseer__scorecard_refresh', 'overseer__scorecard_item_issue', 'overseer__scorecard_msg', 'overseer__sc_late',
    'overseer__sc_json', 'overseer__sc_scores'];
begin
  for r in select p.oid::regprocedure::text as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = any(v_client || v_internal)
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    if r.proname = any(v_client) then
      execute format('grant execute on function %s to authenticated', r.sig);
    else
      execute format('revoke all on function %s from authenticated', r.sig);
    end if;
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $grants$;

notify pgrst, 'reload schema';

-- Overseer portal Slice 2, stream S1: the rules table and its three functions (contract section 2).
-- One row per rule. Nothing reads a rule from the browser except through overseer_rules_public().
--   Read (public subset): overseers, leadership, administrators.   Read (all): leadership, administrators.
--   Write: administrators only (is_role_admin()), and only on Troy's written yes.
-- Seeds use ON CONFLICT DO NOTHING, so applying this twice never undoes an administrator's change.
-- Rollback: supabase/rollbacks/ (outside migrations on purpose).

-- ── 1. table: row security ON, no policy, no privilege for anon / PUBLIC / signed-in logins ─────────────────────
create table if not exists public.overseer_rule (
  key        text primary key,
  value      jsonb not null,
  note       text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table public.overseer_rule enable row level security;
revoke all on public.overseer_rule from public, anon, authenticated;

-- ── 2. seeds (every key and value of contract section 2) ────────────────────────────────────────────────────────
insert into public.overseer_rule (key, value, note) values
  ('score_points',            '{"met":10,"needs_attention":5,"not_met":1}'::jsonb, 'Points a walkthrough answer is worth in the scorecard.'),
  ('item_bands',              '{"met":[8,10],"needs_attention":[3,7],"not_met":[1,2]}'::jsonb, 'Rating range each status allows (1..10, no overlap).'),
  ('min_reason_chars',        '10'::jsonb, 'Shortest reason when a rating disagrees with its status.'),
  ('gap_flag_threshold',      '3'::jsonb,  'Computed vs overseer score gap that raises the flag.'),
  ('item_gap_chip_threshold', '3'::jsonb,  'Per-item gap that shows the amber "differs by N" chip.'),
  ('combine_rule',            '"worst"'::jsonb, 'How several walkthrough answers combine into one scorecard item.'),
  ('carry_reason_min_chars',  '5'::jsonb,  'Shortest reason when an item is carried over.'),
  ('login_link',              '"https://www.sacseniorcarecrm.com"'::jsonb, 'Link printed in notice emails.'),
  ('email_test_mode',         'true'::jsonb, 'While true, notices go only to email_test_user_id.'),
  ('email_test_user_id',      'null'::jsonb, 'Set to the owner''s own login only on his written yes.'),
  ('email_recipient_roles',   '{"friday_summary":["compliance_manager","home_director","executive_director"],"walkthrough_update":["compliance_manager","home_director","executive_director"]}'::jsonb, 'Roles that receive each notice, matched on assigned_role: Team Lead, Home Director, Executive Director (owner decision, 2026-12-03). app_manager is deliberately not listed.'),
  ('late_alert',              '{"day1_role":"compliance_manager","day1_label":"Team Lead","day1_scope":"all","day2_role":"home_director","day2_label":"Home Director","day2_scope":"all"}'::jsonb, 'Who hears about a late item, by day.'),
  ('late_flags_start_week',   '"2026-12-14"'::jsonb, 'First week late flags count.'),
  ('mar_check_first_week',    '"2026-12-07"'::jsonb, 'First week a MAR check may be started.'),
  ('basis_label_monday',      '"Based on Monday''s answers"'::jsonb, 'Label shown when the scorecard is computed from the Monday walkthrough.'),
  ('rhythm.walkthrough',      '{"weekday":1,"holiday_shift":"next","late1":1,"late2":2}'::jsonb, 'Weekly rhythm: walkthrough.'),
  ('rhythm.mar_check',        '{"weekday":3,"window_start_weekday":2,"holiday_shift":"next","late1":1,"late2":2}'::jsonb, 'Weekly rhythm: MAR check.'),
  ('rhythm.verify',           '{"weekday":4,"holiday_shift":"previous","late1":1,"late2":2}'::jsonb, 'Weekly rhythm: verify.'),
  ('rhythm.scorecard',        '{"weekday":5,"holiday_shift":"previous","late1":1,"late2":2}'::jsonb, 'Weekly rhythm: scorecard.'),
  ('page_open.scorecard',     '"false"'::jsonb, 'Page switch: scorecard.'),
  ('page_open.verify',        '"false"'::jsonb, 'Page switch: verify.'),
  ('page_open.report',        '"false"'::jsonb, 'Page switch: leadership report.'),
  ('page_open.my_reports',    '"false"'::jsonb, 'Page switch: my reports.'),
  ('page_open.mar_check',     '"false"'::jsonb, 'Page switch: MAR check.'),
  ('page_open.today_rhythm',  '"false"'::jsonb, 'Page switch: the Today rhythm list.'),
  ('page_open.visit_guide',   '"false"'::jsonb, 'Page switch: the guided visit.'),
  ('walkthrough_late_start_week', '"2026-12-07"'::jsonb, 'First week a missed walkthrough counts as late (the Tuesday escalation). late_flags_start_week is for scorecards only.'),
  ('visit_grace_minutes',     '5'::jsonb,  'Minutes of grace past the allowed visit time before a visit is flagged over.'),
  ('late_alert_hour',         '9'::jsonb,  'Pacific hour (0 to 23) at which the late sweep acts.')
on conflict (key) do nothing;

-- ── 3. value check (one place; used only by overseer_rule_set) ──────────────────────────────────────────────────
-- Returns true when the value is acceptable for that key. Keys with no rule below accept any non-null JSON value.
create or replace function public.overseer__rule_value_ok(p_key text, p_value jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare
  k text; r jsonb; lo numeric; hi numeric; i int; seen int[] := '{}';
begin
  if p_value is null then return false; end if;

  if p_key = 'item_bands' then
    if jsonb_typeof(p_value) <> 'object'
       or (select count(*) from jsonb_object_keys(p_value)) <> 3
       or not (p_value ?& array['met', 'needs_attention', 'not_met']) then return false; end if;
    foreach k in array array['met', 'needs_attention', 'not_met'] loop
      r := p_value -> k;
      if jsonb_typeof(r) <> 'array' or jsonb_array_length(r) <> 2
         or jsonb_typeof(r -> 0) <> 'number' or jsonb_typeof(r -> 1) <> 'number' then return false; end if;
      lo := (r ->> 0)::numeric; hi := (r ->> 1)::numeric;
      if lo <> trunc(lo) or hi <> trunc(hi) or lo < 1 or hi > 10 or lo > hi then return false; end if;
      for i in lo::int .. hi::int loop
        if i = any (seen) then return false; end if;
        seen := seen || i;
      end loop;
    end loop;
    return cardinality(seen) = 10;
  end if;

  if p_key = 'min_reason_chars' then
    return jsonb_typeof(p_value) = 'number' and (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
           and (p_value #>> '{}')::numeric >= 1;
  end if;

  if p_key = 'visit_grace_minutes' then
    return jsonb_typeof(p_value) = 'number' and (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
           and (p_value #>> '{}')::numeric >= 0;
  end if;

  if p_key = 'late_alert_hour' then
    return jsonb_typeof(p_value) = 'number' and (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
           and (p_value #>> '{}')::numeric between 0 and 23;
  end if;

  if p_key like 'page_open.%' then
    return jsonb_typeof(p_value) = 'string' and coalesce((p_value #>> '{}') in ('true', 'false'), false);
  end if;

  if p_key like 'rhythm.%' then
    -- a missing holiday_shift is NULL, and NULL in (...) is NULL, not false: coalesce so it is refused
    return jsonb_typeof(p_value) = 'object' and coalesce((p_value ->> 'holiday_shift') in ('next', 'previous'), false);
  end if;

  return true;
end $$;

-- ── 4. functions ────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.overseer_rules_public() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_overseer() or public.overseer__is_leadership() or public.is_role_admin()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'rules', coalesce((
    select jsonb_object_agg(r.key, r.value) from public.overseer_rule r
     where r.key in ('score_points', 'item_bands', 'min_reason_chars', 'gap_flag_threshold', 'item_gap_chip_threshold',
                     'combine_rule', 'carry_reason_min_chars', 'basis_label_monday', 'visit_grace_minutes')
        or r.key like 'page_open.%'), '{}'::jsonb));
end $$;

create or replace function public.overseer_rule_get(p_key text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.overseer__is_leadership() or public.is_role_admin()) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_key is not null and not exists (select 1 from public.overseer_rule where key = p_key) then
    return jsonb_build_object('ok', false, 'code', 'unknown_key', 'error', 'That rule does not exist.');
  end if;
  return jsonb_build_object('ok', true, 'rules', coalesce((
    select jsonb_object_agg(r.key, r.value) from public.overseer_rule r where p_key is null or r.key = p_key), '{}'::jsonb));
end $$;

create or replace function public.overseer_rule_set(p_key text, p_value jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_role_admin() then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  if p_key is null then
    raise exception 'A rule name is required.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.overseer_rule where key = p_key) then
    return jsonb_build_object('ok', false, 'code', 'unknown_key', 'error', 'That rule does not exist.');
  end if;
  if not public.overseer__rule_value_ok(p_key, p_value) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That value is not allowed for this rule.');
  end if;
  update public.overseer_rule
     set value = p_value, updated_at = now(), updated_by = public.effective_actor_uuid(auth.uid())
   where key = p_key;
  return jsonb_build_object('ok', true, 'key', p_key, 'value', p_value);
end $$;

-- ── 5. grants: PUBLIC and anon revoked everywhere; signed-in logins may call the three functions ────────────────
revoke all on function public.overseer__rule_value_ok(text, jsonb) from public, anon, authenticated;
revoke all on function public.overseer_rules_public() from public, anon;
revoke all on function public.overseer_rule_get(text) from public, anon;
revoke all on function public.overseer_rule_set(text, jsonb) from public, anon;
grant execute on function public.overseer_rules_public() to authenticated;
grant execute on function public.overseer_rule_get(text) to authenticated;
grant execute on function public.overseer_rule_set(text, jsonb) to authenticated;

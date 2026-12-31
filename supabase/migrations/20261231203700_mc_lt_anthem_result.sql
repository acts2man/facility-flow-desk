-- MasterCare Long-Term track: the RSC records the RESULT of the Anthem check (Active / Not active)
-- at Verify Anthem Eligibility (owner request 2026-12-30). Before this the step only needed a
-- screenshot, so nothing said what the screenshot showed.
--
--   1. mc_lt_track gains anthem_result ('active' | 'not_active'), anthem_result_at, anthem_result_by.
--   2. mc_lt_record_anthem_result(lead, result, dry_run): only at Verify Anthem Eligibility, after the
--      pre-assessment. 'active' needs the Availity screenshot and stamps eligibility_checked_at/by.
--      'not_active' records who and when and clears that stamp. The answer can be changed after a new
--      check (the event log keeps every answer). It never closes the lead or puts it on hold.
--   3. mc_lt_track_advance(): body from 20261228224100 plus ONE refusal: leaving verify_eligibility
--      needs anthem_result = 'active'. Tracks already past that step are unaffected; a track still at
--      the step with a screenshot but no answer must record Active first.
--
-- Mirrors advanceOption() in src/lib/mcLongTermTrackView.js. No grant or policy changes on tables.

set local lock_timeout = '3s';

alter table public.mc_lt_track
  add column if not exists anthem_result    text,
  add column if not exists anthem_result_at timestamptz,
  add column if not exists anthem_result_by uuid references public.user_profile(id) on delete set null;

alter table public.mc_lt_track drop constraint if exists mc_lt_track_anthem_result_check;
alter table public.mc_lt_track add constraint mc_lt_track_anthem_result_check
  check (anthem_result is null or anthem_result in ('active', 'not_active'));

alter table public.mc_lt_track_event drop constraint mc_lt_track_event_type_check;
alter table public.mc_lt_track_event add constraint mc_lt_track_event_type_check
  check (event_type = any (array[
    'stage_change', 'navigator_captured', 'followup_attempt',
    'referral_accepted', 'wrap_submitted', 'wrap_approved', 'note',
    'referral_sent', 'wrap_sent', 'mc_score_completed', 'anthem_result'
  ]));

create or replace function public.mc_lt_record_anthem_result(p_lead_id uuid, p_result text, p_dry_run boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_t     public.mc_lt_track;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;
  if p_result is null or p_result not in ('active', 'not_active') then
    raise exception 'The Anthem result must be Active or Not active.' using errcode = '22023';
  end if;
  if v_t.stage <> 'verify_eligibility' then
    raise exception 'The Anthem result is recorded at Verify Anthem Eligibility. This track is at "%".',
      public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
  end if;
  if not exists (select 1 from public.lead l where l.id = p_lead_id and l.pre_assessment_completed_at is not null) then
    raise exception 'Finish the pre-assessment first, then check Anthem eligibility.' using errcode = '22023';
  end if;
  if p_result = 'active'
     and not exists (select 1 from public.lead_document d
                      where d.lead_id = p_lead_id and d.document_type = 'anthem_eligibility_proof') then
    raise exception 'Upload the Availity screenshot showing Anthem is active first.' using errcode = '22023';
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'result', p_result);
  end if;

  update public.mc_lt_track
     set anthem_result    = p_result,
         anthem_result_at = now(),
         anthem_result_by = v_actor,
         eligibility_checked_at = case when p_result = 'active' then coalesce(eligibility_checked_at, now()) else null end,
         eligibility_checked_by = case when p_result = 'active' then coalesce(eligibility_checked_by, v_actor) else null end
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'anthem_result',
          case when p_result = 'active' then 'Anthem active' else 'Anthem not active' end,
          v_actor, jsonb_build_object('result', p_result, 'previous', v_t.anthem_result));

  return jsonb_build_object('ok', true, 'dry_run', false, 'result', p_result)
         || public.mc_lt_track_json(v_t.id);
end;
$fn$;

revoke all on function public.mc_lt_record_anthem_result(uuid, text, boolean) from public, anon;
grant execute on function public.mc_lt_record_anthem_result(uuid, text, boolean) to authenticated;

create or replace function public.mc_lt_track_advance(p_lead_id uuid, p_to_stage text, p_dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor  uuid := public.effective_actor_uuid();
  v_stages text[] := public.mc_lt_stages();
  v_t      public.mc_lt_track;
  v_from   int;
  v_to     int;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;

  v_to := array_position(v_stages, p_to_stage);
  if v_to is null then
    raise exception 'Unknown stage "%".', coalesce(p_to_stage, '(null)') using errcode = '22023';
  end if;
  v_from := array_position(v_stages, v_t.stage);

  if v_to <= v_from then
    raise exception 'The track only moves forward. It is at "%" and cannot go to "%".',
      public.mc_lt_stage_label(v_t.stage), public.mc_lt_stage_label(p_to_stage) using errcode = '22023';
  end if;
  if v_to <> v_from + 1 then
    raise exception 'One stage at a time. From "%" the next stage is "%".',
      public.mc_lt_stage_label(v_t.stage), public.mc_lt_stage_label(v_stages[v_from + 1]) using errcode = '22023';
  end if;

  if v_t.stage = 'verify_eligibility'
     and not exists (select 1 from public.lead l where l.id = p_lead_id and l.pre_assessment_completed_at is not null) then
    raise exception 'Finish the pre-assessment first, then check Anthem eligibility.' using errcode = '22023';
  end if;

  if v_t.stage = 'verify_eligibility'
     and not exists (select 1 from public.lead_document d
                      where d.lead_id = p_lead_id and d.document_type = 'anthem_eligibility_proof') then
    raise exception 'Upload the Availity screenshot showing Anthem is active first.' using errcode = '22023';
  end if;

  if v_t.stage = 'verify_eligibility' and v_t.anthem_result is distinct from 'active' then
    raise exception 'Mark Anthem as Active first. A result of Not active cannot move on.' using errcode = '22023';
  end if;

  if p_to_stage = 'approved' and v_t.wrap_approved_at is null then
    raise exception 'Record the Wrap packet approval before moving the track to Approved.' using errcode = '22023';
  end if;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'from_stage', v_t.stage, 'to_stage', p_to_stage);
  end if;

  update public.mc_lt_track
     set stage            = p_to_stage,
         stage_entered_at = now(),
         eligibility_checked_at = case when v_t.stage = 'verify_eligibility' and eligibility_checked_at is null
                                       then now() else eligibility_checked_at end,
         eligibility_checked_by = case when v_t.stage = 'verify_eligibility' and eligibility_checked_by is null
                                       then v_actor else eligibility_checked_by end,
         referral_sent_at       = case when v_t.stage = 'referral_packet' and referral_sent_at is null
                                       then now() else referral_sent_at end,
         referral_sent_by       = case when v_t.stage = 'referral_packet' and referral_sent_by is null
                                       then v_actor else referral_sent_by end
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'stage_change',
          public.mc_lt_stage_label(v_t.stage) || ' → ' || public.mc_lt_stage_label(p_to_stage),
          v_actor, jsonb_build_object('from_stage', v_t.stage, 'to_stage', p_to_stage));

  return jsonb_build_object('ok', true, 'dry_run', false, 'from_stage', v_t.stage, 'to_stage', p_to_stage)
         || public.mc_lt_track_json(v_t.id);
end;
$fn$;

revoke all on function public.mc_lt_track_advance(uuid, text, boolean) from public, anon;
grant execute on function public.mc_lt_track_advance(uuid, text, boolean) to authenticated;

notify pgrst, 'reload schema';

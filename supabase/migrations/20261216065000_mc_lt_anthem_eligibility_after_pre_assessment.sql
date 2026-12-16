-- MasterCare Long-Term track: "Verify Eligibility" means the Anthem check, and it comes
-- AFTER the pre-assessment (owner, 2026-12-15: "I do my 3 pre-assessment questions,
-- then I verify eligibility with Anthem, then I move forward").
--
--   1. mc_lt_stage_label(): the first stage reads "Verify Anthem Eligibility". The
--      stored stage value ('verify_eligibility') is unchanged, so no row moves.
--   2. mc_lt_track_advance(): live body (read 2026-12-16) plus ONE refusal: the track
--      cannot leave the Anthem step while the lead's pre-assessment is not finished
--      (lead.pre_assessment_completed_at is null). Tracks already past that step are
--      unaffected (the check only runs when leaving it).
--
-- Mirrors STAGES in src/lib/mcLongTermStages.js and advanceOption() in
-- src/lib/mcLongTermTrackView.js (tests read the newest migration defining each).
-- No table, policy, grant or row is changed. lead.status is read, never written.

create or replace function public.mc_lt_stage_label(p_stage text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select case p_stage
    when 'verify_eligibility' then 'Verify Anthem Eligibility'
    when 'referral_packet'    then 'Submit Referral Packet'
    when 'wrap_packet'        then 'Submit Wrap Packet'
    when 'approved'           then 'Approved'
    else coalesce(p_stage, '—')
  end;
$fn$;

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

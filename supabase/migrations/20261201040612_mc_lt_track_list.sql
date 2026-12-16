-- ─────────────────────────────────────────────────────────────────────────────
-- MasterCare Long-Term lead track, PR 3 — ONE bulk reader for the pipeline
-- board and the Work list.
--
-- WHY THIS EXISTS. PR 1 (20261118145747) shipped only mc_lt_track_get(lead_id),
-- one lead per call. The pipeline shows every open lead at once, so a per-row
-- read would be one request per card. This function answers the whole screen in
-- a single call: the caller sends the lead ids it is about to render and gets
-- back a row for each one that is on the track.
--
-- WHAT IT IS NOT.
--   • It is NOT a second gate. The access rule is the same one every other
--     mc_lt_* entry point uses — the role half of mc_lt_assert_access(), with
--     the same sentence and the same 42501 — and the MasterCare Long-Term half
--     is applied per row by is_mc_lt_lead(), so a lead on any other payer is
--     simply absent from the result.
--   • It writes NOTHING and it is `stable`. There is no p_dry_run because there
--     is nothing to dry-run.
--   • It carries NO notes text and NO navigator name, phone or email. A board
--     chip needs the stage, not the contact — and the Navigator's details are
--     the payer's staff contact, which belongs on the lead page behind the
--     card, not in a list request that fires for every pipeline visit.
--
-- WHAT IT DOES NOT TOUCH. mc_lt_track / mc_lt_track_event /
-- mc_lt_escalation_rule keep their RLS, their (absent) policies and their
-- (absent) client grants exactly as PR 1 left them. No table, no trigger, no
-- CHECK, no cron job and no other function is altered. public.lead and
-- lead_status_check are untouched: this track still never reads or writes
-- lead.status.
-- ─────────────────────────────────────────────────────────────────────────────

-- The cap. A pipeline that showed more leads than this at once would be a
-- different screen, and an unbounded array is how a cheap read becomes a slow
-- one. 500 is comfortably above the live lead count and is refused loudly
-- rather than silently truncated, so a caller that grows past it finds out.
create or replace function public.mc_lt_track_list(p_lead_ids uuid[])
returns table (
  lead_id            uuid,
  stage              text,
  stage_label        text,
  navigator_known_at timestamptz,
  wrap_submitted_at  timestamptz,
  wrap_approved_at   timestamptz,
  referral_sent_at   timestamptz,
  last_attempt_at    timestamptz,
  stage_entered_at   timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  -- The role half of mc_lt_assert_access(), word for word. The REAL auth.uid()
  -- is used: an authorization check is never routed through
  -- effective_actor_uuid(). The per-lead half of that helper cannot be used
  -- here — it RAISES for a lead that is not MasterCare Long-Term, and a list
  -- request legitimately carries leads on every other payer. is_mc_lt_lead()
  -- is applied as a filter below instead, so those leads come back absent
  -- rather than as an error.
  if auth.uid() is null or not public.can_use_mc_lt_track() then
    raise exception 'Only placement, Resident Services, the office manager or an executive may use the MasterCare Long-Term track.'
      using errcode = '42501';
  end if;

  if p_lead_ids is null then
    raise exception 'No leads given.' using errcode = '22023';
  end if;

  if coalesce(array_length(p_lead_ids, 1), 0) > 500 then
    raise exception 'Too many leads in one request (max 500).' using errcode = '22023';
  end if;

  return query
  select t.lead_id,
         t.stage,
         public.mc_lt_stage_label(t.stage) as stage_label,
         t.navigator_known_at,
         t.wrap_submitted_at,
         t.wrap_approved_at,
         t.referral_sent_at,
         (select max(e.created_at)
            from public.mc_lt_track_event e
           where e.track_id = t.id
             and e.event_type = 'followup_attempt') as last_attempt_at,
         t.stage_entered_at
    from public.mc_lt_track t
   where t.lead_id = any (p_lead_ids)
     and public.is_mc_lt_lead(t.lead_id);
end;
$$;

comment on function public.mc_lt_track_list(uuid[]) is
  'Bulk reader for the pipeline board and Work list: one row per given lead that is MasterCare Long-Term AND has a track. Stage and timestamps only — no notes, no navigator contact. Same role gate as every other mc_lt_* entry point.';

revoke all on function public.mc_lt_track_list(uuid[]) from public, anon;
grant execute on function public.mc_lt_track_list(uuid[]) to authenticated;

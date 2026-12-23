-- ─────────────────────────────────────────────────────────────────────────────
-- MasterCare Long-Term: the Wrap packet on the lead, sent from the CRM, and the MasterCare Score check-off.
--
-- Owner decisions (2026-11-30, Troy):
--   * Lead-side Wrap packet uploads: LIC 602A Physician's Report (required), Rate Justification letter (required),
--     proof of income or charity letter (required, several files allowed); optional Discharge Paperwork, Medications
--     List and "Other" (several allowed).
--   * Sent from the lead with a preview, like the referral: To = MasterCare's submission address, always CC
--     senioradvisors@ and residentservices@inbox. Over the per-email size the packet is split into several emails;
--     a single file too big is a clear error.
--   * The MasterCare Score cannot be emailed (it is filled in online from MasterCare's link), so the lead gets a
--     manual "completed" check-off with the date and time.
--   * Everything carries to the resident: the documents already do (lead_carry_over, #1561, same document types, so
--     they fill the resident's Wrap packet checklist); THIS file also marks the resident's Wrap packet as submitted
--     at conversion when it was sent from the lead.
--
-- WHAT THIS ADDS
--   1. mc_lt_send_log.kind may now be 'wrap' as well as 'referral' (one send log, one lock, one splitting path).
--   2. mc_lt_track_event types 'wrap_sent' and 'mc_score_completed'.
--   3. mc_lt_track.mc_score_completed_at / _by / _recorded_at.
--   4. mc_lt_record_referral_send() replaced with ONE change: it only counts REFERRAL rows as an earlier send (so a
--      Wrap packet send never makes the referral look "already sent"). Body otherwise byte-identical to live
--      (md5 6c58daa2f747798f22de7b50b0f68165 before the change).
--   5. mc_lt_record_wrap_send() - the only writer of kind 'wrap' rows. service_role ONLY (called by the edge function
--      mc-referral-send with packet "wrap", after it authorized the caller). Re-checks the actor's role, the payer,
--      the stage (Submit Wrap Packet), that every document is a Wrap packet document of THIS lead, and - on the last
--      email of a send - that the whole send carries the three required documents. The last email stamps
--      wrap_submitted_at/by (first stamp wins; a real send may replace a stamp only a test send made). It does not
--      advance the stage and does not record approval.
--   6. mc_lt_record_mc_score() - the check-off. authenticated, gated by mc_lt_assert_access() like every other track
--      action. Date and time are the caller's (when the Score was really completed), never in the future.
--   7. trg_lead_wrap_submitted_on_convert - when a lead becomes a resident and its track says the Wrap packet was
--      submitted, the resident's wrap_packet_submitted / _at / _by are set (only if not already set). A display flag
--      read by the Compliance checklist and the Billing tab's Wrap packet card; nothing bills from it (checked
--      2026-12-15: no trigger on resident reads it). A fault only raises a WARNING, so a conversion always saves.
--
-- Touches no billing table. No email is sent by the database.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. send log kinds ────────────────────────────────────────────────────────
alter table public.mc_lt_send_log drop constraint mc_lt_send_log_kind_check;
alter table public.mc_lt_send_log add constraint mc_lt_send_log_kind_check
  check (kind = any (array['referral', 'wrap']));

-- ── 2. event types ───────────────────────────────────────────────────────────
alter table public.mc_lt_track_event drop constraint mc_lt_track_event_type_check;
alter table public.mc_lt_track_event add constraint mc_lt_track_event_type_check
  check (event_type = any (array[
    'stage_change', 'navigator_captured', 'followup_attempt',
    'referral_accepted', 'wrap_submitted', 'wrap_approved', 'note',
    'referral_sent', 'wrap_sent', 'mc_score_completed'
  ]));

-- ── 3. MasterCare Score check-off ────────────────────────────────────────────
alter table public.mc_lt_track
  add column if not exists mc_score_completed_at timestamptz,
  add column if not exists mc_score_completed_by uuid references public.user_profile(id) on delete set null,
  add column if not exists mc_score_recorded_at  timestamptz;

comment on column public.mc_lt_track.mc_score_completed_at is
  'When the MasterCare Score (online scorecard) was completed, as entered by staff. Written only by mc_lt_record_mc_score().';

-- ── 4. the referral recorder counts referral rows only ───────────────────────
create or replace function public.mc_lt_record_referral_send(
  p_lead_id           uuid,
  p_actor             uuid,
  p_to                text,
  p_cc                text[],
  p_reply_to          text,
  p_subject           text,
  p_body              text,
  p_note              text,
  p_document_ids      uuid[],
  p_document_names    text[],
  p_resend_message_id text,
  p_test_mode         boolean,
  p_resend            boolean,
  p_intended_to       text,
  p_intended_cc       text[],
  p_send_group        uuid,
  p_part_no           integer,
  p_part_count        integer,
  p_dry_run           boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor      uuid := public.effective_actor_uuid(p_actor);
  v_t          public.mc_lt_track;
  v_stages     text[] := public.mc_lt_stages();
  v_test       boolean := coalesce(p_test_mode, false);
  v_prior_real boolean;
  v_stamp      boolean;
  v_log_id     uuid;
  v_found      int;
  v_done       int;
  v_final      boolean;
begin
  -- who may do this: the same five seats as the track, by explicit id
  if p_actor is null or not public.mc_lt_actor_can_use(p_actor) then
    raise exception 'Only placement, Resident Services, the office manager or an executive may send the MasterCare Long-Term referral.'
      using errcode = '42501';
  end if;
  if p_lead_id is null or not exists (select 1 from public.lead where id = p_lead_id) then
    raise exception 'Lead not found.' using errcode = '22023';
  end if;
  if not public.is_mc_lt_lead(p_lead_id) then
    raise exception 'This lead is not on MasterCare Long-Term. The referral email is for MasterCare Long-Term leads only.'
      using errcode = '22023';
  end if;

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;
  -- referral_packet is stage 2 of 4: the referral goes out once eligibility is checked
  if array_position(v_stages, v_t.stage) < array_position(v_stages, 'referral_packet') then
    raise exception 'Move the track to "%" before sending the referral. It is at "%".',
      public.mc_lt_stage_label('referral_packet'), public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
  end if;

  if nullif(btrim(p_to), '') is null or nullif(btrim(p_subject), '') is null or nullif(btrim(p_body), '') is null then
    raise exception 'A recipient, subject and body are required.' using errcode = '22023';
  end if;
  if p_document_ids is null or cardinality(p_document_ids) = 0
     or p_document_names is null or cardinality(p_document_names) <> cardinality(p_document_ids) then
    raise exception 'The referral document is required.' using errcode = '22023';
  end if;
  -- every document must be an MC referral document of THIS lead
  select count(*) into v_found
    from public.lead_document d
   where d.id = any (p_document_ids) and d.lead_id = p_lead_id and d.document_type = 'mc_referral';
  if v_found <> cardinality(p_document_ids) then
    raise exception 'The referral document does not belong to this lead.' using errcode = '22023';
  end if;

  -- parts: a group id, 1..N, recorded in order
  if p_send_group is null or p_part_count is null or p_part_count < 1 or p_part_no is null
     or p_part_no < 1 or p_part_no > p_part_count then
    raise exception 'The email part is not valid.' using errcode = '22023';
  end if;
  select count(*) into v_done from public.mc_lt_send_log where send_group = p_send_group;
  if exists (select 1 from public.mc_lt_send_log where send_group = p_send_group and lead_id <> p_lead_id) then
    raise exception 'That send belongs to another lead.' using errcode = '22023';
  end if;
  if p_part_no <> v_done + 1 then
    raise exception 'Parts are recorded in order. Part % was expected next, not part %.', v_done + 1, p_part_no
      using errcode = '22023';
  end if;
  if v_done > 0 and exists (
       select 1 from public.mc_lt_send_log where send_group = p_send_group
          and (part_count <> p_part_count or test_mode <> v_test)) then
    raise exception 'The parts of one send must agree on how many emails there are and whether it is a test.'
      using errcode = '22023';
  end if;
  v_final := (p_part_no = p_part_count);

  -- "already sent" = an earlier COMPLETE real send (every part logged). A send that stopped part-way does not count,
  -- and neither does the group being recorded now.
  v_prior_real := exists (
    select 1 from public.mc_lt_send_log l
     where l.lead_id = p_lead_id and l.kind = 'referral' and not l.test_mode and l.send_group <> p_send_group
       and (select count(*) from public.mc_lt_send_log x where x.send_group = l.send_group) >= l.part_count
  );
  if not v_test and v_prior_real and not coalesce(p_resend, false) then
    raise exception 'The referral was already sent. Confirm "Resend" to send it again.' using errcode = '23505';
  end if;

  -- First stamp wins. A real send may replace a stamp that only a test send made.
  -- Only the call that records the LAST part can stamp. Then: first stamp wins; a real send may replace a stamp that
  -- only a test send made.
  v_stamp := v_final and (
             v_t.referral_sent_at is null
          or (not v_test and not v_prior_real and exists (
                select 1 from public.mc_lt_send_log
                 where lead_id = p_lead_id and kind = 'referral' and test_mode and stamped_track)));

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true,
                              'is_resend', (not v_test and v_prior_real),
                              'would_stamp', v_stamp, 'part_no', p_part_no, 'part_count', p_part_count);
  end if;

  insert into public.mc_lt_send_log (
    lead_id, track_id, kind, send_group, part_no, part_count, sent_by, to_email, cc_emails, reply_to, subject, body_text, sender_note,
    document_ids, document_names, resend_message_id, test_mode, is_resend, stamped_track,
    intended_to, intended_cc
  ) values (
    p_lead_id, v_t.id, 'referral', p_send_group, p_part_no, p_part_count, v_actor, btrim(p_to), coalesce(p_cc, '{}'), nullif(btrim(p_reply_to), ''),
    p_subject, p_body, nullif(btrim(p_note), ''),
    p_document_ids, p_document_names, nullif(btrim(p_resend_message_id), ''), v_test,
    (not v_test and v_prior_real), v_stamp,
    nullif(btrim(p_intended_to), ''), p_intended_cc
  ) returning id into v_log_id;

  if v_stamp then
    update public.mc_lt_track
       set referral_sent_at = now(),
           referral_sent_by = v_actor
     where id = v_t.id;
  end if;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'referral_sent',
          case when v_test then 'TEST send to the owner only - not sent to MasterCare'
               when v_prior_real then 'Referral packet sent again'
               else 'Referral packet sent' end
          || case when p_part_count > 1 then ' (email ' || p_part_no || ' of ' || p_part_count || ')' else '' end,
          v_actor,
          jsonb_build_object('log_id', v_log_id, 'test', v_test, 'resend', (not v_test and v_prior_real),
                             'stamped', v_stamp, 'documents', to_jsonb(p_document_names),
                             'send_group', p_send_group, 'part_no', p_part_no, 'part_count', p_part_count));

  return jsonb_build_object('ok', true, 'dry_run', false, 'log_id', v_log_id,
                            'is_resend', (not v_test and v_prior_real), 'stamped', v_stamp,
                            'part_no', p_part_no, 'part_count', p_part_count)
         || public.mc_lt_track_json(v_t.id);
end;
$$;
-- grants unchanged by create or replace; restated for the definer-grants lint
revoke all on function public.mc_lt_record_referral_send(
  uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean
) from public, anon, authenticated;
grant execute on function public.mc_lt_record_referral_send(
  uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean
) to service_role;

-- ── 5. record one Wrap packet email ──────────────────────────────────────────
-- The Wrap packet document types on a lead. Twin of LEAD_WRAP_DOC_TYPES in supabase/functions/_shared/mcWrapSend.ts
-- and src/lib/leadWrapPacket.js (a test fails if they drift).
create or replace function public.mc_lt_wrap_doc_types()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select array['lic_602', 'rate_justification', 'poi_charity_letter',
               'discharge_paperwork', 'medications_list', 'wrap_packet_other']::text[];
$$;

create or replace function public.mc_lt_record_wrap_send(
  p_lead_id           uuid,
  p_actor             uuid,
  p_to                text,
  p_cc                text[],
  p_reply_to          text,
  p_subject           text,
  p_body              text,
  p_note              text,
  p_document_ids      uuid[],
  p_document_names    text[],
  p_resend_message_id text,
  p_test_mode         boolean,
  p_resend            boolean,
  p_intended_to       text,
  p_intended_cc       text[],
  p_send_group        uuid,
  p_part_no           integer,
  p_part_count        integer,
  p_dry_run           boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor      uuid := public.effective_actor_uuid(p_actor);
  v_t          public.mc_lt_track;
  v_test       boolean := coalesce(p_test_mode, false);
  v_prior_real boolean;
  v_stamp      boolean;
  v_log_id     uuid;
  v_found      int;
  v_done       int;
  v_final      boolean;
  v_all_ids    uuid[];
  v_missing    text[];
begin
  if p_actor is null or not public.mc_lt_actor_can_use(p_actor) then
    raise exception 'Only placement, Resident Services, the office manager or an executive may send the MasterCare Long-Term Wrap packet.'
      using errcode = '42501';
  end if;
  if p_lead_id is null or not exists (select 1 from public.lead where id = p_lead_id) then
    raise exception 'Lead not found.' using errcode = '22023';
  end if;
  if not public.is_mc_lt_lead(p_lead_id) then
    raise exception 'This lead is not on MasterCare Long-Term. The Wrap packet email is for MasterCare Long-Term leads only.'
      using errcode = '22023';
  end if;

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;
  if v_t.stage <> 'wrap_packet' then
    raise exception 'The Wrap packet is sent at the "%" stage. This track is at "%".',
      public.mc_lt_stage_label('wrap_packet'), public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
  end if;

  if nullif(btrim(p_to), '') is null or nullif(btrim(p_subject), '') is null or nullif(btrim(p_body), '') is null then
    raise exception 'A recipient, subject and body are required.' using errcode = '22023';
  end if;
  if p_document_ids is null or cardinality(p_document_ids) = 0
     or p_document_names is null or cardinality(p_document_names) <> cardinality(p_document_ids) then
    raise exception 'At least one Wrap packet document is required.' using errcode = '22023';
  end if;
  select count(*) into v_found
    from public.lead_document d
   where d.id = any (p_document_ids) and d.lead_id = p_lead_id
     and d.document_type = any (public.mc_lt_wrap_doc_types());
  if v_found <> cardinality(p_document_ids) then
    raise exception 'A document in this send is not a Wrap packet document of this lead.' using errcode = '22023';
  end if;

  if p_send_group is null or p_part_count is null or p_part_count < 1 or p_part_no is null
     or p_part_no < 1 or p_part_no > p_part_count then
    raise exception 'The email part is not valid.' using errcode = '22023';
  end if;
  if exists (select 1 from public.mc_lt_send_log where send_group = p_send_group and (lead_id <> p_lead_id or kind <> 'wrap')) then
    raise exception 'That send belongs to another lead or another packet.' using errcode = '22023';
  end if;
  select count(*) into v_done from public.mc_lt_send_log where send_group = p_send_group;
  if p_part_no <> v_done + 1 then
    raise exception 'Parts are recorded in order. Part % was expected next, not part %.', v_done + 1, p_part_no
      using errcode = '22023';
  end if;
  if v_done > 0 and exists (
       select 1 from public.mc_lt_send_log where send_group = p_send_group
          and (part_count <> p_part_count or test_mode <> v_test)) then
    raise exception 'The parts of one send must agree on how many emails there are and whether it is a test.'
      using errcode = '22023';
  end if;
  v_final := (p_part_no = p_part_count);

  -- The whole send (every earlier email of this group plus this one) must carry the three required documents.
  if v_final then
    select coalesce(array_agg(x), '{}') into v_all_ids
      from (select unnest(document_ids) x from public.mc_lt_send_log where send_group = p_send_group
            union select unnest(p_document_ids)) s;
    select array_agg(req) into v_missing
      from unnest(array['lic_602', 'rate_justification', 'poi_charity_letter']) req
     where not exists (select 1 from public.lead_document d
                        where d.id = any (v_all_ids) and d.lead_id = p_lead_id and d.document_type = req);
    if v_missing is not null then
      raise exception 'The Wrap packet needs the LIC 602A, the Rate Justification letter and proof of income or a charity letter. Missing: %.',
        array_to_string(v_missing, ', ') using errcode = '22023';
    end if;
  end if;

  v_prior_real := exists (
    select 1 from public.mc_lt_send_log l
     where l.lead_id = p_lead_id and l.kind = 'wrap' and not l.test_mode and l.send_group <> p_send_group
       and (select count(*) from public.mc_lt_send_log x where x.send_group = l.send_group) >= l.part_count
  );
  if not v_test and v_prior_real and not coalesce(p_resend, false) then
    raise exception 'The Wrap packet was already sent. Confirm "Resend" to send it again.' using errcode = '23505';
  end if;

  -- Only the last email can stamp. First stamp wins; a real send may replace a stamp that only a TEST send made.
  v_stamp := v_final and (
             v_t.wrap_submitted_at is null
          or (not v_test and not v_prior_real and exists (
                select 1 from public.mc_lt_send_log
                 where lead_id = p_lead_id and kind = 'wrap' and test_mode and stamped_track)));

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true,
                              'is_resend', (not v_test and v_prior_real),
                              'would_stamp', v_stamp, 'part_no', p_part_no, 'part_count', p_part_count);
  end if;

  insert into public.mc_lt_send_log (
    lead_id, track_id, kind, send_group, part_no, part_count, sent_by, to_email, cc_emails, reply_to, subject, body_text, sender_note,
    document_ids, document_names, resend_message_id, test_mode, is_resend, stamped_track,
    intended_to, intended_cc
  ) values (
    p_lead_id, v_t.id, 'wrap', p_send_group, p_part_no, p_part_count, v_actor, btrim(p_to), coalesce(p_cc, '{}'), nullif(btrim(p_reply_to), ''),
    p_subject, p_body, nullif(btrim(p_note), ''),
    p_document_ids, p_document_names, nullif(btrim(p_resend_message_id), ''), v_test,
    (not v_test and v_prior_real), v_stamp,
    nullif(btrim(p_intended_to), ''), p_intended_cc
  ) returning id into v_log_id;

  if v_stamp then
    update public.mc_lt_track
       set wrap_submitted_at = now(),
           wrap_submitted_by = v_actor
     where id = v_t.id;
  end if;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'wrap_sent',
          case when v_test then 'TEST send to the owner only - not sent to MasterCare'
               when v_prior_real then 'Wrap packet sent again'
               else 'Wrap packet sent' end
          || case when p_part_count > 1 then ' (email ' || p_part_no || ' of ' || p_part_count || ')' else '' end,
          v_actor,
          jsonb_build_object('log_id', v_log_id, 'test', v_test, 'resend', (not v_test and v_prior_real),
                             'stamped', v_stamp, 'documents', to_jsonb(p_document_names),
                             'send_group', p_send_group, 'part_no', p_part_no, 'part_count', p_part_count));

  return jsonb_build_object('ok', true, 'dry_run', false, 'log_id', v_log_id,
                            'is_resend', (not v_test and v_prior_real), 'stamped', v_stamp,
                            'part_no', p_part_no, 'part_count', p_part_count)
         || public.mc_lt_track_json(v_t.id);
end;
$$;

revoke all on function public.mc_lt_wrap_doc_types() from public, anon;
grant execute on function public.mc_lt_wrap_doc_types() to authenticated, service_role;

revoke all on function public.mc_lt_record_wrap_send(
  uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean
) from public, anon, authenticated;
grant execute on function public.mc_lt_record_wrap_send(
  uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean
) to service_role;

-- ── 6. the MasterCare Score check-off ────────────────────────────────────────
create or replace function public.mc_lt_record_mc_score(
  p_lead_id      uuid,
  p_completed_at timestamptz default null,
  p_dry_run      boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid();
  v_t     public.mc_lt_track;
  v_at    timestamptz := coalesce(p_completed_at, now());
  v_first boolean;
begin
  perform public.mc_lt_assert_access(p_lead_id);

  select * into v_t from public.mc_lt_track where lead_id = p_lead_id for update;
  if not found then
    raise exception 'This lead has no MasterCare Long-Term track yet. Start it first.' using errcode = '22023';
  end if;
  if v_t.stage not in ('wrap_packet', 'approved') then
    raise exception 'The MasterCare Score is checked off at the Submit Wrap Packet stage. This track is at "%".',
      public.mc_lt_stage_label(v_t.stage) using errcode = '22023';
  end if;
  if v_at > now() + interval '5 minutes' then
    raise exception 'The date and time the Score was completed cannot be in the future.' using errcode = '22023';
  end if;
  if v_at < v_t.created_at - interval '1 year' then
    raise exception 'That date is long before this track started. Check the date.' using errcode = '22023';
  end if;

  v_first := v_t.mc_score_completed_at is null;

  if coalesce(p_dry_run, false) then
    return jsonb_build_object('ok', true, 'dry_run', true, 'first_time', v_first, 'completed_at', v_at);
  end if;

  update public.mc_lt_track
     set mc_score_completed_at = v_at,
         mc_score_completed_by = v_actor,
         mc_score_recorded_at  = now()
   where id = v_t.id;

  insert into public.mc_lt_track_event (track_id, event_type, notes, actor_user_id, metadata)
  values (v_t.id, 'mc_score_completed',
          case when v_first then 'MasterCare Score completed ' else 'MasterCare Score completion time changed to ' end
          || to_char(v_at at time zone 'America/Los_Angeles', 'Mon FMDD, YYYY FMHH12:MI AM') || ' PT',
          v_actor,
          jsonb_build_object('completed_at', v_at, 'first_time', v_first,
                             'previous', case when v_first then null else to_jsonb(v_t.mc_score_completed_at) end));

  return jsonb_build_object('ok', true, 'dry_run', false, 'first_time', v_first)
         || public.mc_lt_track_json(v_t.id);
end;
$$;

revoke all on function public.mc_lt_record_mc_score(uuid, timestamptz, boolean) from public, anon;
grant execute on function public.mc_lt_record_mc_score(uuid, timestamptz, boolean) to authenticated;

-- ── 7. the resident's Wrap packet is marked submitted at conversion ──────────
create or replace function public.lead_wrap_submitted_on_convert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_t   public.mc_lt_track;
  v_who text;
begin
  begin
    select * into v_t from public.mc_lt_track where lead_id = new.id;
    if not found or v_t.wrap_submitted_at is null then
      return null;
    end if;
    select coalesce(nullif(btrim(up.display_name), ''), nullif(btrim(concat_ws(' ', up.first_name, up.last_name)), ''), up.email)
      into v_who from public.user_profile up where up.id = v_t.wrap_submitted_by;
    update public.resident r
       set wrap_packet_submitted    = true,
           wrap_packet_submitted_at = v_t.wrap_submitted_at,
           wrap_packet_submitted_by = 'Sent from lead' || coalesce(' by ' || v_who, '')
     where r.id = new.converted_resident_id
       and r.wrap_packet_submitted is not true;
  exception when others then
    raise warning 'lead_wrap_submitted_on_convert: lead % : %', new.id, sqlerrm;
  end;
  return null;
end;
$fn$;

revoke all on function public.lead_wrap_submitted_on_convert() from public, anon, authenticated;

create or replace trigger trg_lead_wrap_submitted_on_convert
  after update of converted_resident_id on public.lead
  for each row
  when (old.converted_resident_id is null and new.converted_resident_id is not null)
  execute function public.lead_wrap_submitted_on_convert();

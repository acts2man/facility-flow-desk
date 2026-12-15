-- ─────────────────────────────────────────────────────────────────────────────
-- MasterCare Long-Term: send the referral packet from the CRM.
--
-- WHAT THIS ADDS
--   1. a 'referral_sent' event type on mc_lt_track_event;
--   2. mc_lt_send_log      - one row per send of the referral email (RLS on, no
--                            policy, no grant to any client role);
--   3. mc_lt_record_referral_send() - the ONLY writer of that table. It stamps
--                            referral_sent_at/by on the track through the same
--                            rules mc_lt_track_advance already uses, and writes
--                            one mc_lt_track_event;
--   4. mc_lt_send_log_list() - the reader the lead card calls.
--
-- WHO CAN CALL WHAT
--   mc_lt_record_referral_send  -> service_role ONLY. The email is sent by the
--     edge function mc-referral-send, which authorizes the caller itself and then
--     calls this with the caller's user id in p_actor. It is NOT granted to
--     authenticated, because a browser that could call it could write "referral
--     sent to MasterCare" into the log without any email having left. The
--     function re-checks p_actor against the same five roles as
--     can_use_mc_lt_track() (mc_lt_actor_can_use) and that the lead is
--     MasterCare Long-Term, so it does not rely on the edge function alone.
--   mc_lt_send_log_list         -> authenticated, gated by mc_lt_assert_access()
--     exactly like mc_lt_track_get().
--
-- WHO CAN READ / WRITE mc_lt_send_log
--   Read:  only through mc_lt_send_log_list() - the five MC-LT roles, and only
--          for a MasterCare Long-Term lead. No table privilege for anon or
--          authenticated; no policy.
--   Write: only mc_lt_record_referral_send(), callable by service_role only.
--
-- SEVERAL EMAILS PER SEND (owner decision 2026-12-01). The edge function splits attachments across emails when they
--   exceed the per-email budget (_shared/emailBatching.ts). Each email is one mc_lt_send_log row; the rows of one send
--   share send_group and carry part_no / part_count. referral_sent_at/by is stamped ONLY by the call that records the
--   LAST part, so a send that stops part-way leaves the track unstamped and its earlier parts logged. Parts must be
--   recorded in order, and an unfinished group does not count as "already sent".
--
-- STAMPING RULE (decision, flagged in the PR)
--   referral_sent_at/by has so far been stamped only when the track LEAVES the
--   referral_packet stage (mc_lt_track_advance). A send now stamps it too, but
--   never moves it once set - the first stamp wins, exactly as advance does
--   (coalesce-style). The one exception: a TEST send may stamp a track nobody has
--   really sent on; the first REAL send then replaces that test stamp (and only a
--   stamp that a test row made). A send does not advance the stage.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. the new event type ────────────────────────────────────────────────────
alter table public.mc_lt_track_event drop constraint mc_lt_track_event_type_check;
alter table public.mc_lt_track_event add constraint mc_lt_track_event_type_check
  check (event_type = any (array[
    'stage_change', 'navigator_captured', 'followup_attempt',
    'referral_accepted', 'wrap_submitted', 'wrap_approved', 'note',
    'referral_sent'
  ]));

-- ── 2. the send log ──────────────────────────────────────────────────────────
create table if not exists public.mc_lt_send_log (
  id                uuid primary key default gen_random_uuid(),
  lead_id           uuid not null references public.lead(id) on delete cascade,
  track_id          uuid not null references public.mc_lt_track(id) on delete cascade,
  kind              text not null default 'referral',
  -- One send = one send_group. A send that needs several emails has one row per email.
  send_group        uuid not null,
  part_no           integer not null default 1,
  part_count        integer not null default 1,
  -- Who sent it, already mapped through effective_actor_uuid() (Troy -> the
  -- Executive Director seat), like every other "who" on the track.
  sent_by           uuid references public.user_profile(id) on delete set null,
  sent_at           timestamptz not null default now(),
  -- What actually went out. In a TEST send these are the owner's own address and
  -- no CC; intended_to / intended_cc then hold what a live send would have used.
  to_email          text not null,
  cc_emails         text[] not null default '{}',
  reply_to          text,
  subject           text not null,
  body_text         text not null,
  sender_note       text,
  -- lead_document ids and names at the moment of the send (no FK: deleting a
  -- document later must not erase the record of what was sent).
  document_ids      uuid[] not null,
  document_names    text[] not null,
  resend_message_id text,
  test_mode         boolean not null default false,
  -- True when an earlier REAL send for this lead already existed.
  is_resend         boolean not null default false,
  -- True when THIS row is the one that stamped referral_sent_at/by on the track.
  stamped_track     boolean not null default false,
  intended_to       text,
  intended_cc       text[],
  created_at        timestamptz not null default now(),

  constraint mc_lt_send_log_kind_check check (kind = 'referral'),
  constraint mc_lt_send_log_part_check check (part_count >= 1 and part_no between 1 and part_count),
  constraint mc_lt_send_log_group_part_uniq unique (send_group, part_no),
  constraint mc_lt_send_log_docs_check
    check (cardinality(document_ids) > 0 and cardinality(document_ids) = cardinality(document_names)),
  constraint mc_lt_send_log_to_check check (btrim(to_email) <> '')
);

comment on table public.mc_lt_send_log is
  'Every send of a MasterCare Long-Term referral email from the CRM. Written only by mc_lt_record_referral_send() (service_role); read only through mc_lt_send_log_list().';

create index if not exists mc_lt_send_log_lead_sent_idx
  on public.mc_lt_send_log (lead_id, sent_at desc);
create index if not exists mc_lt_send_log_group_idx
  on public.mc_lt_send_log (send_group);

alter table public.mc_lt_send_log enable row level security;
revoke all on table public.mc_lt_send_log from public, anon, authenticated;

-- ── 3. internal: may THIS user id use the track? (twin of can_use_mc_lt_track) ─
-- can_use_mc_lt_track() reads auth.uid(), which is null when the edge function
-- calls with the service role, so the same five roles are re-checked for an
-- explicit id. No grant: reachable only from the definer function below.
create or replace function public.mc_lt_actor_can_use(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_uid is not null and exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = p_uid
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'placement_agent', 'resident_services_coordinator', 'executive_director',
        'app_manager', 'office_manager'
      ])
  );
$$;

revoke all on function public.mc_lt_actor_can_use(uuid) from public, anon, authenticated;

-- ── 4. record one send ───────────────────────────────────────────────────────
-- Runs in two modes from the edge function: p_dry_run = true BEFORE the email is
-- sent (every check, nothing written, so a refusal stops the send), and the real
-- call AFTER Resend accepted it.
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
     where l.lead_id = p_lead_id and not l.test_mode and l.send_group <> p_send_group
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
                 where lead_id = p_lead_id and test_mode and stamped_track)));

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

revoke all on function public.mc_lt_record_referral_send(
  uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean
) from public, anon, authenticated;
grant execute on function public.mc_lt_record_referral_send(
  uuid, uuid, text, text[], text, text, text, text, uuid[], text[], text, boolean, boolean, text, text[], uuid, integer, integer, boolean
) to service_role;

-- ── 5. read the log for the card ─────────────────────────────────────────────
create or replace function public.mc_lt_send_log_list(p_lead_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.mc_lt_assert_access(p_lead_id);
  return jsonb_build_object('ok', true, 'sends', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', l.id, 'kind', l.kind, 'send_group', l.send_group, 'part_no', l.part_no, 'part_count', l.part_count, 'sent_by', l.sent_by, 'sent_at', l.sent_at,
             'to_email', l.to_email, 'cc_emails', to_jsonb(l.cc_emails), 'reply_to', l.reply_to,
             'subject', l.subject, 'body_text', l.body_text, 'sender_note', l.sender_note,
             'document_ids', to_jsonb(l.document_ids), 'document_names', to_jsonb(l.document_names),
             'test_mode', l.test_mode, 'is_resend', l.is_resend
           ) order by l.sent_at desc, l.part_no desc, l.id)
      from public.mc_lt_send_log l
     where l.lead_id = p_lead_id
  ), '[]'::jsonb));
end;
$$;

revoke all on function public.mc_lt_send_log_list(uuid) from public, anon;
grant execute on function public.mc_lt_send_log_list(uuid) to authenticated;

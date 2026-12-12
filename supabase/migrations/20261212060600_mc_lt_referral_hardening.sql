-- ─────────────────────────────────────────────────────────────────────────────
-- MasterCare Long-Term referral email: two fixes from an independent review of #1285.
--
-- 1. THE ATTACHMENT MUST BE THIS LEAD'S OWN FILE.
--    lead_document.file_url is client-written, and any login with pipeline access may insert a row. mc-referral-send
--    signs whatever object that URL names (in resident-documents / discharge-paperwork), so a row of type mc_referral
--    pointing at another resident's file would have been emailed to MasterCare. The function now refuses any object that
--    is not under this lead's own folder; this CHECK is the same rule in the database, so such a row cannot be stored.
--
--    The shape is what src/lib/supabaseStorageClient.js uploadFileToSupabase() writes for a lead document:
--      bucket  resident-documents
--      path    <lead_id>/<Date.now()>-<file name with everything outside [A-Za-z0-9._-] replaced by _>
--      url     https://<project host>/storage/v1/object/public/resident-documents/<lead_id>/<that file name>
--    The rule applies to document_type = 'mc_referral' ONLY. Every other lead document type is untouched. On live
--    (read 2026-12-01) there are no mc_referral rows, and the one lead_document row that exists already sits in its own
--    lead's folder, so nothing existing can fail it. The host is NOT checked here (the edge function checks it against
--    SUPABASE_URL); the lead id is compared case-insensitively because a storage key typed in capitals would still be
--    this lead's folder, and another lead's id differs by far more than case.
--
-- 2. ONE SEND AT A TIME PER LEAD.
--    Two requests (a double click, two tabs) could both read "nothing sent yet" and both email MasterCare before either was
--    logged. mc_lt_send_lock holds one row per lead while a send is running. mc_lt_send_lock_acquire() takes it atomically
--    (INSERT ... ON CONFLICT DO UPDATE ... WHERE the old row has expired) so exactly one caller gets it; the function
--    releases it when the send ends. A lock left by a crashed run expires after 10 minutes by itself.
--
-- WHO CAN READ / WRITE
--   mc_lt_send_lock: RLS on, no policy, no grant to anon / authenticated. Written only by the two functions below,
--   which are callable by service_role ONLY (the edge function). Nobody can read it from a browser.
--   The two functions check the same five roles and the same MasterCare Long-Term lead as the send itself.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. the attachment is the lead's own file ─────────────────────────────────
alter table public.lead_document
  add constraint lead_document_mc_referral_own_folder_check
  check (
    document_type is distinct from 'mc_referral'
    or (
      lead_id is not null
      and file_url is not null
      and file_url ~* (
        '^https://[^/?#]+/storage/v1/object/(public|sign|authenticated)/resident-documents/'
        || lead_id::text
        || '/[a-z0-9][a-z0-9._-]*$'
      )
    )
  );

-- ── 2. one send at a time per lead ───────────────────────────────────────────
create table if not exists public.mc_lt_send_lock (
  lead_id     uuid primary key references public.lead(id) on delete cascade,
  send_group  uuid not null,
  locked_by   uuid references public.user_profile(id) on delete set null,
  test_mode   boolean not null default false,
  started_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

comment on table public.mc_lt_send_lock is
  'One row per lead while a MasterCare Long-Term referral send is running. Taken and released only by mc_lt_send_lock_acquire / _release (service_role).';

alter table public.mc_lt_send_lock enable row level security;
revoke all on table public.mc_lt_send_lock from public, anon, authenticated;

create or replace function public.mc_lt_send_lock_acquire(
  p_lead_id     uuid,
  p_actor       uuid,
  p_send_group  uuid,
  p_test_mode   boolean default false,
  p_ttl_seconds integer default 600
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ttl int := least(greatest(coalesce(p_ttl_seconds, 600), 30), 1800);
  v_row public.mc_lt_send_lock;
begin
  if p_actor is null or not public.mc_lt_actor_can_use(p_actor) then
    raise exception 'Only placement, Resident Services, the office manager or an executive may send the MasterCare Long-Term referral.'
      using errcode = '42501';
  end if;
  if p_lead_id is null or p_send_group is null or not exists (select 1 from public.lead where id = p_lead_id) then
    raise exception 'Lead not found.' using errcode = '22023';
  end if;
  if not public.is_mc_lt_lead(p_lead_id) then
    raise exception 'This lead is not on MasterCare Long-Term. The referral email is for MasterCare Long-Term leads only.'
      using errcode = '22023';
  end if;

  -- Atomic: a concurrent caller blocks on the primary key until this statement commits, then finds a live row and gets
  -- nothing back. Only an EXPIRED row may be taken over.
  insert into public.mc_lt_send_lock as l (lead_id, send_group, locked_by, test_mode, started_at, expires_at)
  values (p_lead_id, p_send_group, public.effective_actor_uuid(p_actor), coalesce(p_test_mode, false),
          now(), now() + make_interval(secs => v_ttl))
  on conflict (lead_id) do update
     set send_group = excluded.send_group,
         locked_by  = excluded.locked_by,
         test_mode  = excluded.test_mode,
         started_at = excluded.started_at,
         expires_at = excluded.expires_at
   where l.expires_at <= now()
  returning * into v_row;

  if found then
    return jsonb_build_object('ok', true, 'acquired', true, 'expires_at', v_row.expires_at);
  end if;

  select * into v_row from public.mc_lt_send_lock where lead_id = p_lead_id;
  return jsonb_build_object('ok', true, 'acquired', false,
                            'started_at', v_row.started_at, 'expires_at', v_row.expires_at);
end;
$$;

-- Only the holder (same lead AND same send id) can release; anyone else's call changes nothing.
create or replace function public.mc_lt_send_lock_release(p_lead_id uuid, p_send_group uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_n int;
begin
  delete from public.mc_lt_send_lock where lead_id = p_lead_id and send_group = p_send_group;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'released', v_n > 0);
end;
$$;

revoke all on function public.mc_lt_send_lock_acquire(uuid, uuid, uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.mc_lt_send_lock_acquire(uuid, uuid, uuid, boolean, integer) to service_role;
revoke all on function public.mc_lt_send_lock_release(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mc_lt_send_lock_release(uuid, uuid) to service_role;

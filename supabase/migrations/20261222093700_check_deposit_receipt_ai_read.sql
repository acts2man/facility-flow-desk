-- Check Deposits: read the mobile deposit receipt photo with AI (prefill + mismatch flag).
--
-- WHAT IT ADDS
--   1. public.check_deposit_receipt_read: one row per AI read of a receipt photo (who asked, which photo, what was read).
--      Written ONLY by the edge function read-deposit-receipt: it starts a read through check_deposit_receipt_read_start()
--      (as the signed-in caller) and saves the answer through check_deposit_receipt_read_finish() (service_role only).
--      A browser can never write what "the AI read", so the auditor can trust it.
--   2. check_deposit_receipt_reads(ids): the latest clear (high/medium) AI read of each recorded deposit's OWN saved
--      photo, the same read check_deposit_ai_mismatch() uses, for the audit tab.
--   3. check_deposit_ai_mismatch(id): true when that read (confidence high or medium) disagrees with what was typed
--      (account last 4, amount, or confirmation number when both have one).
--   4. check_deposit_audit(): the live body (md5 6c716a86ae647dd1f3a15e5a3848a8fd, from 20261218144100) with ONE change:
--      the "flagged" test also counts check_deposit_ai_mismatch(), so an item whose photo disagrees with what was typed
--      needs an audit note to approve, exactly like a wrong account or amount does today.
--
-- WHAT IT DOES NOT CHANGE: no payment, invoice, billing, check_deposit row or task is written or changed by this file.
-- check_deposit_record(), check_deposit_list() and the payment trigger are untouched. A failed or missing AI read changes
-- nothing: the depositor types the values by hand as before and the audit works as before.
--
-- WHO CAN READ / WRITE
--   check_deposit_receipt_read: RLS on, no policy, no privilege for PUBLIC / anon / authenticated. service_role only.
--   check_deposit_receipt_read_start: SECURITY DEFINER, authenticated (re-checks can_use_check_deposits(), the deposit's
--     status, the photo's path, that the photo exists and was uploaded by the caller, and the cost limits).
--   check_deposit_receipt_read_finish: SECURITY DEFINER, service_role only.
--   check_deposit_receipt_reads: SECURITY DEFINER, authenticated, refuses anyone failing can_use_check_deposits().
--   check_deposit_ai_mismatch: internal, no grant to PUBLIC / anon / authenticated.
-- Cost limits (paid model calls): 30 per login per hour, 10 per deposit per day, 300 per day for everyone.

-- ── 1. table ──────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.check_deposit_receipt_read (
  id                uuid primary key default gen_random_uuid(),
  deposit_id        uuid not null references public.check_deposit (id) on delete restrict,
  receipt_path      text not null,
  requested_by      uuid not null,
  requested_at      timestamptz not null default now(),
  status            text not null default 'pending' check (status in ('pending', 'ok', 'failed')),
  read_last4        text check (read_last4 is null or read_last4 ~ '^[0-9]{4}$'),
  read_amount       numeric(12, 2) check (read_amount is null or read_amount > 0),
  read_date         date,
  read_confirmation text check (read_confirmation is null or length(read_confirmation) <= 64),
  read_confidence   text check (read_confidence is null or read_confidence in ('high', 'medium', 'low')),
  failure_reason    text check (failure_reason is null or length(failure_reason) <= 64),
  finished_at       timestamptz
);

comment on table public.check_deposit_receipt_read is
  'AI reads of Check Deposits receipt photos (read-deposit-receipt edge function). Service-role only; advisory: a read never changes a deposit by itself.';

create index if not exists check_deposit_receipt_read_dep_idx  on public.check_deposit_receipt_read (deposit_id, receipt_path, requested_at desc);
create index if not exists check_deposit_receipt_read_user_idx on public.check_deposit_receipt_read (requested_by, requested_at desc);
create index if not exists check_deposit_receipt_read_time_idx on public.check_deposit_receipt_read (requested_at desc);

alter table public.check_deposit_receipt_read enable row level security;
revoke all on table public.check_deposit_receipt_read from public, anon, authenticated;
grant all on table public.check_deposit_receipt_read to service_role;

-- ── 2. start a read (as the signed-in caller) ─────────────────────────────────────────────────────────────────────
create or replace function public.check_deposit_receipt_read_start(p_deposit_id uuid, p_receipt_path text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_path text := nullif(btrim(p_receipt_path), '');
  v_stat text;
  n      integer;
  v_id   uuid;
begin
  if v_uid is null or not public.can_use_check_deposits() then
    raise exception 'Only accounting, the office manager or executives can use Check Deposits.' using errcode = '42501';
  end if;

  select status into v_stat from public.check_deposit where id = p_deposit_id;
  if v_stat is null then
    raise exception 'This check is not in the deposit queue.' using errcode = '22023';
  end if;
  if v_stat not in ('to_deposit', 'problem') then
    raise exception 'This check''s deposit is already recorded.' using errcode = '22023';
  end if;

  -- Same path rule as check_deposit_record(): one photo directly under this deposit, named by a uuid.
  if v_path is null
     or v_path !~ ('^' || p_deposit_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$') then
    raise exception 'The receipt photo is not stored under this check.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'check-deposit-receipts' and o.name = v_path
       and (o.owner = v_uid or o.owner_id = v_uid::text)
  ) then
    raise exception 'The receipt photo was not found. Upload it again.' using errcode = '22023';
  end if;

  -- One start at a time, so the counts below cannot be raced past the limits.
  perform pg_advisory_xact_lock(hashtextextended('check_deposit_receipt_read_start', 0));
  select count(*) into n from public.check_deposit_receipt_read
   where requested_by = v_uid and requested_at > now() - interval '1 hour';
  if n >= 30 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.check_deposit_receipt_read
   where deposit_id = p_deposit_id and requested_at > now() - interval '1 day';
  if n >= 10 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select count(*) into n from public.check_deposit_receipt_read
   where requested_at > now() - interval '1 day';
  if n >= 300 then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  insert into public.check_deposit_receipt_read (deposit_id, receipt_path, requested_by)
  values (p_deposit_id, v_path, v_uid)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'read_id', v_id, 'receipt_path', v_path);
end;
$$;

revoke all on function public.check_deposit_receipt_read_start(uuid, text) from public, anon;
grant execute on function public.check_deposit_receipt_read_start(uuid, text) to authenticated, service_role;

-- ── 3. save the answer (edge function, service_role only) ─────────────────────────────────────────────────────────
create or replace function public.check_deposit_receipt_read_finish(
  p_read_id uuid,
  p_ok boolean,
  p_last4 text default null,
  p_amount numeric default null,
  p_date date default null,
  p_confirmation text default null,
  p_confidence text default null,
  p_failure_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_l4   text := nullif(regexp_replace(coalesce(p_last4, ''), '[^0-9]', '', 'g'), '');
  v_conf text := nullif(left(btrim(coalesce(p_confirmation, '')), 64), '');
begin
  if v_l4 is not null and v_l4 !~ '^[0-9]{4}$' then v_l4 := null; end if;
  update public.check_deposit_receipt_read
     set status = case when p_ok then 'ok' else 'failed' end,
         read_last4 = case when p_ok then v_l4 end,
         read_amount = case when p_ok and p_amount > 0 then round(p_amount, 2) end,
         read_date = case when p_ok then p_date end,
         read_confirmation = case when p_ok then v_conf end,
         read_confidence = case when p_ok and p_confidence in ('high', 'medium', 'low') then p_confidence
                                when p_ok then 'low' end,
         failure_reason = case when p_ok then null else left(coalesce(nullif(btrim(p_failure_reason), ''), 'failed'), 64) end,
         finished_at = now()
   where id = p_read_id and status = 'pending';
  return jsonb_build_object('ok', found);
end;
$$;

revoke all on function public.check_deposit_receipt_read_finish(uuid, boolean, text, numeric, date, text, text, text) from public, anon, authenticated;
grant execute on function public.check_deposit_receipt_read_finish(uuid, boolean, text, numeric, date, text, text, text) to service_role;

-- ── 4. does the AI read of the saved photo disagree with what was typed? ──────────────────────────────────────────
create or replace function public.check_deposit_ai_mismatch(p_deposit_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select coalesce((
    select (r.read_last4 is not null and r.read_last4 is distinct from d.receipt_last4)
        or (r.read_amount is not null and (d.receipt_amount is null or abs(r.read_amount - d.receipt_amount) >= 0.005))
        or (regexp_replace(coalesce(r.read_confirmation, ''), '[^A-Za-z0-9]', '', 'g') <> ''
            and regexp_replace(coalesce(d.confirmation_number, ''), '[^A-Za-z0-9]', '', 'g') <> ''
            and lower(regexp_replace(r.read_confirmation, '[^A-Za-z0-9]', '', 'g'))
                <> lower(regexp_replace(d.confirmation_number, '[^A-Za-z0-9]', '', 'g')))
      from public.check_deposit d
      join lateral (
        select x.* from public.check_deposit_receipt_read x
         where x.deposit_id = d.id and x.receipt_path = d.receipt_path
           and x.status = 'ok' and x.read_confidence in ('high', 'medium')
         order by x.requested_at desc limit 1
      ) r on true
     where d.id = p_deposit_id and d.receipt_path is not null
  ), false);
$$;

revoke all on function public.check_deposit_ai_mismatch(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_ai_mismatch(uuid) to service_role;

-- ── 5. the audit tab: latest AI read of each deposit's saved photo ────────────────────────────────────────────────
create or replace function public.check_deposit_receipt_reads(p_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_out jsonb;
begin
  if auth.uid() is null or not public.can_use_check_deposits() then
    raise exception 'Only accounting, the office manager or executives can open Check Deposits.' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) > 500 then
    raise exception 'Ask for at most 500 deposits.' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'deposit_id', d.id,
           'receipt_path', r.receipt_path,
           'last4', r.read_last4,
           'amount', r.read_amount,
           'date', r.read_date,
           'confirmation', r.read_confirmation,
           'confidence', r.read_confidence,
           'read_at', r.finished_at)), '[]'::jsonb)
    into v_out
    from public.check_deposit d
    join lateral (
      select x.* from public.check_deposit_receipt_read x
       where x.deposit_id = d.id and x.receipt_path = d.receipt_path
         and x.status = 'ok' and x.read_confidence in ('high', 'medium')
       order by x.requested_at desc limit 1
    ) r on true
   where d.id = any (p_ids) and d.receipt_path is not null;
  return v_out;
end;
$$;

revoke all on function public.check_deposit_receipt_reads(uuid[]) from public, anon;
grant execute on function public.check_deposit_receipt_reads(uuid[]) to authenticated, service_role;

-- ── 6. audit: the live body plus ONE change (the photo/typed mismatch counts as a flag) ──────────────────────────
create or replace function public.check_deposit_audit(p_ids uuid[], p_action text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_note  text := nullif(btrim(p_note), '');
  d       public.check_deposit%rowtype;
  v_done  int := 0;
  v_flag  boolean;
  v_t     record;
  v_drafts jsonb := '[]'::jsonb;
begin
  if auth.uid() is null or not public.can_use_check_deposits() then
    raise exception 'Only accounting, the office manager or executives can audit check deposits.' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('approve', 'problem', 'resolve') then
    raise exception 'Unknown audit action.' using errcode = '22023';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 200 then
    raise exception 'Choose between 1 and 200 deposits.' using errcode = '22023';
  end if;
  if p_action in ('problem', 'resolve') and v_note is null then
    raise exception 'Add a note saying what is wrong or how it was fixed.' using errcode = '22023';
  end if;

  for d in select * from public.check_deposit where id = any (p_ids) order by id for update loop
    if d.deposited_by is not distinct from v_actor then
      raise exception 'You recorded this deposit, so someone else has to audit it.' using errcode = '42501';
    end if;
    if p_action in ('approve', 'problem') and d.status <> 'to_audit' then
      raise exception 'A deposit can only be audited while it is waiting for audit.' using errcode = '22023';
    end if;
    if p_action = 'resolve' and d.status <> 'problem' then
      raise exception 'Only a deposit marked as a problem can be resolved.' using errcode = '22023';
    end if;
    if p_action = 'resolve' then
      select t.status, coalesce(l.name, t.to_llc_id) as to_name into v_t
        from public.intercompany_transfer t left join public.llc l on l.llc_id = t.to_llc_id
       where t.check_deposit_id = d.id and t.status in ('pending', 'in_transit') limit 1;
      if found then
        raise exception 'This check''s transfer to % is still %. It resolves by itself when the transfer is confirmed; cancel the transfer first to resolve it another way.',
          v_t.to_name, case v_t.status when 'pending' then 'waiting to be sent' else 'in transit' end
          using errcode = '22023';
      end if;
    end if;

    v_flag := not coalesce(d.account_match, false)
              or not (abs(coalesce(d.receipt_amount, 0) - public.check_deposit_expected_amount(d.id)) < 0.005)
              or not (coalesce(d.receipt_last4, '') = any (public.check_deposit_expected_last4(d.id)))
              or public.check_deposit_ai_mismatch(d.id);
    if p_action = 'approve' and v_flag and v_note is null then
      raise exception 'This deposit does not match the check. Add a note saying why it is still right, or mark it as a problem.'
        using errcode = '22023';
    end if;

    update public.check_deposit
       set status = case p_action when 'problem' then 'problem' else 'approved' end,
           audited_by = v_actor, audited_at = now(),
           audit_note = coalesce(v_note, audit_note),
           updated_at = now()
     where id = d.id;

    insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
    values (d.id, case p_action when 'approve' then 'approved' when 'problem' then 'problem' else 'resolved' end,
            v_actor, jsonb_build_object('note', v_note, 'flagged', v_flag));
    v_done := v_done + 1;

    -- A check that went into another company's account drafts the transfer that moves it (and the send task).
    if p_action = 'problem' then
      v_drafts := v_drafts || jsonb_build_array(
        jsonb_build_object('deposit_id', d.id) || public.check_deposit_draft_transfer(d.id, v_actor));
    end if;
  end loop;

  if v_done <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'One of those deposits was not found.' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true, 'count', v_done, 'transfers', v_drafts);
end;
$$;

revoke all on function public.check_deposit_audit(uuid[], text, text) from public, anon;
grant execute on function public.check_deposit_audit(uuid[], text, text) to authenticated, service_role;

notify pgrst, 'reload schema';

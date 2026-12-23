-- Check Deposits: a check deposited into the WRONG company's account drafts the intercompany transfer that moves it.
--
-- Owner request (2026-12-18). Until now "Mark a problem" on Billing > Check Deposits only moved the check to the
-- Problems tab with a note; someone then had to type the transfer by hand on Intercompany Transfers, and someone else
-- had to press Resolve on the check. Now:
--
--   1. DRAFT. When an auditor marks a deposit as a problem and its receipt's last 4 belongs to ONE active bank account of
--      ANOTHER company (and the check paid exactly one company), the CRM drafts a pending intercompany_transfer:
--      from the company that owns the account it went into, from that account, to the company the check paid, to that
--      company's account when it has exactly one active account. Amount = the receipt amount. No invoice is attached
--      and confirming it posts NO payment (the check already paid its invoices; only the cash is in the wrong bank).
--      The transfer carries check_deposit_id, so it is tied to the check (at most one live transfer per check).
--   2. SEND. The same step gives a task (task_type 'intercompany_send', due today) to the person who does the bank
--      transfers: the holder of the 'operations' routing token (functional_assignment.additional_roles; the same token
--      the Error Found flow uses, docs/TASK_ERROR_FOUND_ROUTING.md), else the oldest active executive_director. By role,
--      never by name. The task closes by itself when the transfer is marked in transit (or confirmed); a signed-in
--      "Mark done" while the transfer is still pending is refused, so the task cannot be closed without sending.
--   3. CHECK THE BANK. Marking it in transit already gives accounting a task due the expected date
--      (trg_intercompany_transfer_transit_task, migration 20261216231500; unchanged here).
--   4. RESOLVE. Confirming the transfer resolves the check's problem by itself (status approved, note says why).
--      A manual Resolve is refused while the check's transfer is still pending or in transit. Canceling the transfer
--      cancels the send task and leaves the check as a problem, to be fixed by hand. If the depositor re-records the
--      receipt (it was typed wrong), a still-pending drafted transfer is canceled; one already in transit blocks it.
--
-- Also: problems already open when this ships that fit rule 1 get their transfer and task drafted now (one on
-- 2026-12-18: a check for LLC-0006 deposited into the LLC-0003 account ending 7959).
--
-- Writes intercompany_transfer, task, task_event, check_deposit, check_deposit_event only. Nothing here writes
-- accounting_payment, accounting_invoice, billing_profile or any bank table, and nothing changes how billing runs.

-- ── 1. link column ────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.intercompany_transfer
  add column if not exists check_deposit_id uuid references public.check_deposit (id) on delete restrict;

create unique index if not exists uq_intercompany_transfer_check_deposit_live
  on public.intercompany_transfer (check_deposit_id)
  where check_deposit_id is not null and status <> 'canceled';

create unique index if not exists uq_task_intercompany_send_open
  on public.task (source_entity_id)
  where task_type = 'intercompany_send' and status not in ('approved', 'cancelled');

-- ── 2. who sends bank transfers: the 'operations' token holder, else the oldest executive director ────────────────
create or replace function public.intercompany_send_assignee()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where coalesce(up.is_active, false)
        and not coalesce(up.exclude_from_task_assignment, false)
        and (fa.assigned_role = 'operations'
             or (jsonb_typeof(fa.additional_roles) = 'array' and fa.additional_roles ? 'operations'))
      order by up.created_at
      limit 1),
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where coalesce(up.is_active, false)
        and not coalesce(up.exclude_from_task_assignment, false)
        and public.normalize_role(fa.assigned_role) = 'executive_director'
      order by up.created_at
      limit 1));
$$;

revoke all on function public.intercompany_send_assignee() from public, anon, authenticated;
grant execute on function public.intercompany_send_assignee() to service_role;

-- ── 3. draft the transfer + the send task for one problem deposit ─────────────────────────────────────────────────
-- Internal (no client grant). Returns {drafted, transfer_id, reason}. Never raises for a "does not fit" case.
create or replace function public.check_deposit_draft_transfer(p_deposit_id uuid, p_actor uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  d          public.check_deposit%rowtype;
  v_llcs     text[];
  v_to_llc   text;
  v_from     public.bank_account%rowtype;
  v_n_from   int;
  v_to_acct  uuid;
  v_to_l4    text;
  v_existing uuid;
  v_resident uuid;
  v_reason   uuid;
  v_ict      uuid;
  v_sender   uuid;
  v_task     uuid;
  v_from_nm  text;
  v_to_nm    text;
  v_today    date := (now() at time zone 'America/Los_Angeles')::date;
  v_check    text;
begin
  select * into d from public.check_deposit where id = p_deposit_id for update;
  if not found then
    return jsonb_build_object('drafted', false, 'reason', 'not_found');
  end if;
  if d.status <> 'problem' then
    return jsonb_build_object('drafted', false, 'reason', 'not_a_problem');
  end if;

  select id into v_existing from public.intercompany_transfer
   where check_deposit_id = d.id and status <> 'canceled' limit 1;
  if v_existing is not null then
    return jsonb_build_object('drafted', false, 'reason', 'already_drafted', 'transfer_id', v_existing);
  end if;

  if d.receipt_last4 is null or d.receipt_amount is null or d.receipt_amount <= 0 then
    return jsonb_build_object('drafted', false, 'reason', 'no_receipt');
  end if;
  if d.receipt_last4 = any (public.check_deposit_expected_last4(d.id)) then
    return jsonb_build_object('drafted', false, 'reason', 'right_account');
  end if;

  v_llcs := public.check_deposit_llcs(d.id);
  if cardinality(v_llcs) <> 1 then
    return jsonb_build_object('drafted', false, 'reason', 'several_companies');
  end if;
  v_to_llc := v_llcs[1];

  select count(*) into v_n_from
    from public.bank_account ba
   where coalesce(ba.active, true)
     and right(regexp_replace(coalesce(ba.last_four, ''), '[^0-9]', '', 'g'), 4) = d.receipt_last4;
  if v_n_from <> 1 then
    return jsonb_build_object('drafted', false,
                              'reason', case when v_n_from = 0 then 'unknown_account' else 'ambiguous_account' end);
  end if;
  select * into v_from
    from public.bank_account ba
   where coalesce(ba.active, true)
     and right(regexp_replace(coalesce(ba.last_four, ''), '[^0-9]', '', 'g'), 4) = d.receipt_last4;
  if v_from.llc_id is null or v_from.llc_id = v_to_llc then
    return jsonb_build_object('drafted', false, 'reason', 'unknown_account');
  end if;

  -- The receiving account, only when the company has exactly one active account.
  select (array_agg(ba.id))[1], (array_agg(right(regexp_replace(ba.last_four, '[^0-9]', '', 'g'), 4)))[1]
    into v_to_acct, v_to_l4
    from public.bank_account ba
   where coalesce(ba.active, true) and ba.llc_id = v_to_llc
  having count(*) = 1;

  -- One resident on every live payment of the check, else none.
  select (array_agg(distinct ap.resident_id))[1] into v_resident
    from public.check_deposit_payment l
    join public.accounting_payment ap on ap.id = l.payment_id
   where l.deposit_id = d.id
     and not coalesce(ap.is_soft_deleted, false)
     and coalesce(ap.status, '') <> 'reversed'
  having count(distinct ap.resident_id) = 1 and count(*) filter (where ap.resident_id is null) = 0;

  select id into v_reason from public.intercompany_reason
   where lower(label) = lower('Internal deposit error (our mistake)') limit 1;

  select coalesce(name, v_from.llc_id) into v_from_nm from public.llc where llc_id = v_from.llc_id;
  select coalesce(name, v_to_llc) into v_to_nm from public.llc where llc_id = v_to_llc;
  v_from_nm := coalesce(v_from_nm, v_from.llc_id);
  v_to_nm := coalesce(v_to_nm, v_to_llc);
  v_check := coalesce('#' || ltrim(nullif(btrim(d.reference_number), ''), '#'), '(no number)');

  insert into public.intercompany_transfer (from_llc_id, to_llc_id, resident_id, invoice_id, amount, expected_by,
                                            reference, reason, reason_id, status, payment_method,
                                            from_bank_account_id, to_bank_account_id, check_deposit_id)
  values (v_from.llc_id, v_to_llc, v_resident, null, d.receipt_amount, null,
          'Check ' || v_check || ' deposited to wrong account (...' || d.receipt_last4 || ')',
          'Drafted automatically from Check Deposits. Check ' || v_check || ' for ' || v_to_nm
            || ' was mobile deposited into ' || v_from_nm || '''s account ending ' || d.receipt_last4
            || coalesce(' on ' || to_char(d.deposit_date, 'MM/DD/YYYY'), '')
            || '. The check already paid its invoices in the CRM, so confirming this transfer posts no payment; '
            || 'it only moves the cash to ' || v_to_nm
            || coalesce('''s account ending ' || v_to_l4, '') || '.',
          v_reason, 'pending', 'intercompany', v_from.id, v_to_acct, d.id)
  returning id into v_ict;

  insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
  values (d.id, 'transfer_drafted', p_actor,
          jsonb_build_object('transfer_id', v_ict, 'from_llc_id', v_from.llc_id, 'to_llc_id', v_to_llc,
                             'from_last4', d.receipt_last4, 'to_last4', v_to_l4, 'amount', d.receipt_amount));

  v_sender := public.intercompany_send_assignee();
  if v_sender is not null then
    insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                             assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                             department, last_activity_at)
    values (
      'Send bank transfer ' || public.check_deposit_money(d.receipt_amount) || ': ' || v_from_nm
        || ' ...' || d.receipt_last4 || ' to ' || v_to_nm || coalesce(' ...' || v_to_l4, ''),
      'Check ' || v_check || ' for ' || v_to_nm || ' was deposited into the wrong account (' || v_from_nm
        || ' ...' || d.receipt_last4 || '). The CRM drafted the intercompany transfer to move it back.'
        || E'\nAmount: ' || public.check_deposit_money(d.receipt_amount)
        || E'\nFrom: ' || v_from_nm || ' ...' || d.receipt_last4
        || E'\nTo: ' || v_to_nm || coalesce(' ...' || v_to_l4, ' (pick the account)')
        || E'\nSend it at the bank, then on Intercompany Transfers press Transfer on it and enter the date you sent it '
        || 'and the date it should arrive. Accounting then gets a task to check the bank on that date.'
        || E'\nOpen: /intercompany-transfers',
      'The transfer is marked in transit on Intercompany Transfers. This task closes by itself when it is.',
      v_today, 'normal', 'auto', 'intercompany_send',
      v_sender, coalesce(p_actor, v_sender), v_sender, 'pending', 'intercompany_transfer', v_ict,
      'accounting', now()
    )
    returning id into v_task;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task, 'created', null, 'pending', p_actor, 'Created when a check deposit was marked as a problem (wrong account)');
  end if;

  return jsonb_build_object('drafted', true, 'transfer_id', v_ict, 'task_id', v_task,
                            'from_llc_id', v_from.llc_id, 'to_llc_id', v_to_llc,
                            'from_last4', d.receipt_last4, 'to_last4', v_to_l4, 'amount', d.receipt_amount);
end;
$$;

revoke all on function public.check_deposit_draft_transfer(uuid, uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_draft_transfer(uuid, uuid) to service_role;

-- ── 4. the transfer moving on closes the send task and, when confirmed, resolves the check ────────────────────────
create or replace function public.intercompany_transfer_check_deposit_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_task  uuid;
  v_dep   public.check_deposit%rowtype;
begin
  if new.status is not distinct from old.status then
    return null;
  end if;
  begin
    select id into v_task from public.task
     where task_type = 'intercompany_send' and source_entity_id = new.id
       and status not in ('approved', 'cancelled')
     limit 1;

    if v_task is not null and new.status in ('in_transit', 'confirmed') then
      update public.task
         set status = 'approved', closed_at = now(), reviewed_at = now(),
             review_note = 'Closed automatically: the transfer was marked ' || replace(new.status, '_', ' ') || '.',
             last_activity_at = now(), updated_at = now()
       where id = v_task;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_task, 'approved', 'pending', 'approved', v_actor, 'Transfer marked ' || replace(new.status, '_', ' '));
    elsif v_task is not null and new.status = 'canceled' then
      update public.task
         set status = 'cancelled', closed_at = now(),
             review_note = 'Closed automatically: the transfer was canceled.',
             last_activity_at = now(), updated_at = now()
       where id = v_task;
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_task, 'cancelled', 'pending', 'cancelled', v_actor, 'Transfer canceled');
    end if;

    if new.check_deposit_id is not null then
      select * into v_dep from public.check_deposit where id = new.check_deposit_id for update;
      if found and new.status = 'confirmed' and v_dep.status = 'problem' then
        update public.check_deposit
           set status = 'approved', audited_by = v_actor, audited_at = now(),
               audit_note = 'Resolved automatically: the transfer to the right account was confirmed.',
               updated_at = now()
         where id = v_dep.id;
        insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
        values (v_dep.id, 'resolved', v_actor,
                jsonb_build_object('transfer_id', new.id, 'automatic', true,
                                   'note', 'Transfer to the right account confirmed'));
      elsif found and new.status in ('in_transit', 'canceled') then
        insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
        values (v_dep.id, 'transfer_' || new.status, v_actor, jsonb_build_object('transfer_id', new.id));
      end if;
    end if;
  exception when others then
    raise warning 'intercompany_transfer_check_deposit_sync: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.intercompany_transfer_check_deposit_sync() from public, anon, authenticated;

drop trigger if exists trg_intercompany_transfer_check_deposit_sync on public.intercompany_transfer;
create trigger trg_intercompany_transfer_check_deposit_sync
  after update of status on public.intercompany_transfer
  for each row execute function public.intercompany_transfer_check_deposit_sync();

-- ── 5. the send task cannot be marked done while the transfer is still pending ────────────────────────────────────
create or replace function public.intercompany_transfer_status_of(p_id uuid)
returns setof text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select status from public.intercompany_transfer where id = p_id;
$$;

revoke all on function public.intercompany_transfer_status_of(uuid) from public, anon;
grant execute on function public.intercompany_transfer_status_of(uuid) to authenticated, service_role;

create or replace function public.task_intercompany_send_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated'
     and new.status in ('submitted', 'approved')
     and old.status is distinct from new.status
     and exists (select 1 from public.intercompany_transfer_status_of(new.source_entity_id) s where s = 'pending') then
    raise exception 'Send the transfer at the bank, then press Transfer on it on Intercompany Transfers. This task closes by itself.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.task_intercompany_send_guard() from public, anon;

drop trigger if exists trg_task_intercompany_send_guard on public.task;
create trigger trg_task_intercompany_send_guard
  before update of status on public.task
  for each row
  when (new.task_type = 'intercompany_send')
  execute function public.task_intercompany_send_guard();

-- ── 6. read: the transfer drafted for each check (for the Check Deposits screen) ──────────────────────────────────
create or replace function public.check_deposit_transfers()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_use_check_deposits() then
    raise exception 'Only accounting, the office manager or executives can open Check Deposits.' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'deposit_id', t.check_deposit_id,
             'transfer_id', t.id,
             'status', t.status,
             'amount', t.amount,
             'expected_by', t.expected_by,
             'from_llc_id', t.from_llc_id,
             'from_name', fl.name,
             'from_last4', right(regexp_replace(coalesce(fa.last_four, ''), '[^0-9]', '', 'g'), 4),
             'to_llc_id', t.to_llc_id,
             'to_name', tl.name,
             'to_last4', nullif(right(regexp_replace(coalesce(ta.last_four, ''), '[^0-9]', '', 'g'), 4), ''),
             'created_at', t.created_at
           ) order by t.created_at desc), '[]'::jsonb)
      from public.intercompany_transfer t
      left join public.llc fl on fl.llc_id = t.from_llc_id
      left join public.llc tl on tl.llc_id = t.to_llc_id
      left join public.bank_account fa on fa.id = t.from_bank_account_id
      left join public.bank_account ta on ta.id = t.to_bank_account_id
     where t.check_deposit_id is not null
  );
end;
$$;

revoke all on function public.check_deposit_transfers() from public, anon;
grant execute on function public.check_deposit_transfers() to authenticated, service_role;

-- ── 7. the audit and record functions: live bodies (20261215163300) plus the transfer steps ──────────────────────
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
              or not (coalesce(d.receipt_last4, '') = any (public.check_deposit_expected_last4(d.id)));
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

create or replace function public.check_deposit_record(
  p_id uuid,
  p_receipt_path text,
  p_last4 text,
  p_amount numeric,
  p_confirmation text default null,
  p_deposit_date date default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_actor   uuid := public.effective_actor_uuid(auth.uid());
  d         public.check_deposit%rowtype;
  v_path    text := nullif(btrim(p_receipt_path), '');
  v_last4   text := nullif(regexp_replace(coalesce(p_last4, ''), '[^0-9]', '', 'g'), '');
  v_exp_amt numeric;
  v_exp_l4  text[];
  v_acct_ok boolean;
  v_amt_ok  boolean;
  v_today   date := (now() at time zone 'America/Los_Angeles')::date;
  v_tid     uuid;
  v_tstat   text;
begin
  if v_uid is null or not public.can_use_check_deposits() then
    raise exception 'Only accounting, the office manager or executives can record a check deposit.' using errcode = '42501';
  end if;

  select * into d from public.check_deposit where id = p_id for update;
  if not found then
    raise exception 'This check is not in the deposit queue.' using errcode = '22023';
  end if;
  if d.status not in ('to_deposit', 'problem') then
    raise exception 'This check''s deposit is already recorded.' using errcode = '22023';
  end if;

  -- A transfer drafted for this check (wrong account): a new receipt means the first one was wrong or the check was
  -- re-deposited, so a transfer that was not sent yet is canceled; one already sent blocks the new receipt.
  select t.id, t.status into v_tid, v_tstat from public.intercompany_transfer t
   where t.check_deposit_id = d.id and t.status in ('pending', 'in_transit', 'confirmed') limit 1;
  if v_tid is not null and v_tstat <> 'pending' then
    raise exception 'The transfer for this check is already % on Intercompany Transfers. Cancel it there first.',
      case v_tstat when 'in_transit' then 'in transit' else 'confirmed' end using errcode = '22023';
  end if;

  if v_path is null then
    raise exception 'Add a photo of the bank''s deposit confirmation.' using errcode = '22023';
  end if;
  if v_path !~ ('^' || d.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$') then
    raise exception 'The receipt photo is not stored under this check.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from storage.objects o
     where o.bucket_id = 'check-deposit-receipts' and o.name = v_path
       and (o.owner = v_uid or o.owner_id = v_uid::text)
  ) then
    raise exception 'The receipt photo was not found. Upload it again.' using errcode = '22023';
  end if;
  if v_last4 is null or length(v_last4) <> 4 then
    raise exception 'Type the last 4 digits of the account shown on the receipt.' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Type the amount shown on the receipt.' using errcode = '22023';
  end if;
  if p_deposit_date is not null and (p_deposit_date > v_today or p_deposit_date < v_today - 60) then
    raise exception 'The deposit date must be within the last 60 days.' using errcode = '22023';
  end if;

  if v_tid is not null then
    update public.intercompany_transfer
       set status = 'canceled', canceled_at = now(),
           cancel_reason = 'Canceled automatically: a new deposit receipt was recorded for this check on Check Deposits.'
     where id = v_tid and status = 'pending';
  end if;

  v_exp_amt := public.check_deposit_expected_amount(d.id);
  v_exp_l4  := public.check_deposit_expected_last4(d.id);
  v_acct_ok := v_last4 = any (v_exp_l4);
  v_amt_ok  := abs(round(p_amount, 2) - v_exp_amt) < 0.005;

  update public.check_deposit
     set status = 'to_audit',
         deposited_by = v_actor,
         deposited_at = now(),
         deposit_date = coalesce(p_deposit_date, v_today),
         receipt_path = v_path,
         receipt_last4 = v_last4,
         receipt_amount = round(p_amount, 2),
         confirmation_number = nullif(btrim(p_confirmation), ''),
         deposit_note = nullif(btrim(p_note), ''),
         expected_amount = v_exp_amt,
         expected_last4 = v_exp_l4,
         account_match = v_acct_ok,
         amount_match = v_amt_ok,
         audited_by = null, audited_at = null, audit_note = null,
         updated_at = now()
   where id = d.id;

  insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
  values (d.id, case when d.status = 'problem' then 're_recorded' else 'deposited' end, v_actor,
          jsonb_build_object('receipt_path', v_path, 'last4', v_last4, 'amount', round(p_amount, 2),
                             'confirmation', nullif(btrim(p_confirmation), ''), 'expected_amount', v_exp_amt,
                             'expected_last4', to_jsonb(v_exp_l4), 'account_match', v_acct_ok,
                             'amount_match', v_amt_ok, 'note', nullif(btrim(p_note), '')));

  if d.task_id is not null then
    update public.task
       set status = 'approved', reviewed_at = coalesce(reviewed_at, now()), closed_at = coalesce(closed_at, now()),
           last_activity_at = now(),
           review_note = 'Closed automatically - deposit receipt saved on Check Deposits.'
     where id = d.task_id and status in ('pending', 'rework', 'submitted');
    if found then
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (d.task_id, 'approved', 'pending', 'approved', v_actor, 'Deposit receipt saved on Check Deposits');
    end if;
  end if;

  return jsonb_build_object('ok', true, 'account_match', v_acct_ok, 'amount_match', v_amt_ok,
                            'expected_amount', v_exp_amt, 'expected_last4', to_jsonb(v_exp_l4));
end;
$$;

revoke all on function public.check_deposit_record(uuid, text, text, numeric, text, date, text) from public, anon;
grant execute on function public.check_deposit_record(uuid, text, text, numeric, text, date, text) to authenticated, service_role;

-- ── 8. problems already open that fit: draft them now ────────────────────────────────────────────────────────────
do $$
declare
  r record;
  v jsonb;
begin
  for r in select id from public.check_deposit
            where status = 'problem' and coalesce(account_match, true) = false
            order by posted_at loop
    v := public.check_deposit_draft_transfer(r.id, null);
    raise notice 'check deposit %: %', r.id, v;
  end loop;
end $$;

notify pgrst, 'reload schema';

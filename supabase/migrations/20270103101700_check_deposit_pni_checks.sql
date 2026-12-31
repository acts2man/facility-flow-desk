-- Check Deposits: a check posted only to a resident's PNI account now reaches the queue too.
--
-- Why (2026-12-30): a $200 PNI check (CEPS, #1441429, LLC-0008) posted on 2026-12-18 never reached Check Deposits. The
-- queue was opened only by the trigger on accounting_payment, and a check posted from the PNI tab ("Add deposit") writes
-- a pni_transaction row and no payment row, so it was skipped. Owner decision: fix it going forward only. No old PNI
-- row is loaded into the queue, and editing an old row never adds it (the trigger acts on INSERT only).
--
-- What a PNI row needs to open (or join) a queue item, all of:
--   * txn_type 'deposit', amount > 0, not voided, not deleted, not written off;
--   * not cash_not_deposited (owner-cashed checks never go to the bank);
--   * bank_transaction_id null (posted from a bank deposit already imported = deposited already);
--   * inserted by a signed-in login (auth.uid() set): imports and data migrations run without one and stay out;
--   * it is a check: payment_method 'check', OR payment_method blank AND the reference is a check number (3-10 digits,
--     optionally written "#1234", "Check #1234", "Chk 1234"). The PNI tab's Add deposit form now asks how it was paid,
--     so blank methods stop for new rows; the reference rule covers any other writer. Cash, ACH, card, other stay out.
--
-- One physical check = one item, the same key the payment side uses: check_group_id, else company + check number +
-- date, else the row itself. So a check split between invoices and PNI (Post Payment, one check_group_id) is ONE item
-- whichever row is written first, and its expected amount is payments + PNI (each PNI row counted once).
--
-- Nothing here writes accounting_payment, accounting_invoice, pni_transaction or any bank table. A fault in the queue
-- never blocks the PNI deposit: it is caught and raised as a WARNING (same as the payment trigger).

set local lock_timeout = '3s';

-- ── 1. a queue item may start from a PNI row ────────────────────────────────────────────────────────────────────────
alter table public.check_deposit alter column first_payment_id drop not null;
alter table public.check_deposit add column if not exists first_pni_id uuid;

create table if not exists public.check_deposit_pni (
  -- No foreign key to pni_transaction (same as check_deposit_payment -> accounting_payment): Post Payment hard-deletes
  -- its PNI carve when a later step fails, and that delete must still work. The trigger below handles the delete.
  pni_transaction_id uuid primary key,
  deposit_id         uuid not null references public.check_deposit(id) on delete restrict,
  created_at         timestamptz not null default now()
);
create index if not exists check_deposit_pni_deposit_idx on public.check_deposit_pni (deposit_id);

-- Same lock as the other check_deposit tables: RLS on, no policy, no client grant. Read only through the functions.
alter table public.check_deposit_pni enable row level security;
revoke all on public.check_deposit_pni from public, anon, authenticated;
revoke truncate, references, trigger on public.check_deposit_pni from authenticated;
grant all on public.check_deposit_pni to service_role;

-- ── 2. is this PNI row a check, and its check number ────────────────────────────────────────────────────────────────
create or replace function public.check_deposit_pni_check_number(p_ref text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select (regexp_match(coalesce(p_ref, ''),
                       '^\s*(?:(?:check|chk|ck)\s*)?(?:no\.?\s*|#\s*)?([0-9]{3,10})\s*$', 'i'))[1];
$$;

revoke all on function public.check_deposit_pni_check_number(text) from public, anon;
grant execute on function public.check_deposit_pni_check_number(text) to authenticated, service_role;

-- The rows of a deposit's PNI side: linked rows plus rows of the same check group. Each row once.
create or replace function public.check_deposit_pni_rows(p_deposit_id uuid)
returns setof public.pni_transaction
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.*
    from public.pni_transaction p
   where exists (select 1 from public.check_deposit_pni l
                  where l.deposit_id = p_deposit_id and l.pni_transaction_id = p.id)
      or (p.check_group_id is not null
          and p.check_group_id = (select d.check_group_id from public.check_deposit d where d.id = p_deposit_id));
$$;

revoke all on function public.check_deposit_pni_rows(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_pni_rows(uuid) to service_role;

-- ── 3. open (or join) the item for a PNI row ────────────────────────────────────────────────────────────────────────
create or replace function public.check_deposit_open_for_pni(p_pni_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p          public.pni_transaction%rowtype;
  v_num      text;
  v_key      text;
  v_id       uuid;
  v_new      boolean := false;
  v_actor    uuid := public.effective_actor_uuid(auth.uid());
  v_assignee uuid;
  v_task     uuid;
  v_llc      text;
  v_title    text;
begin
  if auth.uid() is null then
    return null;  -- imports, data migrations, service jobs
  end if;

  select * into p from public.pni_transaction where id = p_pni_id;
  if not found
     or p.txn_type <> 'deposit'
     or coalesce(p.amount, 0) <= 0
     or p.voided_at is not null
     or p.deleted_at is not null
     or p.written_off_at is not null
     or coalesce(p.cash_not_deposited, false)
     or p.bank_transaction_id is not null then
    return null;
  end if;

  v_num := public.check_deposit_pni_check_number(p.reference_number);
  if not (lower(btrim(coalesce(p.payment_method, ''))) = 'check'
          or (nullif(btrim(coalesce(p.payment_method, '')), '') is null and v_num is not null)) then
    return null;
  end if;

  if exists (select 1 from public.check_deposit_pni where pni_transaction_id = p.id) then
    return (select deposit_id from public.check_deposit_pni where pni_transaction_id = p.id);
  end if;

  -- Same key format as check_deposit_open_for_payment, so both sides of one check meet on one item.
  v_key := case
    when p.check_group_id is not null then 'group:' || p.check_group_id::text
    when v_num is not null
      then 'ref:' || coalesce(p.llc_id, '') || '|' || v_num || '|' || coalesce(p.transaction_date::text, '')
    else 'pni:' || p.id::text
  end;

  perform pg_advisory_xact_lock(hashtext('check_deposit:' || v_key));

  select id into v_id from public.check_deposit where check_key = v_key;
  if v_id is null then
    insert into public.check_deposit (check_key, check_group_id, llc_id, reference_number, payment_date,
                                      first_payment_id, first_pni_id, posted_by)
    values (v_key, p.check_group_id, p.llc_id, coalesce(v_num, nullif(btrim(p.reference_number), '')),
            p.transaction_date, null, p.id, v_actor)
    returning id into v_id;
    v_new := true;
  end if;

  insert into public.check_deposit_pni (pni_transaction_id, deposit_id) values (p.id, v_id)
  on conflict (pni_transaction_id) do nothing;

  if not v_new then
    return v_id;
  end if;

  insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
  values (v_id, 'posted', v_actor, jsonb_build_object('pni_transaction_id', p.id, 'amount', p.amount));

  v_assignee := public.check_deposit_depositor();
  if v_assignee is null then
    return v_id;
  end if;

  select l.name into v_llc from public.llc l where l.llc_id = p.llc_id;
  v_title := 'Mobile deposit check'
             || coalesce(' #' || coalesce(v_num, nullif(btrim(p.reference_number), '')), '')
             || coalesce(' to ' || v_llc, '');

  insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                           assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                           department, last_activity_at)
  values (
    v_title,
    'A check was posted to a resident''s PNI account. Deposit it with the bank app into '
      || coalesce(v_llc, 'the company it is made out to') || '''s account, then upload a photo of the bank''s '
      || 'confirmation screen on Check Deposits.'
      || coalesce(E'\nFrom: ' || nullif(btrim(p.source_name), ''), '')
      || E'\nOpen: /check-deposits?id=' || v_id::text,
    'The deposit receipt is saved on Check Deposits. This task closes by itself when the receipt is saved.',
    (now() at time zone 'America/Los_Angeles')::date,
    'normal', 'auto', 'check_deposit',
    v_assignee, coalesce(v_actor, v_assignee), v_assignee, 'pending', 'check_deposit', v_id,
    'accounting', now()
  )
  returning id into v_task;

  update public.check_deposit set task_id = v_task, updated_at = now() where id = v_id;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (v_task, 'created', null, 'pending', v_actor, 'Created for a posted PNI check (Check Deposits)');

  return v_id;
end;
$$;

revoke all on function public.check_deposit_open_for_pni(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_open_for_pni(uuid) to service_role;

-- ── 4. amount, companies and "voided before deposit" now count the PNI side ─────────────────────────────────────────
create or replace function public.check_deposit_expected_amount(p_deposit_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select round(
      coalesce((select sum(public.payment_cascade_total(ap.id))
                  from public.check_deposit_payment l
                  join public.accounting_payment ap on ap.id = l.payment_id
                 where l.deposit_id = p_deposit_id
                   and not coalesce(ap.is_soft_deleted, false)
                   and coalesce(ap.status, '') <> 'reversed'
                   and ap.cascaded_from_payment_id is null), 0)
    + coalesce((select sum(abs(p.amount))
                  from public.check_deposit_pni_rows(p_deposit_id) p
                 where p.voided_at is null
                   and p.deleted_at is null), 0), 2);
$$;

revoke all on function public.check_deposit_expected_amount(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_expected_amount(uuid) to service_role;

create or replace function public.check_deposit_llcs(p_deposit_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select array_agg(distinct x order by x)
       from (select ap.llc_id as x
               from public.check_deposit_payment l
               join public.accounting_payment ap on ap.id = l.payment_id
              where l.deposit_id = p_deposit_id
                and not coalesce(ap.is_soft_deleted, false)
                and coalesce(ap.status, '') <> 'reversed'
                and ap.llc_id is not null
             union
             select p.llc_id
               from public.check_deposit_pni_rows(p_deposit_id) p
              where p.voided_at is null and p.deleted_at is null and p.llc_id is not null) s),
    (select array[d.llc_id] from public.check_deposit d where d.id = p_deposit_id and d.llc_id is not null),
    '{}'::text[]);
$$;

revoke all on function public.check_deposit_llcs(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_llcs(uuid) to service_role;

create or replace function public.check_deposit_drop_if_voided(p_deposit_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  d public.check_deposit%rowtype;
begin
  select * into d from public.check_deposit where id = p_deposit_id for update;
  if not found or d.status <> 'to_deposit' then
    return;
  end if;
  if exists (
    select 1 from public.check_deposit_payment l
      join public.accounting_payment ap on ap.id = l.payment_id
     where l.deposit_id = d.id
       and not coalesce(ap.is_soft_deleted, false)
       and coalesce(ap.status, '') <> 'reversed'
  ) then
    return;
  end if;
  if exists (
    select 1 from public.check_deposit_pni_rows(d.id) p
     where p.voided_at is null and p.deleted_at is null
  ) then
    return;
  end if;

  update public.check_deposit
     set status = 'removed', removed_at = now(), removed_reason = 'The payment was voided before it was deposited.',
         updated_at = now()
   where id = d.id;
  insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
  values (d.id, 'removed', public.effective_actor_uuid(auth.uid()), jsonb_build_object('reason', 'payment voided'));

  if d.task_id is not null then
    update public.task
       set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
           review_note = 'Closed automatically - the payment was voided before it was deposited.'
     where id = d.task_id and status in ('pending', 'rework', 'submitted');
  end if;
end;
$$;

revoke all on function public.check_deposit_drop_if_voided(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_drop_if_voided(uuid) to service_role;

-- ── 5. trigger on pni_transaction ───────────────────────────────────────────────────────────────────────────────────
create or replace function public.tg_pni_transaction_check_deposit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dep uuid;
begin
  begin
    if tg_op = 'INSERT' then
      perform public.check_deposit_open_for_pni(new.id);
    elsif tg_op = 'DELETE' then
      -- A hard delete (Post Payment undoing a failed post): drop the item once nothing live is left on it.
      select deposit_id into v_dep from public.check_deposit_pni where pni_transaction_id = old.id;
      if v_dep is null and old.check_group_id is not null then
        select id into v_dep from public.check_deposit where check_key = 'group:' || old.check_group_id::text;
      end if;
      if v_dep is not null then
        perform public.check_deposit_drop_if_voided(v_dep);
      end if;
    else
      select deposit_id into v_dep from public.check_deposit_pni where pni_transaction_id = new.id;
      if v_dep is null and new.check_group_id is not null then
        select id into v_dep from public.check_deposit where check_key = 'group:' || new.check_group_id::text;
      end if;
      if v_dep is not null then
        perform public.check_deposit_drop_if_voided(v_dep);
      end if;
    end if;
  exception when others then
    raise warning 'check deposit queue (PNI): % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.tg_pni_transaction_check_deposit() from public, anon, authenticated;

drop trigger if exists trg_pni_transaction_check_deposit on public.pni_transaction;
create trigger trg_pni_transaction_check_deposit
  after insert or update of voided_at, deleted_at or delete on public.pni_transaction
  for each row execute function public.tg_pni_transaction_check_deposit();

-- ── 6. the list shows the PNI rows of a check ───────────────────────────────────────────────────────────────────────
create or replace function public.check_deposit_list(p_id uuid default null)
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

  with d as (
    select cd.*
      from public.check_deposit cd
     where (p_id is not null and cd.id = p_id)
        or (p_id is null and (cd.status in ('to_deposit', 'to_audit', 'problem')
                              or cd.updated_at >= now() - interval '45 days'))
  ),
  prows as (
    select l.deposit_id,
           jsonb_agg(jsonb_build_object(
             'payment_id', ap.id,
             'amount', ap.amount,
             'voided', coalesce(ap.is_soft_deleted, false) or coalesce(ap.status, '') = 'reversed',
             'resident', nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), ''),
             'resident_id', ap.resident_id,
             'invoice_number', ai.number,
             'payer', pa.alias,
             'llc_id', ap.llc_id
           ) order by ap.created_at) as payments,
           (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
              from public.check_deposit_payment l2
              join public.accounting_payment ap2 on ap2.id = l2.payment_id
              cross join lateral unnest(coalesce(ap2.attachment_urls, '{}'::text[])) u
             where l2.deposit_id = l.deposit_id) as check_images
      from public.check_deposit_payment l
      join d on d.id = l.deposit_id
      join public.accounting_payment ap on ap.id = l.payment_id
      left join public.resident r on r.id = ap.resident_id
      left join public.accounting_invoice ai on ai.id = ap.invoice_id
      left join public.payer_alias pa on pa.id = ap.payer_alias_id
     group by l.deposit_id
  ),
  nrows as (
    select d.id as deposit_id,
           jsonb_agg(jsonb_build_object(
             'pni_transaction_id', p.id,
             'amount', p.amount,
             'voided', p.voided_at is not null or p.deleted_at is not null,
             'resident', nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), ''),
             'resident_id', p.resident_id,
             'source', nullif(btrim(p.source_name), ''),
             'llc_id', p.llc_id
           ) order by p.created_at) as pni_rows,
           coalesce(jsonb_agg(distinct p.receipt_url) filter (where nullif(btrim(p.receipt_url), '') is not null),
                    '[]'::jsonb) as pni_images
      from d
      cross join lateral public.check_deposit_pni_rows(d.id) p
      left join public.resident r on r.id = p.resident_id
     group by d.id
  ),
  shaped as (
    select d.id, d.status, d.posted_at, d.updated_at,
           jsonb_build_object(
             'id', d.id,
             'status', d.status,
             'check_number', d.reference_number,
             'payment_date', d.payment_date,
             'posted_at', d.posted_at,
             'posted_by', d.posted_by,
             'task_id', d.task_id,
             'llcs', (select coalesce(jsonb_agg(jsonb_build_object('llc_id', x, 'name', l.name)), '[]'::jsonb)
                        from unnest(public.check_deposit_llcs(d.id)) x
                        left join public.llc l on l.llc_id = x),
             'expected_accounts', (select coalesce(jsonb_agg(jsonb_build_object(
                                     'bank_name', ba.bank_name, 'account_name', ba.account_name,
                                     'last4', right(regexp_replace(ba.last_four, '[^0-9]', '', 'g'), 4),
                                     'llc_id', ba.llc_id) order by ba.llc_id, ba.account_name), '[]'::jsonb)
                                     from public.bank_account ba
                                    where coalesce(ba.active, true)
                                      and ba.llc_id = any (public.check_deposit_llcs(d.id))),
             'expected_amount', public.check_deposit_expected_amount(d.id),
             'expected_last4', to_jsonb(public.check_deposit_expected_last4(d.id)),
             'payments', coalesce(rw.payments, '[]'::jsonb),
             'pni_rows', coalesce(nw.pni_rows, '[]'::jsonb),
             'check_images', (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
                                from jsonb_array_elements_text(coalesce(rw.check_images, '[]'::jsonb)
                                                               || coalesce(nw.pni_images, '[]'::jsonb)) u),
             'pni_amount', (select coalesce(sum(abs(p.amount)), 0) from public.check_deposit_pni_rows(d.id) p
                             where p.voided_at is null and p.deleted_at is null),
             'deposited_by', d.deposited_by,
             'deposited_at', d.deposited_at,
             'deposit_date', d.deposit_date,
             'receipt_path', d.receipt_path,
             'receipt_last4', d.receipt_last4,
             'receipt_amount', d.receipt_amount,
             'confirmation_number', d.confirmation_number,
             'deposit_note', d.deposit_note,
             'duplicate_confirmation', (d.confirmation_number is not null and exists (
                 select 1 from public.check_deposit o
                  where o.id <> d.id and o.status <> 'removed'
                    and lower(btrim(o.confirmation_number)) = lower(btrim(d.confirmation_number)))),
             'audited_by', d.audited_by,
             'audited_at', d.audited_at,
             'audit_note', d.audit_note,
             'removed_by', d.removed_by,
             'removed_at', d.removed_at,
             'removed_reason', d.removed_reason,
             'history', (select coalesce(jsonb_agg(jsonb_build_object('event', e.event, 'actor_id', e.actor_id,
                                                                     'detail', e.detail, 'at', e.created_at)
                                                   order by e.created_at), '[]'::jsonb)
                           from public.check_deposit_event e where e.deposit_id = d.id)
           ) as j
      from d
      left join prows rw on rw.deposit_id = d.id
      left join nrows nw on nw.deposit_id = d.id
  )
  select coalesce(jsonb_agg(j order by posted_at desc), '[]'::jsonb) into v_out from shaped;

  -- names for every user id in the answer, so the screen needs no user_profile read
  return jsonb_build_object(
    'items', v_out,
    'me', public.effective_actor_uuid(auth.uid()),
    'names', (select coalesce(jsonb_object_agg(up.id, coalesce(nullif(btrim(up.display_name), ''),
                                 nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                                 up.email)), '{}'::jsonb)
                from public.user_profile up
               where up.id in (select (x ->> k)::uuid
                                 from jsonb_array_elements(v_out) x,
                                      unnest(array['posted_by', 'deposited_by', 'audited_by', 'removed_by']) k
                                where x ->> k is not null
                               union
                               select (h ->> 'actor_id')::uuid
                                 from jsonb_array_elements(v_out) x, jsonb_array_elements(x -> 'history') h
                                where h ->> 'actor_id' is not null))
  );
end;
$$;

revoke all on function public.check_deposit_list(uuid) from public, anon;
grant execute on function public.check_deposit_list(uuid) to authenticated, service_role;

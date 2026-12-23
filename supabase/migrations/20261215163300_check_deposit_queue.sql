-- Check deposit queue: every check posted as a payment waits for a mobile deposit, and every deposit waits for an audit.
--
-- Owner request (Troy, 2026-12-15). Until now Desiree (accounting_manager) posted each check, put a photo of it in the
-- "Payment posting" Teams chat, Esther (office_manager) mobile-deposited it and put a photo of the bank's confirmation
-- screen in the same chat, and Desiree went back later to see that it reached the right company's account (it often did
-- not). This moves that loop into the CRM:
--
--   1. POSTED. An AFTER INSERT trigger on accounting_payment opens ONE check_deposit item per physical check (method
--      'check'): the rows of one check_group_id, else the rows sharing company + check number + date, else the one row.
--      Cascaded child rows (cascaded_from_payment_id) are the same money and are never counted. Legacy imports and rows
--      posted from an already-imported bank deposit (bank_transaction_id set) are skipped: they were deposited already.
--      The first row of a check also creates one task for the depositor (by ROLE: the oldest active login whose PRIMARY
--      role is office_manager and who is not excluded from task assignment; today Esther). The trigger never blocks a
--      payment: any fault is caught and raised as a WARNING.
--   2. DEPOSITED. The depositor photographs the bank's confirmation screen and types the account's last 4, the amount
--      and the confirmation number from it (check_deposit_record). Saving closes the task.
--   3. CHECKED BY THE CRM. The last 4 is compared with the active bank_account rows of the check's company (llc_id), and
--      the amount with the check total (live payment rows + PNI rows of the check group). A mismatch is flagged.
--   4. AUDITED. A different person approves it (matched ones can be approved together) or marks a problem with a note;
--      a problem stays open until someone resolves it with a note, or the depositor records a new receipt.
--
-- Nothing here writes accounting_payment, accounting_invoice, billing_profile or any bank table, and nothing changes how
-- a payment posts or how billing runs. Only checks posted after this migration enter the queue (no backfill).
--
-- ACCESS (Troy: "anyone with accountant or office manager access"): active login whose PRIMARY functional role is
-- accounting_manager, office_manager, executive_director or app_manager (public.can_use_check_deposits(); client twin
-- CHECK_DEPOSIT_ROLES in src/lib/permissions.js, compared by checkDeposits.test.js). Both tables are RLS-on with no
-- policy and no client grant: every read and write is a SECURITY DEFINER function below, each refusing anyone else
-- (42501). Receipts live in the PRIVATE bucket check-deposit-receipts, readable and uploadable by the same seats only.
-- Nobody audits a deposit they recorded themselves.

-- ── 1. gate ───────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.can_use_check_deposits()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and coalesce(up.is_active, false)
      and public.normalize_role(fa.assigned_role) = any (array[
        'accounting_manager', 'office_manager', 'executive_director', 'app_manager'
      ])
  );
$$;

revoke all on function public.can_use_check_deposits() from public, anon;
grant execute on function public.can_use_check_deposits() to authenticated, service_role;

-- ── 2. tables ─────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.check_deposit (
  id                   uuid primary key default gen_random_uuid(),
  check_key            text not null unique,
  check_group_id       uuid,
  llc_id               text,
  reference_number     text,
  payment_date         date,
  first_payment_id     uuid not null,
  posted_by            uuid,
  posted_at            timestamptz not null default now(),
  task_id              uuid,
  status               text not null default 'to_deposit'
                       check (status in ('to_deposit', 'to_audit', 'approved', 'problem', 'removed')),
  deposited_by         uuid,
  deposited_at         timestamptz,
  deposit_date         date,
  receipt_path         text,
  receipt_last4        text check (receipt_last4 is null or receipt_last4 ~ '^[0-9]{4}$'),
  receipt_amount       numeric(12, 2) check (receipt_amount is null or receipt_amount > 0),
  confirmation_number  text,
  deposit_note         text,
  expected_amount      numeric(12, 2),
  expected_last4       text[],
  account_match        boolean,
  amount_match         boolean,
  audited_by           uuid,
  audited_at           timestamptz,
  audit_note           text,
  removed_by           uuid,
  removed_at           timestamptz,
  removed_reason       text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint check_deposit_recorded_has_receipt check (
    status in ('to_deposit', 'removed')
    or (receipt_path is not null and receipt_last4 is not null and receipt_amount is not null and deposited_by is not null)
  ),
  constraint check_deposit_removed_has_reason check (status <> 'removed' or nullif(btrim(removed_reason), '') is not null)
);

create index if not exists check_deposit_status_idx on public.check_deposit (status, posted_at desc);

create table if not exists public.check_deposit_payment (
  payment_id  uuid primary key,
  deposit_id  uuid not null references public.check_deposit (id) on delete restrict,
  created_at  timestamptz not null default now()
);
create index if not exists check_deposit_payment_deposit_idx on public.check_deposit_payment (deposit_id);

-- Append-only history: every action, with what was typed, so a re-recorded receipt never loses the earlier one.
create table if not exists public.check_deposit_event (
  id          bigint generated always as identity primary key,
  deposit_id  uuid not null references public.check_deposit (id) on delete restrict,
  event       text not null,
  actor_id    uuid,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists check_deposit_event_deposit_idx on public.check_deposit_event (deposit_id, created_at);

alter table public.check_deposit enable row level security;
alter table public.check_deposit_payment enable row level security;
alter table public.check_deposit_event enable row level security;
revoke all on public.check_deposit from public, anon, authenticated;
revoke all on public.check_deposit_payment from public, anon, authenticated;
revoke all on public.check_deposit_event from public, anon, authenticated;
revoke truncate, references, trigger on public.check_deposit from authenticated;
revoke truncate, references, trigger on public.check_deposit_payment from authenticated;
revoke truncate, references, trigger on public.check_deposit_event from authenticated;
grant all on public.check_deposit, public.check_deposit_payment, public.check_deposit_event to service_role;

-- ── 3. helpers ────────────────────────────────────────────────────────────────────────────────────────────────────
-- A reference that looks like a physical check number (same rule as src/lib/reconcileGrouping.js: digits only, 3-10).
create or replace function public.check_deposit_ref_is_check_number(p_ref text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(btrim(p_ref) ~ '^[0-9]{3,10}$', false);
$$;

revoke all on function public.check_deposit_ref_is_check_number(text) from public, anon;
grant execute on function public.check_deposit_ref_is_check_number(text) to authenticated, service_role;

-- The check total, from scratch: live payment rows of the check + live PNI rows of its check group.
create or replace function public.check_deposit_expected_amount(p_deposit_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select round(
      coalesce((select sum(ap.amount)
                  from public.check_deposit_payment l
                  join public.accounting_payment ap on ap.id = l.payment_id
                 where l.deposit_id = p_deposit_id
                   and not coalesce(ap.is_soft_deleted, false)
                   and coalesce(ap.status, '') <> 'reversed'
                   and ap.cascaded_from_payment_id is null), 0)
    + coalesce((select sum(abs(p.amount))
                  from public.check_deposit d
                  join public.pni_transaction p on p.check_group_id = d.check_group_id
                 where d.id = p_deposit_id
                   and d.check_group_id is not null
                   and p.voided_at is null
                   and p.deleted_at is null), 0), 2);
$$;

revoke all on function public.check_deposit_expected_amount(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_expected_amount(uuid) to service_role;

-- The companies (llc_id) the check's live rows belong to.
create or replace function public.check_deposit_llcs(p_deposit_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(distinct ap.llc_id order by ap.llc_id) filter (where ap.llc_id is not null),
                  (select array[d.llc_id] from public.check_deposit d where d.id = p_deposit_id and d.llc_id is not null),
                  '{}'::text[])
    from public.check_deposit_payment l
    join public.accounting_payment ap on ap.id = l.payment_id
   where l.deposit_id = p_deposit_id
     and not coalesce(ap.is_soft_deleted, false)
     and coalesce(ap.status, '') <> 'reversed';
$$;

revoke all on function public.check_deposit_llcs(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_llcs(uuid) to service_role;

-- Last 4 digits of every active bank account of those companies (the right places to deposit).
create or replace function public.check_deposit_expected_last4(p_deposit_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(distinct right(regexp_replace(ba.last_four, '[^0-9]', '', 'g'), 4)
                            order by right(regexp_replace(ba.last_four, '[^0-9]', '', 'g'), 4)), '{}'::text[])
    from public.bank_account ba
   where coalesce(ba.active, true)
     and ba.llc_id = any (public.check_deposit_llcs(p_deposit_id))
     and coalesce(ba.last_four, '') ~ '[0-9]{4}';
$$;

revoke all on function public.check_deposit_expected_last4(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_expected_last4(uuid) to service_role;

-- Who gets the deposit task: by ROLE, never by name.
create or replace function public.check_deposit_depositor()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select up.id
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where coalesce(up.is_active, false)
     and not coalesce(up.exclude_from_task_assignment, false)
     and public.normalize_role(fa.assigned_role) = 'office_manager'
   order by up.created_at
   limit 1;
$$;

revoke all on function public.check_deposit_depositor() from public, anon, authenticated;
grant execute on function public.check_deposit_depositor() to service_role;

create or replace function public.check_deposit_money(p numeric)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select '$' || to_char(coalesce(p, 0), 'FM999,999,990.00');
$$;

revoke all on function public.check_deposit_money(numeric) from public, anon;
grant execute on function public.check_deposit_money(numeric) to authenticated, service_role;

-- ── 4. the trigger: a posted check opens (or joins) its queue item ─────────────────────────────────────────────────
create or replace function public.check_deposit_open_for_payment(p_payment_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ap        public.accounting_payment%rowtype;
  v_key     text;
  v_id      uuid;
  v_new     boolean := false;
  v_actor   uuid := public.effective_actor_uuid(auth.uid());
  v_assignee uuid;
  v_task    uuid;
  v_llc     text;
  v_payer   text;
  v_title   text;
begin
  select * into ap from public.accounting_payment where id = p_payment_id;
  if not found
     or lower(coalesce(ap.method, '')) <> 'check'
     or coalesce(ap.is_soft_deleted, false)
     or coalesce(ap.status, '') = 'reversed'
     or ap.cascaded_from_payment_id is not null
     or ap.bank_transaction_id is not null
     or coalesce(ap.is_legacy_import, false)
     or ap.import_source is not null
     or ap.qb_payment_id is not null then
    return null;
  end if;

  if exists (select 1 from public.check_deposit_payment where payment_id = ap.id) then
    return (select deposit_id from public.check_deposit_payment where payment_id = ap.id);
  end if;

  v_key := case
    when ap.check_group_id is not null then 'group:' || ap.check_group_id::text
    when public.check_deposit_ref_is_check_number(ap.reference_number)
      then 'ref:' || coalesce(ap.llc_id, '') || '|' || btrim(ap.reference_number) || '|' || coalesce(ap.payment_date::text, '')
    else 'payment:' || ap.id::text
  end;

  perform pg_advisory_xact_lock(hashtext('check_deposit:' || v_key));

  select id into v_id from public.check_deposit where check_key = v_key;
  if v_id is null then
    insert into public.check_deposit (check_key, check_group_id, llc_id, reference_number, payment_date,
                                      first_payment_id, posted_by)
    values (v_key, ap.check_group_id, ap.llc_id, nullif(btrim(ap.reference_number), ''), ap.payment_date,
            ap.id, v_actor)
    returning id into v_id;
    v_new := true;
  end if;

  insert into public.check_deposit_payment (payment_id, deposit_id) values (ap.id, v_id)
  on conflict (payment_id) do nothing;

  if not v_new then
    return v_id;
  end if;

  insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
  values (v_id, 'posted', v_actor, jsonb_build_object('payment_id', ap.id, 'amount', ap.amount));

  v_assignee := public.check_deposit_depositor();
  if v_assignee is null then
    return v_id;
  end if;

  select l.name into v_llc from public.llc l where l.llc_id = ap.llc_id;
  select pa.alias into v_payer from public.payer_alias pa where pa.id = ap.payer_alias_id;
  v_title := 'Mobile deposit check'
             || coalesce(' #' || nullif(btrim(ap.reference_number), ''), '')
             || coalesce(' to ' || v_llc, '');

  insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                           assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                           department, last_activity_at)
  values (
    v_title,
    'A check was posted as a payment. Deposit it with the bank app into '
      || coalesce(v_llc, 'the company it is made out to') || '''s account, then upload a photo of the bank''s '
      || 'confirmation screen on Check Deposits.'
      || coalesce(E'\nPayer: ' || v_payer, '')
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
  values (v_task, 'created', null, 'pending', v_actor, 'Created for a posted check (Check Deposits)');

  return v_id;
end;
$$;

revoke all on function public.check_deposit_open_for_payment(uuid) from public, anon, authenticated;
grant execute on function public.check_deposit_open_for_payment(uuid) to service_role;

-- A voided check that was never deposited leaves the queue by itself, and its task is cancelled.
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

create or replace function public.tg_accounting_payment_check_deposit()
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
      perform public.check_deposit_open_for_payment(new.id);
    else
      select deposit_id into v_dep from public.check_deposit_payment where payment_id = new.id;
      if v_dep is not null then
        perform public.check_deposit_drop_if_voided(v_dep);
      end if;
    end if;
  exception when others then
    raise warning 'check deposit queue: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.tg_accounting_payment_check_deposit() from public, anon, authenticated;

drop trigger if exists trg_accounting_payment_check_deposit on public.accounting_payment;
create trigger trg_accounting_payment_check_deposit
  after insert or update of is_soft_deleted, status on public.accounting_payment
  for each row execute function public.tg_accounting_payment_check_deposit();

-- The deposit task closes only by saving the receipt: a signed-in "Mark done" on a check that is still waiting is
-- refused. Cancelling stays as it is. SECURITY DEFINER writers (this file's functions) are not signed-in statements.
create or replace function public.task_check_deposit_guard()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user = 'authenticated'
     and new.status in ('submitted', 'approved')
     and old.status is distinct from new.status
     and new.source_entity_type = 'check_deposit'
     and exists (select 1 from public.check_deposit_status_of(new.source_entity_id) s where s = 'to_deposit') then
    raise exception 'Upload the bank''s deposit receipt on Check Deposits. This task closes by itself when it is saved.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- The guard runs as the caller, who cannot read check_deposit, so it asks this narrow definer function.
create or replace function public.check_deposit_status_of(p_id uuid)
returns setof text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select status from public.check_deposit where id = p_id;
$$;

revoke all on function public.check_deposit_status_of(uuid) from public, anon;
grant execute on function public.check_deposit_status_of(uuid) to authenticated, service_role;
revoke all on function public.task_check_deposit_guard() from public, anon;

drop trigger if exists trg_task_check_deposit_guard on public.task;
create trigger trg_task_check_deposit_guard
  before update of status on public.task
  for each row
  when (new.task_type = 'check_deposit')
  execute function public.task_check_deposit_guard();

-- ── 5. read: the whole queue in one call ───────────────────────────────────────────────────────────────────────────
-- p_scope: 'open' = waiting for deposit, audit or a problem fix, plus everything settled in the last 45 days.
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
             'check_images', coalesce(rw.check_images, '[]'::jsonb),
             'pni_amount', (select coalesce(sum(abs(p.amount)), 0) from public.pni_transaction p
                             where d.check_group_id is not null and p.check_group_id = d.check_group_id
                               and p.voided_at is null and p.deleted_at is null),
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

-- ── 6. write: record the deposit receipt ──────────────────────────────────────────────────────────────────────────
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

-- ── 7. write: audit (approve / problem / resolve) ─────────────────────────────────────────────────────────────────
-- p_action: 'approve' (to_audit -> approved; a flagged one needs a note), 'problem' (to_audit -> problem, note
-- required), 'resolve' (problem -> approved, note required). The person who recorded the deposit cannot do any of
-- these on their own deposit.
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
  end loop;

  if v_done <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'One of those deposits was not found.' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true, 'count', v_done);
end;
$$;

revoke all on function public.check_deposit_audit(uuid[], text, text) from public, anon;
grant execute on function public.check_deposit_audit(uuid[], text, text) to authenticated, service_role;

-- ── 8. write: take a check out of the deposit queue (deposited another way, returned, posted by mistake) ──────────
create or replace function public.check_deposit_remove(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor  uuid := public.effective_actor_uuid(auth.uid());
  v_reason text := nullif(btrim(p_reason), '');
  d        public.check_deposit%rowtype;
begin
  if auth.uid() is null or not public.can_use_check_deposits() then
    raise exception 'Only accounting, the office manager or executives can change Check Deposits.' using errcode = '42501';
  end if;
  if v_reason is null or length(v_reason) < 5 then
    raise exception 'Say why this check is not being mobile deposited.' using errcode = '22023';
  end if;
  select * into d from public.check_deposit where id = p_id for update;
  if not found then
    raise exception 'This check is not in the deposit queue.' using errcode = '22023';
  end if;
  if d.status <> 'to_deposit' then
    raise exception 'Only a check still waiting to be deposited can be taken out of the queue.' using errcode = '22023';
  end if;

  update public.check_deposit
     set status = 'removed', removed_by = v_actor, removed_at = now(), removed_reason = v_reason, updated_at = now()
   where id = d.id;
  insert into public.check_deposit_event (deposit_id, event, actor_id, detail)
  values (d.id, 'removed', v_actor, jsonb_build_object('reason', v_reason));

  if d.task_id is not null then
    update public.task
       set status = 'cancelled', closed_at = coalesce(closed_at, now()), last_activity_at = now(),
           review_note = 'Closed automatically - taken out of Check Deposits: ' || v_reason
     where id = d.task_id and status in ('pending', 'rework', 'submitted');
    if found then
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (d.task_id, 'cancelled', 'pending', 'cancelled', v_actor, 'Taken out of Check Deposits: ' || v_reason);
    end if;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.check_deposit_remove(uuid, text) from public, anon;
grant execute on function public.check_deposit_remove(uuid, text) to authenticated, service_role;

-- ── 9. private bucket for receipt photos ──────────────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('check-deposit-receipts', 'check-deposit-receipts', false, 5242880,
        array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "check_deposit_receipts_select" on storage.objects;
create policy "check_deposit_receipts_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'check-deposit-receipts' and public.can_use_check_deposits());

drop policy if exists "check_deposit_receipts_insert" on storage.objects;
create policy "check_deposit_receipts_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'check-deposit-receipts'
    and public.can_use_check_deposits()
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp)$'
  );

notify pgrst, 'reload schema';

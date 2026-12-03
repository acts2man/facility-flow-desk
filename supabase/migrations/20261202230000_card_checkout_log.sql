-- Credit card checkout log (TKT-01056).
-- Adds a custody log for the company cards in card_holder: who took a card, when, why, and the receipt
-- attached when it came back. A card is "on hand" when it is active and has no open checkout (derived,
-- never stored). Reads and writes no invoice, payment, bank or billing table.
--
-- WHO: the seats that already may WRITE the card registry (/cardholders): public.can_use_cardholder_contacts(true).
--   Reusing that predicate adds no new seat and no new role list to keep in sync. Owner may narrow it later.
-- READ: table SELECT is the same predicate. WRITE: only the two RPCs below (no insert/update/delete policy
--   and no table grant to any client role). anon/PUBLIC have nothing.
-- RECEIPTS: private bucket card-receipts; signed URLs only.

create table if not exists public.card_checkout (
  id              uuid primary key default gen_random_uuid(),
  card_id         uuid not null references public.card_holder(id),
  checked_out_by  uuid not null,
  checked_out_at  timestamptz not null default now(),
  purpose         text not null,
  task_id         uuid,
  checked_in_by   uuid,
  checked_in_at   timestamptz,
  receipt_paths   text[] not null default '{}',
  constraint card_checkout_purpose_nonblank check (length(btrim(purpose)) > 0),
  constraint card_checkout_checkin_complete check (
    (checked_in_at is null and checked_in_by is null and cardinality(receipt_paths) = 0)
    or (checked_in_at is not null and checked_in_by is not null and cardinality(receipt_paths) >= 1)
  )
);

-- One open checkout per card at a time.
create unique index if not exists card_checkout_one_open_per_card
  on public.card_checkout (card_id) where checked_in_at is null;
create index if not exists card_checkout_card_idx on public.card_checkout (card_id, checked_out_at desc);

alter table public.card_checkout enable row level security;

revoke all on public.card_checkout from public, anon, authenticated;
grant select on public.card_checkout to authenticated;
grant all on public.card_checkout to service_role;

drop policy if exists card_checkout_select_card_seat on public.card_checkout;
create policy card_checkout_select_card_seat on public.card_checkout
  for select to authenticated using (public.can_use_cardholder_contacts(true));

-- Check out ------------------------------------------------------------------------------------------------------
create or replace function public.card_checkout_start(p_card uuid, p_purpose text, p_task uuid default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_id uuid;
  v_active boolean;
begin
  if auth.uid() is null or not public.can_use_cardholder_contacts(true) then
    raise exception 'Not allowed to check out company cards' using errcode = '42501';
  end if;
  if p_purpose is null or length(btrim(p_purpose)) = 0 then
    raise exception 'A purpose is required' using errcode = '22023';
  end if;
  select active into v_active from public.card_holder where id = p_card for update;
  if not found then
    raise exception 'Card not found' using errcode = 'P0002';
  end if;
  if coalesce(v_active, false) is not true then
    raise exception 'This card is not active' using errcode = '22023';
  end if;
  if exists (select 1 from public.card_checkout where card_id = p_card and checked_in_at is null) then
    raise exception 'This card is already checked out' using errcode = '23505';
  end if;
  insert into public.card_checkout (card_id, checked_out_by, purpose, task_id)
  values (p_card, public.effective_actor_uuid(auth.uid()), btrim(p_purpose), p_task)
  returning id into v_id;
  return v_id;
end;
$fn$;

-- Check in -------------------------------------------------------------------------------------------------------
-- Receipts must already be uploaded to card-receipts under "<checkout id>/".
create or replace function public.card_checkout_return(p_id uuid, p_receipt_paths text[])
returns void
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_row public.card_checkout%rowtype;
  v_path text;
begin
  if auth.uid() is null or not public.can_use_cardholder_contacts(true) then
    raise exception 'Not allowed to check in company cards' using errcode = '42501';
  end if;
  if p_receipt_paths is null or cardinality(p_receipt_paths) < 1 then
    raise exception 'Attach at least one receipt to check the card in' using errcode = '22023';
  end if;
  select * into v_row from public.card_checkout where id = p_id for update;
  if not found then
    raise exception 'Checkout not found' using errcode = 'P0002';
  end if;
  if v_row.checked_in_at is not null then
    raise exception 'This card is already checked in' using errcode = '22023';
  end if;
  foreach v_path in array p_receipt_paths loop
    if v_path is null or left(v_path, length(p_id::text) + 1) <> p_id::text || '/' then
      raise exception 'Receipt path does not belong to this checkout' using errcode = '22023';
    end if;
    if not exists (select 1 from storage.objects where bucket_id = 'card-receipts' and name = v_path) then
      raise exception 'Receipt file was not uploaded' using errcode = '22023';
    end if;
  end loop;
  update public.card_checkout
     set checked_in_at = now(),
         checked_in_by = public.effective_actor_uuid(auth.uid()),
         receipt_paths = p_receipt_paths
   where id = p_id;
end;
$fn$;

revoke all on function public.card_checkout_start(uuid, text, uuid) from public, anon;
revoke all on function public.card_checkout_return(uuid, text[])     from public, anon;
grant execute on function public.card_checkout_start(uuid, text, uuid) to authenticated, service_role;
grant execute on function public.card_checkout_return(uuid, text[])     to authenticated, service_role;

-- Private receipt bucket -----------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('card-receipts', 'card-receipts', false, 10485760,
        array['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Read (incl. signed URLs) and upload for the same seats; upload only into an OPEN checkout's folder.
-- No update or delete policy: receipts are kept.
drop policy if exists card_receipts_select on storage.objects;
create policy card_receipts_select on storage.objects
  for select to authenticated
  using (bucket_id = 'card-receipts' and public.can_use_cardholder_contacts(true));

drop policy if exists card_receipts_insert on storage.objects;
create policy card_receipts_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'card-receipts'
    and public.can_use_cardholder_contacts(true)
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|pdf)$'
    and exists (
      select 1 from public.card_checkout c
       where c.checked_in_at is null and c.id::text = split_part(name, '/', 1)
    )
  );

comment on table public.card_checkout is
  'Company card custody log. Written only by card_checkout_start / card_checkout_return. Readable by the seats that may edit /cardholders.';

notify pgrst, 'reload schema';

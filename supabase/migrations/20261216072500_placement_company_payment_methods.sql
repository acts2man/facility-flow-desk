-- Placement Payouts: how each outside placement company is paid, PER PAYING LLC (owner, 2026-12-15: e.g. All About
-- Seniors takes Zelle from some LLCs, ACH or check only from others, or sends an invoice link).
--
-- Reference information only. It is shown in the saved-terms dialog and in the Pay dialog for a company row; it never
-- records, schedules or changes a payment, and record_placement_payout is untouched.
--
-- Table public.placement_company_payment_method: RLS on, no policy, no grant to any client role (same as every other
-- placement payout table). Read and written only through three SECURITY DEFINER functions gated by can_run_payout()
-- (app_manager / executive_director / office_manager), 42501 otherwise. A row is never deleted: Remove sets active
-- = false and stamps who / when.

create table public.placement_company_payment_method (
  id           uuid primary key default gen_random_uuid(),
  company_key  text not null check (company_key = lower(btrim(company_key)) and company_key <> ''),
  llc_id       text not null references public.llc (llc_id),
  method       text not null check (method in ('zelle', 'ach', 'check', 'invoice_link', 'other')),
  details      text check (details is null or length(details) <= 500),
  note         text check (note is null or length(note) <= 500),
  active       boolean not null default true,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_by   uuid,
  updated_at   timestamptz not null default now()
);

create unique index uq_placement_company_payment_method_active
  on public.placement_company_payment_method (company_key, llc_id, method) where active;

alter table public.placement_company_payment_method enable row level security;
revoke all on table public.placement_company_payment_method from public, anon, authenticated;

create or replace function public.placement_company_payment_methods(p_company text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare v_key text := nullif(lower(btrim(coalesce(p_company, ''))), '');
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_payment_methods: payout access required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', m.id, 'company_key', m.company_key, 'llc_id', m.llc_id, 'llc_name', l.name,
             'method', m.method, 'details', m.details, 'note', m.note, 'updated_at', m.updated_at)
           order by m.company_key, l.name, m.method)
      from public.placement_company_payment_method m
      left join public.llc l on l.llc_id = m.llc_id
     where m.active
       and (v_key is null or m.company_key = v_key)
  ), '[]'::jsonb);
end $fn$;

create or replace function public.placement_company_payment_method_save(
  p_company text, p_llc_id text, p_method text, p_details text default null, p_note text default null, p_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_key   text := lower(btrim(coalesce(p_company, '')));
  v_actor uuid := public.effective_actor_uuid();
  v_det   text := nullif(btrim(coalesce(p_details, '')), '');
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_id    uuid;
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_payment_method_save: payout access required' using errcode = '42501';
  end if;
  if v_key = '' then raise exception 'Company name required.' using errcode = '22023'; end if;
  if not exists (select 1 from public.llc where llc_id = p_llc_id) then
    raise exception 'Choose the paying company.' using errcode = '22023';
  end if;
  if p_method is null or p_method not in ('zelle', 'ach', 'check', 'invoice_link', 'other') then
    raise exception 'Unknown payment method.' using errcode = '22023';
  end if;
  if p_method in ('zelle', 'invoice_link', 'other') and v_det is null then
    raise exception 'Add the details (Zelle phone or email, the invoice link, or what to do).' using errcode = '22023';
  end if;
  if length(coalesce(v_det, '')) > 500 or length(coalesce(v_note, '')) > 500 then
    raise exception 'Details and note are limited to 500 characters each.' using errcode = '22023';
  end if;

  if p_id is not null then
    update public.placement_company_payment_method
       set llc_id = p_llc_id, method = p_method, details = v_det, note = v_note,
           updated_by = v_actor, updated_at = now()
     where id = p_id and active and company_key = v_key
    returning id into v_id;
    if v_id is null then raise exception 'That saved payment method no longer exists.' using errcode = '22023'; end if;
  else
    if exists (select 1 from public.placement_company_payment_method
                where active and company_key = v_key and llc_id = p_llc_id and method = p_method) then
      raise exception 'That method is already saved for this company and paying LLC. Edit it instead.' using errcode = '22023';
    end if;
    insert into public.placement_company_payment_method
           (company_key, llc_id, method, details, note, created_by, updated_by)
    values (v_key, p_llc_id, p_method, v_det, v_note, v_actor, v_actor)
    returning id into v_id;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $fn$;

create or replace function public.placement_company_payment_method_remove(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare v_id uuid;
begin
  if not public.can_run_payout() then
    raise exception 'placement_company_payment_method_remove: payout access required' using errcode = '42501';
  end if;
  update public.placement_company_payment_method
     set active = false, updated_by = public.effective_actor_uuid(), updated_at = now()
   where id = p_id and active
  returning id into v_id;
  return jsonb_build_object('ok', v_id is not null);
end $fn$;

revoke all on function public.placement_company_payment_methods(text) from public, anon;
revoke all on function public.placement_company_payment_method_save(text, text, text, text, text, uuid) from public, anon;
revoke all on function public.placement_company_payment_method_remove(uuid) from public, anon;
grant execute on function public.placement_company_payment_methods(text) to authenticated;
grant execute on function public.placement_company_payment_method_save(text, text, text, text, text, uuid) to authenticated;
grant execute on function public.placement_company_payment_method_remove(uuid) to authenticated;

notify pgrst, 'reload schema';

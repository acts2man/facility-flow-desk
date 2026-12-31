-- Send for signature: one row per document sent to an e-signature provider from the CRM.
--
-- Written ONLY by the edge functions pandadoc-send and pandadoc-webhook (service role). Read through
-- public.esign_request_list(), which asks public.can_use_esign() first.
--
-- Who can read it: active logins whose primary role is app_manager, executive_director, office_manager,
-- accounting_manager or resident_services_coordinator (the same seats that may send a wrap packet).
-- Who can write it: nobody signed in. RLS is on, no policy, and no table privilege for anon or authenticated.
-- It holds names, emails and a status. No document text and no health information.

create table if not exists public.esign_request (
  id                    uuid primary key default gen_random_uuid(),
  provider              text not null default 'pandadoc' check (provider = 'pandadoc'),
  provider_document_id  text not null unique,
  source_kind           text not null check (source_kind in ('resident', 'lead')),
  source_document_id    uuid not null,
  resident_id           uuid references public.resident(id) on delete set null,
  lead_id               uuid references public.lead(id) on delete set null,
  document_name         text not null,
  status                text not null default 'sent'
                        check (status in ('sent', 'viewed', 'waiting_approval', 'completed', 'declined', 'expired', 'voided', 'error')),
  recipients            jsonb not null default '[]'::jsonb,   -- [{role, name, email}] - what the sender typed
  sent_by               uuid,
  sent_at               timestamptz not null default now(),
  completed_at          timestamptz,
  signed_document_id    uuid,                                  -- the resident_document / lead_document row of the signed PDF
  signed_file_url       text,
  last_event_at         timestamptz,
  error                 text,
  created_at            timestamptz not null default now(),
  constraint esign_request_one_owner check ((resident_id is not null) <> (lead_id is not null))
);

create index if not exists esign_request_resident_idx on public.esign_request (resident_id) where resident_id is not null;
create index if not exists esign_request_lead_idx on public.esign_request (lead_id) where lead_id is not null;

alter table public.esign_request enable row level security;
revoke all on table public.esign_request from public, anon, authenticated;

create or replace function public.can_use_esign()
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
      and up.is_active
      and public.normalize_role(fa.assigned_role) = any (array[
        'app_manager', 'executive_director', 'office_manager',
        'accounting_manager', 'resident_services_coordinator'
      ])
  );
$$;
revoke all on function public.can_use_esign() from public, anon;
grant execute on function public.can_use_esign() to authenticated;

create or replace function public.esign_request_list(p_resident_id uuid default null, p_lead_id uuid default null)
returns table (
  id uuid, provider_document_id text, source_document_id uuid, document_name text, status text,
  recipients jsonb, sent_at timestamptz, completed_at timestamptz, signed_file_url text, error text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.can_use_esign() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if (p_resident_id is null) = (p_lead_id is null) then
    raise exception 'give a resident or a lead' using errcode = '22023';
  end if;
  return query
    select r.id, r.provider_document_id, r.source_document_id, r.document_name, r.status,
           r.recipients, r.sent_at, r.completed_at, r.signed_file_url, r.error
    from public.esign_request r
    where (p_resident_id is not null and r.resident_id = p_resident_id)
       or (p_lead_id is not null and r.lead_id = p_lead_id)
    order by r.sent_at desc;
end;
$$;
revoke all on function public.esign_request_list(uuid, uuid) from public, anon;
grant execute on function public.esign_request_list(uuid, uuid) to authenticated;

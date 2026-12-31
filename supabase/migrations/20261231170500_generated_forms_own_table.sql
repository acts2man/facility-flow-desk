-- Generated admission forms get their own table instead of living in the resident's / lead's Documents.
-- Owner request 2026-12-30: forms are viewed and regenerated from the Document Generator only; only SIGNED copies belong in Documents.
-- Reversible: the removed Documents records are copied to generated_form_removed_record first, and no stored file is touched.
set local lock_timeout = '3s';

create table if not exists public.generated_form (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references public.resident(id) on delete cascade,
  lead_id uuid references public.lead(id) on delete cascade,
  form text not null check (form in ('lic_604','admissions_addendum','fee_schedule','rate_disclosure','house_rules')),
  document_type text not null,
  label text not null,
  document_name text not null,
  file_url text not null,
  storage_path text,
  created_by text,
  created_at timestamptz not null default now(),
  constraint generated_form_one_owner check ((resident_id is not null) <> (lead_id is not null))
);
create unique index if not exists generated_form_resident_form_uq on public.generated_form (resident_id, form) where resident_id is not null;
create unique index if not exists generated_form_lead_form_uq on public.generated_form (lead_id, form) where lead_id is not null;
alter table public.generated_form enable row level security;
revoke all on public.generated_form from public, anon, authenticated;
comment on table public.generated_form is 'Latest generated admission form per person and form. Read/written only by the generate-admission-document edge function (service role). Not shown in Documents.';

alter table public.esign_request add column if not exists from_generated boolean not null default false;

-- Copy of every Documents record this migration removes.
create table if not exists public.generated_form_removed_record (like public.resident_document);
alter table public.generated_form_removed_record enable row level security;
revoke all on public.generated_form_removed_record from public, anon, authenticated;

create temp table _gen_rows as
select * from public.resident_document
where file_url ~ '/resident-documents/[0-9a-f-]{36}/[0-9]{13}-(lic_604a|admission_agreement_addendum|optional_fees_and_services|rate_change_addendum|house_rules)_[^/]+\.docx$'
  and document_name ~ ' — .* — 20[0-9]{2}-[0-9]{2}-[0-9]{2}'
  and split_part(document_name, ' (replaces prior', 1) not ilike '%signed%'
  and updated_at <= created_at + interval '1 minute'
  and id not in (select source_document_id from public.esign_request)
  and id not in (select signed_document_id from public.esign_request where signed_document_id is not null);

insert into public.generated_form_removed_record select * from _gen_rows on conflict do nothing;

-- Keep the newest copy per resident and form so the Generator tab can still show it.
insert into public.generated_form (resident_id, form, document_type, label, document_name, file_url, created_by, created_at)
select distinct on (resident_id, document_type) resident_id,
  case document_type when 'lic_604a' then 'lic_604' when 'admission_agreement_addendum' then 'admissions_addendum'
    when 'optional_fees_and_services' then 'fee_schedule' when 'rate_change_addendum' then 'rate_disclosure' else 'house_rules' end,
  document_type, split_part(document_name, ' — ', 1), document_name, file_url, uploaded_by, coalesce(uploaded_at, created_at)
from _gen_rows order by resident_id, document_type, created_at desc
on conflict do nothing;

delete from public.resident_document where id in (select id from _gen_rows);

drop table _gen_rows;

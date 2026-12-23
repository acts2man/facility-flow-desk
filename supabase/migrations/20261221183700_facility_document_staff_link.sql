-- Staff association / LIC 500 documents: say which worker each one is about (2026-12-21).
-- Before this, a facility_document row had no link to a person, so the care-home Staff Association tab showed only a file
-- name and the uploader. Adds a nullable staff_id and backfills it ONLY where a worker can be named with certainty.
--
-- Who can read / write: unchanged. No policy, grant or bucket rule is touched; the new column is covered by the existing
-- facility_document policies (any signed-in login, except an Administrator Overseer reads only her homes' rows and cannot
-- insert, per facility_document_overseer_home_lock). Nothing is deleted. The column is nullable on purpose: every
-- other document type, and older staff association rows, have no worker.

alter table public.facility_document
  add column if not exists staff_id uuid references public.staff(id) on delete set null;

create index if not exists idx_facdoc_staff on public.facility_document(staff_id) where staff_id is not null;

comment on column public.facility_document.staff_id is
  'The worker a staff association / LIC 500 document is about. Required by the upload screen for those two types; NULL on older rows and on every other type.';

-- Backfill: (a) the 2026-12-21 Golden Legacy upload whose notes name the worker; (b) the Trello-imported association
-- confirmations whose notes name the card (the worker). A row is linked only when EXACTLY ONE staff record has that full name
-- (case-insensitive); two matches or none leave it unlinked. Re-running changes nothing (staff_id is null guard).
with named as (
  select d.id,
         case
           when d.uploaded_by_email = 'system@trello-import' then substring(d.notes from 'card "([^"]+)"')
           when d.id = '00475bbd-e00b-4d77-bd85-b2a6d66f850a' then d.notes
         end as nm
  from public.facility_document d
  where d.staff_id is null
    and d.document_type in ('staff_association', 'lic500')
),
picked as (
  select n.id, (array_agg(s.id))[1] as staff_id
  from named n
  join public.staff s on lower(btrim(s.first_name || ' ' || s.last_name)) = lower(btrim(n.nm))
  where n.nm is not null
  group by n.id
  having count(*) = 1
)
update public.facility_document d
set staff_id = p.staff_id
from picked p
where d.id = p.id and d.staff_id is null;

notify pgrst, 'reload schema';

-- Link paper incident reports (imported from Trello as home documents) to the resident they name.
-- Adds facility_document.linked_resident_id (nullable text, resident id) and sets it ONLY where the document title names a
-- resident by exact full name AND exactly one resident of that name is recorded at that document's home
-- (assignment -> bed -> room -> facility, resident.assigned_facility_id, or an invoice at that home for a person whose full name is unique). Anything else stays unlinked.
-- Nothing is deleted or moved; no policy, grant or trigger changes. Documents already copied to a resident's own documents
-- (notes say "Copied to the resident's documents") are skipped so they are not shown twice.
set local lock_timeout = '3s';

alter table public.facility_document add column if not exists linked_resident_id text;
create index if not exists facility_document_linked_resident_idx on public.facility_document (linked_resident_id) where linked_resident_id is not null;

with d as (
  select fd.id, fd.facility_id,
    btrim(coalesce(substring(fd.title from '^(?:Incident Reports?|ER Visits/Incident Reports?|Facility Information - Incident reports?)[ -]+(.*?)(?: death report)?(?: #\d+)?(?: \(from Trello\))?$'), '')) as cand
  from public.facility_document fd
  where fd.linked_resident_id is null
    and fd.title ilike '%incident%'
    and coalesce(fd.notes, '') not ilike '%copied to the resident%'
), m as (
  select d.id, (select array_agg(distinct r.id::text) from public.resident r
      where lower(btrim(r.first_name || ' ' || r.last_name)) = lower(d.cand)
        and (r.assigned_facility_id::text = d.facility_id::text
          or exists (select 1 from public.assignment a
                     join public.bed b on b.id::text = a.bed_id::text
                     join public.room rm on rm.id::text = b.room_id::text
                     where a.resident_id::text = r.id::text and rm.facility_id::text = d.facility_id::text)
          -- second source: the person has an invoice at that home AND their full name is unique among all residents
          or (exists (select 1 from public.accounting_invoice i
                      where i.resident_id::text = r.id::text and i.facility_id::text = d.facility_id::text)
              and (select count(*) from public.resident r2
                   where lower(btrim(r2.first_name || ' ' || r2.last_name)) = lower(btrim(r.first_name || ' ' || r.last_name))) = 1))) ids
  from d where d.cand <> ''
)
update public.facility_document fd set linked_resident_id = m.ids[1]
from m where fd.id = m.id and array_length(m.ids, 1) = 1;

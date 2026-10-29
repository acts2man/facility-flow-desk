-- Notes boxes for resident contacts.
--
-- Adds two nullable text columns and an audit trigger. No existing row is
-- changed: both columns are added with no default, so every current row reads
-- NULL and nothing is rewritten.
--
--   resident.responsible_party_notes  shown/edited in the "Personal Contact /
--                                     Responsible Party" card on the resident
--                                     profile. The five responsible_party_*
--                                     columns are not touched.
--   resident_contact.notes            shown/edited per contact in the
--                                     "Additional Contacts" card.
--
-- Neither column is read by any billing function, invoice generator, edge
-- function or the face sheet.
--
-- Audit: resident_contact gets the same generic, fail-safe audit trigger the
-- resident table already uses (record_audit_event(); it never blocks the
-- write and fills audit_log.resident_id from the row's resident_id).
--
-- Safe to re-run: the columns use "if not exists" and the trigger is dropped
-- (if present) before it is created.

alter table public.resident add column if not exists responsible_party_notes text;

alter table public.resident_contact add column if not exists notes text;

drop trigger if exists trg_audit_resident_contact on public.resident_contact;

create trigger trg_audit_resident_contact
  after insert or delete or update on public.resident_contact
  for each row execute function public.record_audit_event();

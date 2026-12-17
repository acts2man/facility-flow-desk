-- Resident language read and ambulatory status (needed by the LIC 9020A resident roster).
-- Two nullable columns on resident; nothing is rewritten and no policy or grant changes.
alter table public.resident
  add column if not exists language_read text,
  add column if not exists ambulatory_status text;

alter table public.resident
  drop constraint if exists resident_ambulatory_status_check;
alter table public.resident
  add constraint resident_ambulatory_status_check
  check (ambulatory_status is null or ambulatory_status in ('ambulatory','non_ambulatory','bedridden'));

alter table public.resident
  drop constraint if exists resident_language_read_len_check;
alter table public.resident
  add constraint resident_language_read_len_check
  check (language_read is null or char_length(language_read) <= 100);

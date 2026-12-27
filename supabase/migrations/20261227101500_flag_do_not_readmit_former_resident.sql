-- Owner decision 2026-12-26: a former resident (discharged, left) is flagged do-not-readmit.
-- Guarded: exact id, only while still discharged and not yet flagged; a no-op otherwise.
update public.resident
set do_not_readmit = true
where id = '1a185d47-dba2-4639-b37b-2abd349b1a15'
  and status = 'discharged'
  and coalesce(do_not_readmit, false) = false;

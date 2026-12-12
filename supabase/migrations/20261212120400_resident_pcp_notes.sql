-- Optional free-text note for a resident's PCP section (shown for the
-- "Medicare - No PCP required" status). Additive, nullable, no default.
-- Access is unchanged: it inherits the resident table's existing row security
-- and grants. It may hold health information, like the other PCP columns.
alter table public.resident add column if not exists pcp_notes text;
comment on column public.resident.pcp_notes is
  'Optional staff note about the PCP situation (Medicare - No PCP required). Not used by any alert, task or insurance check.';

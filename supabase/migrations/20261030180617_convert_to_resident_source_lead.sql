-- convert_to_resident() sets resident.source_lead_id (2026-10-30).
--
-- Why: 20261029132630_duplicate_person_check.sql added a BEFORE INSERT guard
-- on resident that refuses a strong duplicate match unless an override reason
-- is given. convert_to_resident() inserts the resident while its own lead is
-- still open (it marks the lead placed afterwards), so the lead matched the
-- new resident and the conversion was refused by its own lead. The guard
-- ignores the lead named in resident.source_lead_id; this sets it to
-- p_lead_id. Any OTHER strong match still stops the conversion, as intended.
--
-- Nothing calls convert_to_resident() today (checked 2026-10-29: no caller in
-- the repo, in live pg_proc, in cron.job or in any of the 39 live edge
-- functions; no entry in pg_stat_statements since 2026-06-02). It is kept and
-- fixed, not dropped.
--
-- How: text surgery on the function's OWN live definition, the pattern of
-- 20260904130000 / 20260910221710. Each needle must occur exactly once, only
-- those bytes change, and any mismatch aborts the migration. CREATE OR REPLACE
-- keeps the grants, owner and signature. Re-running is a no-op once the
-- definition already names source_lead_id.

do $$
declare
  v_def  text := pg_get_functiondef('public.convert_to_resident(uuid,uuid,date,boolean)'::regprocedure);
  v_new  text;
  n1_old text := 'first_name, last_name, date_of_birth, gender, status, move_in_date,';
  n1_new text := 'source_lead_id, first_name, last_name, date_of_birth, gender, status, move_in_date,';
  n2_old text := 'ld.first_name, ld.last_name, ld.date_of_birth, ld.gender, ''active'', v_move_in,';
  n2_new text := 'p_lead_id, ld.first_name, ld.last_name, ld.date_of_birth, ld.gender, ''active'', v_move_in,';
  n_occ  int;
begin
  if position('source_lead_id' in v_def) > 0 then
    raise notice 'convert_to_resident already sets source_lead_id; nothing to do';
    return;
  end if;

  n_occ := (length(v_def) - length(replace(v_def, n1_old, ''))) / length(n1_old);
  if n_occ <> 1 then
    raise exception 'convert_to_resident: insert column list found % times (expected 1); live definition is not what this was written against', n_occ;
  end if;
  n_occ := (length(v_def) - length(replace(v_def, n2_old, ''))) / length(n2_old);
  if n_occ <> 1 then
    raise exception 'convert_to_resident: insert values list found % times (expected 1); live definition is not what this was written against', n_occ;
  end if;

  v_new := replace(replace(v_def, n1_old, n1_new), n2_old, n2_new);

  if length(v_new) - length(v_def) <> (length(n1_new) - length(n1_old)) + (length(n2_new) - length(n2_old)) then
    raise exception 'convert_to_resident: length check failed after substitution';
  end if;

  execute v_new;

  if position('p_lead_id, ld.first_name' in pg_get_functiondef('public.convert_to_resident(uuid,uuid,date,boolean)'::regprocedure)) = 0 then
    raise exception 'convert_to_resident: substitution did not take';
  end if;
end $$;

notify pgrst, 'reload schema';

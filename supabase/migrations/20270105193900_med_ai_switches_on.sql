-- Turn on both AI medication readers (owner decision 2027-01-01): "Scan a bottle" and "Upload updated list" on the MAR tab.
-- Data only: two switch rows. No function, policy, grant or role changes; who may use each one is unchanged.
-- Turn off again with the same statement and 'false'::jsonb.
do $$
declare n int;
begin
  update public.overseer_rule set value = 'true'::jsonb where key in ('bottle_scan_enabled', 'med_list_read_enabled');
  get diagnostics n = row_count;
  if n <> 2 then raise exception 'expected 2 switch rows, found %', n; end if;
end $$;

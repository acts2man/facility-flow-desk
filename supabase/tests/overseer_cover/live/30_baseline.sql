-- part 3: the baseline, taken BEFORE the migration
do $b$ begin perform pg_temp.run_probes('before'); perform pg_temp.run_gen('before'); end $b$;

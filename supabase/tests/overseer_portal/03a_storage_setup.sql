-- Storage lock proof, part 1 (runs AFTER migration 3, BEFORE migration 4): what each seat can read in the file buckets now.
create temp table st (k text primary key, v text);
do $a$
declare lbl text; u uuid; tb text; n bigint;
begin
  foreach lbl in array array['A','B','exec','comp','acct','caregiver','it'] loop
    select uid into u from lu where label = lbl;
    foreach tb in array array['resident-documents','resident-photos','discharge-paperwork','care-home-files','facility-documents'] loop
      perform pg_temp.as_user(u);
      select count(*) into n from storage.objects where bucket_id = tb;
      reset role;
      insert into st values ('before.' || lbl || '.' || tb, n::text);
    end loop;
  end loop;
end $a$;

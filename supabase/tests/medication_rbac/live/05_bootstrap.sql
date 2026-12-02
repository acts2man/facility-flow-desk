-- LIVE DRY RUN, part 1.5 of 4: the BOOTSTRAP. It is the only code in this batch that is not hash-checked by something else, so it is kept small.
-- It (1) proves part 0 really took effect (a typo there must STOP the batch, not weaken it), (2) verifies EVERY embedded text: the six migration texts AND
-- the three harness files (pre-flight, scaffold, run), md5 and sha256, and (3) only then runs the harness from the verified, stored text.
-- Everything runs inside THIS one DO block, so the 50 s statement_timeout from part 0 covers the whole run.
do $boot$
declare rec record; bad text := ''; n int; n2 int; v_md5 text; v_sha text;
begin
  if current_setting('lock_timeout') <> '3s' then raise exception 'MEDICATION-RBAC STOP: lock_timeout is %, expected 3s', current_setting('lock_timeout'); end if;
  if current_setting('statement_timeout') <> '50s' then raise exception 'MEDICATION-RBAC STOP: statement_timeout is %, expected 50s', current_setting('statement_timeout'); end if;
  if current_setting('server_version_num')::int >= 170000 then execute 'set local transaction_timeout = ''50s'''; end if;   -- PostgreSQL 17+ only; an extra cap, not relied on
  if not exists (select 1 from pg_trigger t where t.tgname = 'no_commit' and t.tgrelid = 'pg_temp.commit_guard'::regclass and t.tgdeferrable and t.tginitdeferred and t.tgenabled = 'O')
     or (select count(*) from commit_guard) <> 1 then
    raise exception 'MEDICATION-RBAC STOP: the commit guard is not in force'; end if;
  select count(*) filter (where kind = 'ddl'), count(*) filter (where kind = 'harness') into n, n2 from rbac_texts;
  if n <> 6 or n2 <> 3 then raise exception 'MEDICATION-RBAC STOP: expected 6 migration texts and 3 harness texts, found % and % (nothing executed)', n, n2; end if;
  for rec in select * from rbac_texts order by ord loop
    v_md5 := md5(rec.body); v_sha := encode(sha256(convert_to(rec.body, 'UTF8')), 'hex');
    if v_md5 <> rec.want_md5 or v_sha <> rec.want_sha256 then
      bad := bad || format(E'\n  %s: md5 got %s want %s | sha256 got %s want %s', rec.k, v_md5, rec.want_md5, v_sha, rec.want_sha256);
    end if;
  end loop;
  if bad <> '' then raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH (a harness or migration text differs from the one hashed), nothing executed:%', bad; end if;
  for rec in select * from rbac_texts where kind = 'harness' order by ord loop
    execute rec.body;
  end loop;
  if not exists (select 1 from rbac_report) then raise exception 'MEDICATION-RBAC STOP: the harness finished without a report'; end if;
  raise exception '%', (select txt from rbac_report limit 1) using errcode = 'P0777';
end $boot$;

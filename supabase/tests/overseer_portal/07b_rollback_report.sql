-- ROLLBACK TEST, part 3: after migrations 1-4 were applied and then rolled back (4, 3, then 1+2), is the database fingerprint what it was?
do $x$ begin perform pg_temp.take('after'); end $x$;
do $r$
declare tb int; ta int; k text; nb int; na int; added text; removed text; ok boolean := true; lines text := ''; bucket int; pol int;
begin
  select count(*) into tb from snap where phase = 'before'; select count(*) into ta from snap where phase = 'after';
  if tb = 0 or ta = 0 then raise exception 'ROLLBACK TEST INVALID: the fingerprint is empty (before=%, after=%)', tb, ta; end if;
  for k in select distinct kind from snap order by 1 loop
    select count(*) into nb from snap where phase = 'before' and kind = k;
    select count(*) into na from snap where phase = 'after' and kind = k;
    select coalesce(string_agg(item, E'\n  + '), '') into added from (select item from snap where phase = 'after' and kind = k except select item from snap where phase = 'before' and kind = k limit 25) q;
    select coalesce(string_agg(item, E'\n  - '), '') into removed from (select item from snap where phase = 'before' and kind = k except select item from snap where phase = 'after' and kind = k limit 25) q;
    lines := lines || format('%-11s before=%s after=%s %s%s%s%s', k, nb, na, case when added = '' and removed = '' then 'IDENTICAL' else 'DIFFERENT' end, E'\n',
      case when added <> '' then '  + ' || added || E'\n' else '' end, case when removed <> '' then '  - ' || removed || E'\n' else '' end);
    if added <> '' or removed <> '' then ok := false; end if;
  end loop;
  select count(*) into bucket from storage.buckets where id = 'walkthrough-photos';
  select count(*) into pol from pg_policies where policyname like 'walkthrough_photos%' or policyname like 'overseer_files_lock%';
  raise exception E'%\n\nROLLBACK TEST (rolled back). Overall: %  (fingerprint items: before=%, after=%)\n%\nbucket walkthrough-photos still present after rollback (expected 1: SQL cannot remove a storage bucket): %\nwalkthrough_photos / overseer_files_lock policies still present (expect 0): %',
    coalesce((select v from gridreport limit 1), 'no write-grid report'), case when ok then 'THE DATABASE FINGERPRINT IS IDENTICAL AFTER ROLLBACK' else 'THE DATABASE FINGERPRINT DIFFERS (see + and -)' end, tb, ta, lines, bucket, pol;
end $r$;

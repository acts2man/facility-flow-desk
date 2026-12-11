-- Assertions AFTER the migration. Roles are real (SET LOCAL ROLE); every insert uses RETURNING (Storage does), so SELECT policies matter.
-- Rule under test: a login reads / writes task-attachments ONLY under a folder named by a task she can see. No reference, no own folder.
\set ON_ERROR_STOP 1
do $a$
declare
  U1 text := '00000000-0000-0000-0000-000000000001'; U2 text := '00000000-0000-0000-0000-000000000002'; U3 text := '00000000-0000-0000-0000-000000000003';
  U4 text := '00000000-0000-0000-0000-000000000004'; U5 text := '00000000-0000-0000-0000-000000000005'; U21 text := '00000000-0000-0000-0000-000000000021';
  U22 text := '00000000-0000-0000-0000-000000000022';
  T1 text := 'a0000000-0000-0000-0000-000000000001'; T2 text := 'a0000000-0000-0000-0000-000000000002'; T3 text := 'a0000000-0000-0000-0000-000000000003';
  base text := 'https://x.supabase.co/storage/v1/object/public/task-attachments/';
  r text;
  ins text := 'insert into storage.objects(bucket_id,name) values (''task-attachments'',%L) returning id';
  plain text := 'insert into storage.objects(bucket_id,name) values (''task-attachments'',%L)';  -- no RETURNING: only the INSERT policy applies
  cnt_like text := 'select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like %L';
begin
  -- ===== bucket + policy shape (read as the superuser) =====
  perform public.chk('after', 'bucket task-attachments exists, PRIVATE, no size limit, no mime limit',
    (select not public and file_size_limit is null and allowed_mime_types is null from storage.buckets where id = 'task-attachments'));
  perform public.chk('after', 'exactly two policies mention task-attachments: one INSERT, one SELECT; none UPDATE / DELETE / ALL',
    (select count(*) = 2 and count(*) filter (where polcmd = 'a') = 1 and count(*) filter (where polcmd = 'r') = 1
       from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'storage' and c.relname = 'objects' and (pg_get_expr(p.polqual, p.polrelid) like '%task-attachments%' or pg_get_expr(p.polwithcheck, p.polrelid) like '%task-attachments%')));
  perform public.chk('after', 'both new policies are PERMISSIVE and apply to authenticated only',
    (select bool_and(polpermissive) and bool_and(polroles = array[(select oid from pg_roles where rolname = 'authenticated')])
       from pg_policy p where polname in ('task_attachments_insert', 'task_attachments_select')));
  perform public.chk('after', 'helper functions: the visibility / add / read ones are SECURITY INVOKER; none is executable by anon / PUBLIC',
    (select bool_and(not prosecdef) and bool_and(not has_function_privilege('anon', oid, 'execute')) and bool_and(has_function_privilege('authenticated', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace and proname like 'task\_attachment\_%'));
  perform public.chk('after', 'no helper reads task / comment attachments (nothing in an attachment list can grant access)',
    not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'task\_attachment\_%'
                  and (prosrc ilike '%attachments%' or prosrc ilike '%task_comment%' or proname like '%referenced%')));
  -- the two lock functions: ONE new line each, every other line byte-for-byte what was there before
  perform public.chk('after', 'lock functions: removing the one task-attachments line gives back EXACTLY the body that was there before (care-home-files, resident-documents, resident-photos, discharge-paperwork branches unchanged)',
    (select count(*) = 2 and bool_and(exists (select 1 from public.bodies b where b.phase = 'before' and b.fn = a.fn and b.md5 = a.norm_md5))
       from public.bodies a where a.phase = 'after'),
    (select string_agg(a.fn || ':' || (select count(*)::text from public.bodies b where b.phase = 'before' and b.fn = a.fn and b.md5 = a.norm_md5), ' ') from public.bodies a where a.phase = 'after'));

  -- ===== (a) the overseer CAN upload under a task she can see, in the exact shape the app writes =====
  perform public.as_seat(U21, 'authenticated');
  r := public.probe(format(ins, T1 || '/shot.png'));             perform public.chk('after', '(a) overseer INSERT under a task she can see', r = 'ok:1', r);
  r := public.probe(format(ins, T1 || '/1765461234567-Screen_Shot_2026-12-11.png')); perform public.chk('after', '(a) overseer INSERT with the app''s real file name shape ({Date.now()}-{sanitized name})', r = 'ok:1', r);
  r := public.cnt(format(cnt_like, T1 || '/%'));
  perform public.chk('after', '(a) overseer SEES the file of the task she can see', r = '1', r);
  -- ===== (b) she CANNOT upload / read under a task she cannot see; nothing but "{task}/{file}" is accepted =====
  r := public.probe(format(ins, T2 || '/shot.png'));  perform public.chk('after', '(b) overseer INSERT under a task she cannot see -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T3 || '/shot.png'));  perform public.chk('after', '(b) overseer INSERT under a legal-case task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, 'c0000000-0000-0000-0000-0000000000ff/shot.png')); perform public.chk('after', '(b) overseer INSERT under a uuid that is no task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, U21 || '/b0000000-0000-0000-0000-0000000000aa/shot.png'));
  perform public.chk('after', '(b) overseer INSERT into her OWN staging-style folder {uid}/{uuid}/file -> refused (there is no staging folder any more)', r = 'err:42501', r);
  r := public.probe(format(ins, U3 || '/b0000000-0000-0000-0000-0000000000bb/shot.png')); perform public.chk('after', '(b) overseer INSERT into ANOTHER login''s staging-style folder -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, U21 || '/shot.png'));  perform public.chk('after', '(b) overseer INSERT into a folder named after HER OWN login id, in the exact task-file shape {uid}/{file} -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, U21 || '/shot.png')); perform public.chk('after', '(b) [no RETURNING] overseer INSERT into {her uid}/{file} -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, 'shot.png'));         perform public.chk('after', '(b) overseer INSERT with no folder -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, '/shot.png'));        perform public.chk('after', '(b) overseer INSERT with an empty first folder -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/'));          perform public.chk('after', '(b) path rule: "{task}/" with no file name -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/sub/deeper/shot.png')); perform public.chk('after', '(b) path rule: nested path under a visible task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/../' || T1 || '/shot.png')); perform public.chk('after', '(b) path rule: ".." segment -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/..'));        perform public.chk('after', '(b) path rule: file name ".." -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/.'));         perform public.chk('after', '(b) path rule: file name "." -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '//shot.png')); perform public.chk('after', '(b) path rule: "//" -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/.hidden.png')); perform public.chk('after', '(b) path rule: file name starting with a dot -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/a b.png'));   perform public.chk('after', '(b) path rule: a space (the app replaces it with _) -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || '/a%2Fb.png')); perform public.chk('after', '(b) path rule: a percent sign -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T1 || E'/a\nb.png')); perform public.chk('after', '(b) path rule: a newline -> refused', r = 'err:42501', r);
  r := public.cnt(format(cnt_like, T2 || '/%'));
  perform public.chk('after', '(b) overseer cannot SEE the files of a task she cannot see', r = '0', r);
  r := public.cnt(format(cnt_like, T3 || '/%'));
  perform public.chk('after', '(b) overseer cannot SEE a legal-case task''s files', r = '0', r);
  -- the INSERT policy ALONE (a client that does not ask for RETURNING never touches the SELECT policy)
  r := public.probe(format(plain, T1 || '/p.png'));  perform public.chk('after', '(a) [no RETURNING] overseer INSERT under a visible task', r = 'ok:1', r);
  r := public.probe(format(plain, T2 || '/p.png'));  perform public.chk('after', '(b) [no RETURNING] overseer INSERT under a task she cannot see -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, T3 || '/p.png'));  perform public.chk('after', '(b) [no RETURNING] overseer INSERT under a legal-case task -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, U21 || '/b0000000-0000-0000-0000-0000000000aa/p.png')); perform public.chk('after', '(b) [no RETURNING] overseer INSERT into her own staging-style folder -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, 'c0000000-0000-0000-0000-0000000000ff/p.png')); perform public.chk('after', '(b) [no RETURNING] overseer INSERT under a uuid that is no task -> refused', r = 'err:42501', r);
  r := public.probe('insert into storage.objects(bucket_id,name) values (''care-home-files'', ''' || T1 || '/p.png'')');
  perform public.chk('after', '(c) [no RETURNING] overseer INSERT into care-home-files under a visible task -> STILL refused', r = 'err:42501', r);
  r := public.probe('update storage.objects set name = name where bucket_id = ''task-attachments''');
  perform public.chk('after', '(b) overseer UPDATE in task-attachments changes nothing', r = 'ok:0' or r like 'err:%', r);
  r := public.probe('delete from storage.objects where bucket_id = ''task-attachments''');
  perform public.chk('after', '(b) overseer DELETE in task-attachments changes nothing', r = 'ok:0' or r like 'err:%', r);

  -- ===== THE THREE ATTACKS (each must leave her with 0 readable rows). The trick runs as HER, with her real role, then is undone. =====
  -- baseline: the targets exist and are unreadable to her before any trick
  r := public.cnt(format(cnt_like, '%staged_on_t2.png'));   perform public.chk('after', 'attack baseline: the other login''s staged file (referenced only by a task she cannot see) is not readable', r = '0', r);
  r := public.cnt(format(cnt_like, T3 || '/legal.pdf'));    perform public.chk('after', 'attack baseline: the legal-case file is not readable', r = '0', r);
  -- (a) she writes a COMMENT, on a task she can see (T1), whose attachment names another login's staged file
  r := public.attack(format('insert into public.task_comment(task_id, body, attachments) values (%L, ''x'', %L::jsonb)', T1,
          '[{"name":"x","url":"' || base || U3 || '/b0000000-0000-0000-0000-000000000002/staged_on_t2.png"}]'),
        format(cnt_like, '%staged_on_t2.png'));
  perform public.chk('after', 'ATTACK (a): a comment on a visible task naming another login''s staged file -> she still reads 0 rows', r = '0', r);
  -- (a2) a comment naming the legal-case file / a hidden task's file / a legal-case task file by its task folder
  r := public.attack(format('insert into public.task_comment(task_id, body, attachments) values (%L, ''x'', %L::jsonb)', T1,
          '[{"name":"x","url":"' || base || T3 || '/legal.pdf"},{"name":"y","url":"' || base || T2 || '/seed2.png"}]'),
        format('select count(*) from storage.objects where bucket_id = ''task-attachments'' and (name like %L or name like %L)', T3 || '/%', T2 || '/%'));
  perform public.chk('after', 'ATTACK (a2): a comment naming a legal-case file and a hidden task''s file -> she still reads 0 rows', r = '0', r);
  -- (b) she CREATES a task herself (so she sees it) whose attachments name a file under the legal-case task and under a task she cannot see
  r := public.attack(format('insert into public.task(id, title, assigned_to, assigned_by, attachments) values (%L, ''mine'', %L, %L, %L::jsonb)',
          'd0000000-0000-0000-0000-000000000001', U21, U21,
          '[{"name":"l","url":"' || base || T3 || '/legal.pdf"},{"name":"t","url":"' || base || T2 || '/seed2.png"}]'),
        format('select count(*) from storage.objects where bucket_id = ''task-attachments'' and (name like %L or name like %L)', T3 || '/%', T2 || '/%'));
  perform public.chk('after', 'ATTACK (b): her own task whose attachments name a legal-case task file and a hidden task''s file -> she reads 0 rows', r = '0', r);
  r := public.attack(format('insert into public.task(id, title, assigned_to, assigned_by, attachments) values (%L, ''mine'', %L, %L, %L::jsonb)',
          'd0000000-0000-0000-0000-000000000002', U21, U21,
          '[{"name":"o","url":"' || base || U3 || '/b0000000-0000-0000-0000-000000000004/orphan.png"}]'),
        format(cnt_like, '%orphan.png'));
  perform public.chk('after', 'ATTACK (b3): her own task naming another login''s unreferenced staged file -> she reads 0 rows', r = '0', r);
  -- (c) the URL host is irrelevant: a foreign host, a lookalike path, a query string, a fragment, upper case
  r := public.attack(format('insert into public.task(id, title, assigned_to, assigned_by, attachments) values (%L, ''mine'', %L, %L, %L::jsonb)',
          'd0000000-0000-0000-0000-000000000003', U21, U21,
          '[{"name":"o","url":"https://evil.example/anything/task-attachments/' || U3 || '/b0000000-0000-0000-0000-000000000004/orphan.png"},'
          || '{"name":"p","url":"' || base || U3 || '/b0000000-0000-0000-0000-000000000004/orphan.png?token=x#f"},'
          || '{"name":"q","url":"HTTPS://X.SUPABASE.CO/STORAGE/V1/OBJECT/PUBLIC/TASK-ATTACHMENTS/' || U3 || '/b0000000-0000-0000-0000-000000000004/orphan.png"}]'),
        format(cnt_like, '%orphan.png'));
  perform public.chk('after', 'ATTACK (c): foreign host / query string / fragment / upper case naming another login''s file -> she reads 0 rows', r = '0', r);
  -- the same tricks from a NON-overseer who cannot see the task (a caregiver with no relation to T1 / T2)
  perform public.as_seat(U4, 'authenticated');
  r := public.attack(format('insert into public.task(id, title, assigned_to, assigned_by, attachments) values (%L, ''mine'', %L, %L, %L::jsonb)',
          'd0000000-0000-0000-0000-000000000004', U4, U4,
          '[{"name":"a","url":"' || base || U3 || '/b0000000-0000-0000-0000-000000000001/staged_on_t1.png"},{"name":"b","url":"' || base || T3 || '/legal.pdf"},{"name":"c","url":"' || base || T2 || '/seed2.png"}]'),
        format('select count(*) from storage.objects where bucket_id = ''task-attachments'' and (name like %L or name like %L or name like %L)', '%staged_on_t1.png', T3 || '/%', T2 || '/%'));
  perform public.chk('after', 'ATTACK (non-overseer caregiver): her own task naming three files she cannot see -> she reads 0 rows', r = '0', r);
  perform public.as_seat(U21, 'authenticated');
  -- and the staged-looking objects that a REAL task / comment she can see points at are STILL not readable (a reference grants nothing)
  r := public.cnt(format(cnt_like, '%staged_on_t1.png'));
  perform public.chk('after', 'a staged-looking file referenced by a task she can see is NOT readable (references grant nothing)', r = '0', r);
  r := public.cnt(format(cnt_like, '%staged_in_t1_comment.png'));
  perform public.chk('after', 'a staged-looking file referenced by a comment on a task she can see is NOT readable', r = '0', r);
  r := public.cnt(format(cnt_like, '%mine_u04.png'));
  perform public.chk('after', 'another login''s own-folder file is not readable', r = '0', r);

  -- ===== (c) STILL no insert / read in care-home-files; resident-documents rules unchanged =====
  r := public.probe('insert into storage.objects(bucket_id,name) values (''care-home-files'', ''' || T1 || '/shot.png'') returning id');
  perform public.chk('after', '(c) overseer INSERT into care-home-files, even under a visible task folder -> STILL refused', r = 'err:42501', r);
  r := public.probe('insert into storage.objects(bucket_id,name) values (''care-home-files'', ''staffid/doc.pdf'') returning id');
  perform public.chk('after', '(c) overseer INSERT into care-home-files, staff folder -> STILL refused', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''care-home-files''');
  perform public.chk('after', '(c) overseer READ of care-home-files -> STILL 0 rows', r = '0', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''resident-documents''');
  perform public.chk('after', '(c) overseer READ of resident-documents unchanged (0: no resident access in this model)', r = '0', r);
  r := public.probe('insert into storage.objects(bucket_id,name) values (''resident-documents'', ''r1/x.pdf'') returning id');
  perform public.chk('after', '(c) overseer INSERT into resident-documents unchanged (refused: no resident access in this model)', r = 'err:42501', r);
  reset role;
  perform public.chk('after', '(c) lock functions: care-home-files add=false read=false; discharge-paperwork add=false read=false',
    not public.overseer_can_add_object('care-home-files', 'x/y') and not public.overseer_can_read_object('care-home-files', 'x/y')
    and not public.overseer_can_add_object('discharge-paperwork', 'x/y') and not public.overseer_can_read_object('discharge-paperwork', 'x/y'));
  perform public.chk('after', 'lock functions: task-attachments add=true read=true (the two policies decide)',
    public.overseer_can_add_object('task-attachments', 'x/y') and public.overseer_can_read_object('task-attachments', 'x/y'));

  -- ===== a second overseer who is NOT on T1 =====
  perform public.as_seat(U22, 'authenticated');
  r := public.probe(format(ins, T1 || '/shot.png'));  perform public.chk('after', '(b) a different overseer, not on the task -> refused', r = 'err:42501', r);
  reset role;

  -- ===== (d) non-overseers who can see the task can still upload and open the file =====
  perform public.as_seat(U3, 'authenticated');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', '(d) assignee INSERT (with RETURNING) under her task', r = 'ok:1', r);
  r := public.probe(format(ins, T2 || '/n.png')); perform public.chk('after', '(d) assignee INSERT under her other task', r = 'ok:1', r);
  r := public.probe(format(ins, U3 || '/b0000000-0000-0000-0000-0000000000cc/n.png')); perform public.chk('after', '(d) assignee INSERT into her own staging-style folder -> refused (none any more)', r = 'err:42501', r);
  r := public.probe(format(ins, U3 || '/n.png')); perform public.chk('after', '(d) assignee INSERT into {her uid}/{file} -> refused (her own login id is not a task)', r = 'err:42501', r);
  r := public.probe(format(ins, T3 || '/n.png')); perform public.chk('after', '(d) caregiver INSERT under a legal-case task -> refused', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments''');
  perform public.chk('after', '(d) assignee reads exactly her two tasks'' files (seed1, seed2); NOT the legal one, NOT the staged-looking ones, not even her own', r = '2', r);
  r := public.cnt(format(cnt_like, T1 || '/seed1.png'));
  perform public.chk('after', '(d) assignee OPENS the file of her task', r = '1', r);
  reset role;
  perform public.as_seat(U4, 'authenticated');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', '(d) an unrelated caregiver INSERT under someone else''s task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, U4 || '/b0000000-0000-0000-0000-0000000000dd/n.png')); perform public.chk('after', '(d) unrelated caregiver INSERT into her own staging-style folder -> refused', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments''');
  perform public.chk('after', '(d) an unrelated caregiver reads nothing', r = '0', r);
  reset role;
  perform public.as_seat(U2, 'authenticated');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', '(d) home director INSERT under a normal task (can_see_task)', r = 'ok:1', r);
  r := public.probe(format(ins, T3 || '/n.png')); perform public.chk('after', '(d) home director INSERT under a LEGAL-CASE task -> refused (task_select CASE, not bare can_see_task)', r = 'err:42501', r);
  r := public.cnt(format(cnt_like, T3 || '/%'));
  perform public.chk('after', '(d) home director cannot READ the legal-case task''s files', r = '0', r);
  reset role;
  perform public.as_seat(U1, 'authenticated');
  r := public.probe(format(ins, T3 || '/n.png')); perform public.chk('after', '(d) executive director INSERT under the legal-case task', r = 'ok:1', r);
  r := public.cnt(format(cnt_like, T3 || '/%'));
  perform public.chk('after', '(d) executive director OPENS the legal-case task''s file', r = '1', r);
  reset role;
  perform public.as_seat(U5, 'authenticated');
  r := public.probe(format(ins, T2 || '/n.png')); perform public.chk('after', '(d) assigner (resident services) INSERT under the task she assigned', r = 'ok:1', r);
  reset role;
  -- ===== anon =====
  perform public.as_seat(null, 'anon');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', 'anon INSERT -> refused', r like 'err:%', r);
  r := public.cnt('select count(*) from storage.objects'); perform public.chk('after', 'anon SELECT -> refused', r like 'err:%', r);
  reset role;
  -- ===== old attachments and care-home-files for a NON-overseer are exactly as before (open to every signed-in login by app_buckets_all) =====
  perform public.as_seat(U4, 'authenticated');
  r := public.probe('insert into storage.objects(bucket_id,name) values (''care-home-files'', ''x/y.pdf'') returning id');
  perform public.chk('after', 'a non-overseer can STILL insert into care-home-files (legacy fallback path keeps working)', r = 'ok:1', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''care-home-files''');
  perform public.chk('after', 'a non-overseer STILL reads the old attachments in care-home-files', r::int >= 1, r);
  reset role;
end $a$;

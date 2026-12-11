-- Assertions AFTER the migration. Roles are real (SET LOCAL ROLE); every insert uses RETURNING (Storage does), so SELECT policies matter.
\set ON_ERROR_STOP 1
do $a$
declare
  U1 text := '00000000-0000-0000-0000-000000000001'; U2 text := '00000000-0000-0000-0000-000000000002'; U3 text := '00000000-0000-0000-0000-000000000003';
  U4 text := '00000000-0000-0000-0000-000000000004'; U5 text := '00000000-0000-0000-0000-000000000005'; U21 text := '00000000-0000-0000-0000-000000000021';
  U22 text := '00000000-0000-0000-0000-000000000022';
  T1 text := 'a0000000-0000-0000-0000-000000000001'; T2 text := 'a0000000-0000-0000-0000-000000000002'; T3 text := 'a0000000-0000-0000-0000-000000000003';
  r text;
  ins text := 'insert into storage.objects(bucket_id,name) values (''task-attachments'',%L) returning id';
  plain text := 'insert into storage.objects(bucket_id,name) values (''task-attachments'',%L)';  -- no RETURNING: only the INSERT policy applies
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
  perform public.chk('after', 'helper functions are SECURITY INVOKER with no anon / PUBLIC execute',
    (select bool_and(not prosecdef) and bool_and(not has_function_privilege('anon', oid, 'execute')) and bool_and(has_function_privilege('authenticated', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace and proname like 'task\_attachment\_%'));

  -- ===== (a) the overseer CAN upload under a task she can see =====
  perform public.as_seat(U21, 'authenticated');
  r := public.probe(format(ins, T1 || '/shot.png'));            perform public.chk('after', '(a) overseer INSERT under a task she can see', r = 'ok:1', r);
  r := public.probe(format(ins, T1 || '/sub/deeper/shot.png')); perform public.chk('after', '(a) overseer INSERT under a visible task, nested path', r = 'ok:1', r);
  r := public.probe(format(ins, U21 || '/b0000000-0000-0000-0000-0000000000aa/shot.png'));
  perform public.chk('after', '(a) overseer INSERT into her OWN staging folder {uid}/{uuid}/file (create-task dialog, correction copy)', r = 'ok:1', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''' || T1 || '/%''');
  perform public.chk('after', '(a) overseer SEES the file of the task she can see', r = '1', r);
  -- ===== (b) she CANNOT upload / read under a task she cannot see =====
  r := public.probe(format(ins, T2 || '/shot.png'));  perform public.chk('after', '(b) overseer INSERT under a task she cannot see -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, T3 || '/shot.png'));  perform public.chk('after', '(b) overseer INSERT under a legal-case task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, 'c0000000-0000-0000-0000-0000000000ff/shot.png')); perform public.chk('after', '(b) overseer INSERT under a uuid that is no task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, U3 || '/b0000000-0000-0000-0000-0000000000bb/shot.png')); perform public.chk('after', '(b) overseer INSERT into ANOTHER login''s staging folder -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, 'shot.png'));         perform public.chk('after', '(b) overseer INSERT with no folder -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, '/shot.png'));        perform public.chk('after', '(b) overseer INSERT with an empty first folder -> refused', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''' || T2 || '/%''');
  perform public.chk('after', '(b) overseer cannot SEE the files of a task she cannot see', r = '0', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''' || T3 || '/%''');
  perform public.chk('after', '(b) overseer cannot SEE a legal-case task''s files', r = '0', r);
  -- the INSERT policy ALONE (a client that does not ask for RETURNING never touches the SELECT policy)
  r := public.probe(format(plain, T1 || '/p.png'));  perform public.chk('after', '(a) [no RETURNING] overseer INSERT under a visible task', r = 'ok:1', r);
  r := public.probe(format(plain, T2 || '/p.png'));  perform public.chk('after', '(b) [no RETURNING] overseer INSERT under a task she cannot see -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, T3 || '/p.png'));  perform public.chk('after', '(b) [no RETURNING] overseer INSERT under a legal-case task -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, 'c0000000-0000-0000-0000-0000000000ff/p.png')); perform public.chk('after', '(b) [no RETURNING] overseer INSERT under a uuid that is no task -> refused', r = 'err:42501', r);
  r := public.probe(format(plain, U3 || '/b0000000-0000-0000-0000-0000000000bb/p.png')); perform public.chk('after', '(b) [no RETURNING] overseer INSERT into another login''s staging folder -> refused', r = 'err:42501', r);
  r := public.probe('insert into storage.objects(bucket_id,name) values (''care-home-files'', ''' || T1 || '/p.png'')');
  perform public.chk('after', '(c) [no RETURNING] overseer INSERT into care-home-files under a visible task -> STILL refused', r = 'err:42501', r);
  -- staged files: readable only through a task / comment she can see
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''%staged_on_t1.png''');
  perform public.chk('after', '(b/c) overseer SEES a staged file referenced by a task she can see', r = '1', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''%staged_in_t1_comment.png''');
  perform public.chk('after', '(b/c) overseer SEES a staged file referenced by a comment on a task she can see', r = '1', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''%staged_on_t2.png''');
  perform public.chk('after', '(b) overseer cannot SEE a staged file referenced only by a task she cannot see', r = '0', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''%orphan.png''');
  perform public.chk('after', '(b) overseer cannot SEE another login''s unreferenced staged file', r = '0', r);
  r := public.probe('update storage.objects set name = name where bucket_id = ''task-attachments''');
  perform public.chk('after', '(b) overseer UPDATE in task-attachments changes nothing', r = 'ok:0' or r like 'err:%', r);
  r := public.probe('delete from storage.objects where bucket_id = ''task-attachments''');
  perform public.chk('after', '(b) overseer DELETE in task-attachments changes nothing', r = 'ok:0' or r like 'err:%', r);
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

  -- ===== (d) non-overseers who can see the task can still upload =====
  perform public.as_seat(U3, 'authenticated');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', '(d) assignee INSERT under her task', r = 'ok:1', r);
  r := public.probe(format(ins, T2 || '/n.png')); perform public.chk('after', '(d) assignee INSERT under her other task', r = 'ok:1', r);
  r := public.probe(format(ins, U3 || '/b0000000-0000-0000-0000-0000000000cc/n.png')); perform public.chk('after', '(d) assignee INSERT into her own staging folder', r = 'ok:1', r);
  r := public.probe(format(ins, T3 || '/n.png')); perform public.chk('after', '(d) caregiver INSERT under a legal-case task -> refused', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments''');
  perform public.chk('after', '(d) assignee reads her tasks'' files + her staging folder (seed1, seed2 + her 4 staged files incl. the orphan) and NOT the legal one', r = '6', r);
  reset role;
  perform public.as_seat(U4, 'authenticated');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', '(d) an unrelated caregiver INSERT under someone else''s task -> refused', r = 'err:42501', r);
  r := public.probe(format(ins, U4 || '/b0000000-0000-0000-0000-0000000000dd/n.png')); perform public.chk('after', '(d) unrelated caregiver INSERT into her own staging folder', r = 'ok:1', r);
  r := public.probe(format(ins, U3 || '/b0000000-0000-0000-0000-0000000000ee/n.png')); perform public.chk('after', '(d) unrelated caregiver INSERT into another login''s staging folder -> refused', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments''');
  perform public.chk('after', '(d) an unrelated caregiver reads nothing of other people''s tasks', r = '0', r);
  reset role;
  perform public.as_seat(U2, 'authenticated');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', '(d) home director INSERT under a normal task (can_see_task)', r = 'ok:1', r);
  r := public.probe(format(ins, T3 || '/n.png')); perform public.chk('after', '(d) home director INSERT under a LEGAL-CASE task -> refused (task_select CASE, not bare can_see_task)', r = 'err:42501', r);
  r := public.cnt('select count(*) from storage.objects where bucket_id = ''task-attachments'' and name like ''' || T3 || '/%''');
  perform public.chk('after', '(d) home director cannot READ the legal-case task''s files', r = '0', r);
  reset role;
  perform public.as_seat(U1, 'authenticated');
  r := public.probe(format(ins, T3 || '/n.png')); perform public.chk('after', '(d) executive director INSERT under the legal-case task', r = 'ok:1', r);
  reset role;
  perform public.as_seat(U5, 'authenticated');
  r := public.probe(format(ins, T2 || '/n.png')); perform public.chk('after', '(d) assigner (resident services) INSERT under the task she assigned', r = 'ok:1', r);
  reset role;
  -- ===== anon =====
  perform public.as_seat(null, 'anon');
  r := public.probe(format(ins, T1 || '/n.png')); perform public.chk('after', 'anon INSERT -> refused', r like 'err:%', r);
  r := public.cnt('select count(*) from storage.objects'); perform public.chk('after', 'anon SELECT -> refused', r like 'err:%', r);
  reset role;
  -- ===== care-home-files for a NON-overseer is exactly as before (still open to every signed-in login by app_buckets_all) =====
  perform public.as_seat(U4, 'authenticated');
  r := public.probe('insert into storage.objects(bucket_id,name) values (''care-home-files'', ''x/y.pdf'') returning id');
  perform public.chk('after', 'a non-overseer can STILL insert into care-home-files (legacy fallback path keeps working)', r = 'ok:1', r);
  reset role;
end $a$;

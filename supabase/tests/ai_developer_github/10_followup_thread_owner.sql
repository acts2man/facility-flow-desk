-- A ticket-less follow-up's engineering thread belongs to the administrator who RECORDED it, not to whichever active
-- platform admin happens to sort first by UUID. The fallback is kept for every case where the recorder cannot own it.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck6(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.ck6(boolean, text) to anon, authenticated, service_role;

reset role;
-- More platform admins, one per case the owner rule has to judge. 'ffff…' sorts LAST by UUID, so recording a
-- follow-up as that administrator is what makes the UUID-ordering defect visible rather than accidental.
-- auth.users first: user_profile.id references it.
insert into auth.users (id) values
  ('aaaa1111-0000-0000-0000-00000000aaaa'), ('ffff9999-0000-0000-0000-00000000ffff'),
  ('cccc5555-0000-0000-0000-00000000cccc'), ('dddd6666-0000-0000-0000-00000000dddd')
on conflict (id) do nothing;
insert into public.user_profile (id, role, is_active)
values ('aaaa1111-0000-0000-0000-00000000aaaa', 'admin', true),   -- another active admin
       ('ffff9999-0000-0000-0000-00000000ffff', 'admin', true),   -- sorts LAST by uuid: the recorder below
       ('cccc5555-0000-0000-0000-00000000cccc', 'user',  true),   -- active, not a platform admin
       ('dddd6666-0000-0000-0000-00000000dddd', 'admin', false)   -- platform admin, inactive
on conflict (id) do nothing;

select pg_temp.ck6(public.ai_dev_assess_owner()
                   = (select up.id from public.user_profile up
                       where up.role = 'admin' and coalesce(up.is_active,false) order by up.id limit 1),
  'ai_dev_assess_owner() picks the lowest-UUID active admin - the rule that was deciding ownership');
select pg_temp.ck6(public.ai_dev_assess_owner() <> 'ffff9999-0000-0000-0000-00000000ffff'::uuid,
  'and that is NOT the administrator this test records its follow-up as, so the two rules give different answers');

-- 1. The recorder owns it ------------------------------------------------------------------------------------------
-- Recorded by the LATE-sorting admin, so if ownership still came from the UUID order it would land on the first one.
do $$
declare v_fu uuid; v_th uuid; v_owner uuid;
begin
  -- ai_dev_followup_write is the writer that takes p_actor; the public create() wrapper derives the actor from the
  -- session, which a test cannot vary per call.
  v_fu := public.ai_dev_followup_write(
    null::uuid, 'Thread owner: recorded by the late-sorting administrator'::text,
    'A follow-up recorded by one administrator was appearing in another administrator''s queue.'::text,
    'It appears in the queue of the person who recorded it.'::text,
    'Check the thread owner'::text, 'medium'::text, array['ai_developer']::text[], array[]::text[],
    array['the recorder owns the thread']::text[], array['supabase/migrations/20261123020000_followup_thread_owner_is_recorder.sql']::text[],
    false, null::text, null::uuid, null::uuid, 'ffff9999-0000-0000-0000-00000000ffff'::uuid);
  select thread_id into v_th from public.ai_developer_followup where id = v_fu;
  perform pg_temp.ck6(v_th is not null, 'it still gets an engineering thread at once');
  select created_by into v_owner from public.ai_developer_thread where id = v_th;
  perform pg_temp.ck6(v_owner = 'ffff9999-0000-0000-0000-00000000ffff'::uuid,
    'and the thread belongs to the administrator who RECORDED it, not to the first one by UUID');
  perform pg_temp.ck6(v_owner <> public.ai_dev_assess_owner(),
    'which is a different person from the one the old rule would have chosen - the defect is really fixed');
end $$;

-- 2. The fallback is preserved, case by case ------------------------------------------------------------------------
do $$
declare v_fu uuid; v_th uuid; v_owner uuid; r record;
begin
  for r in select * from (values
      ('cccc5555-0000-0000-0000-00000000cccc'::uuid, 'an active login who is NOT a platform admin'),
      ('dddd6666-0000-0000-0000-00000000dddd'::uuid, 'an INACTIVE platform admin'),
      (null::uuid,                                   'nobody at all (a system-recorded follow-up)')) t(actor, who)
  loop
    v_fu := public.ai_dev_followup_write(
      null::uuid, ('Thread owner fallback: ' || r.who)::text,
      'The recorder cannot own the thread, so the existing rule must still apply.'::text,
      'Ownership falls back to ai_dev_assess_owner().'::text,
      'Check the fallback'::text, 'low'::text, array['ai_developer']::text[], array[]::text[],
      array['the fallback still applies']::text[], array['infra/agent/lib/policy.mjs']::text[],
      false, null::text, null::uuid, null::uuid, r.actor);
    select thread_id into v_th from public.ai_developer_followup where id = v_fu;
    select created_by into v_owner from public.ai_developer_thread where id = v_th;
    perform pg_temp.ck6(v_owner = public.ai_dev_assess_owner(),
      'with ' || r.who || ' as the recorder, ownership falls back to ai_dev_assess_owner()');
  end loop;
end $$;

-- 3. Nobody is widened: the owner is always an active platform admin either way --------------------------------------
select pg_temp.ck6((select count(*) from public.ai_developer_thread t
                     join public.ai_developer_followup f on f.thread_id = t.id
                     join public.user_profile up on up.id = t.created_by
                    where up.role <> 'admin' or not coalesce(up.is_active, false)) = 0,
  'every follow-up thread is owned by an ACTIVE platform admin - the only change is which one');

-- 4. Stage B keeps its own rule ---------------------------------------------------------------------------------------
select pg_temp.ck6((select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'ai_dev_assess_owner')
                   ilike '%order by up.id%',
  'ai_dev_assess_owner() itself is untouched, so the autonomous assessment path is unchanged');

-- 5. Not retrospective -------------------------------------------------------------------------------------------------
do $$
declare v_fu uuid; v_th uuid; v_before uuid; v_after uuid;
begin
  select f.id, f.thread_id into v_fu, v_th from public.ai_developer_followup f
   where f.title like 'Thread owner: recorded by the late-sorting%';
  select created_by into v_before from public.ai_developer_thread where id = v_th;
  -- Calling again on a follow-up that already has a thread must change nothing at all.
  perform public.ai_dev_followup_ensure_thread(v_fu);
  select created_by into v_after from public.ai_developer_thread where id = v_th;
  perform pg_temp.ck6(v_before = v_after and (select thread_id from public.ai_developer_followup where id = v_fu) = v_th,
    'a follow-up that already has a thread is left exactly as it is - no reassignment, no second thread');
end $$;

-- 6. Still out of a browser's reach -------------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
declare v_msg text;
begin
  begin
    perform public.ai_dev_followup_thread_owner('00000000-0000-0000-0000-000000000000'::uuid);
    raise exception 'FAIL a signed-in user could call the owner helper';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    if v_msg like 'FAIL%' then raise; end if;
    perform pg_temp.ck6(v_msg ilike '%permission denied%', 'the owner helper is not callable by a signed-in user');
  end;
end $$;
reset role;

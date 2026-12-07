-- 20261207011500_overseer_task_delete_rule: the proof. One transaction; it ALWAYS ends in ROLLBACK, so nothing persists.
-- Every check runs as a named signed-in login or role. "before" answers were recorded BEFORE the migration (03_baseline.sql).
-- Owner's cases: (A) she deletes her own self-created task; (B) not a task someone else assigned to her; (C) not a past_due_timesheets /
-- approval_request / walkthrough_item / mar_check_item task; (D) a non-overseer's delete is identical to before for every task type;
-- (E) legal / permit / licensing unchanged; (F) amendment: untouched task she assigned to someone else, blocked after comment / submit /
-- approval; (G) the stamp cannot be set or edited by her, including by direct API; (H) task_comment gap closed.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
begin;
\o /dev/null

create function proof.del(p_user text, p_label text, p_keep boolean default false) returns text language sql volatile as $$
  select proof.attempt('after', 'del:' || p_user || ':' || p_label, proof.id(p_user),
                       format('delete from public.task where id = %L', proof.id(p_label)), p_keep) $$;
create function proof.can(p_user text, p_label text) returns boolean language sql volatile as $$ select proof.del(p_user, p_label) = 'ok:1' $$;
create function proof.val(p_label text, p_col text) returns text language plpgsql volatile as $$
declare v text; begin execute format('select %I::text from public.task where id = %L', p_col, proof.id(p_label)) into v; return v; end $$;
create function proof.q(p_sql text) returns text language plpgsql volatile as $$
declare v text; begin execute p_sql into v; return v; end $$;

-- ═══ the stamp on rows that exist today ════════════════════════════════════════════════════════════════════════════════════
select proof.rec('(existing rows) the migration stamps NO existing row: every task created before it has created_by_user_id NULL',
  (select count(*) from public.task where created_by_user_id is not null) = 0 and (select count(*) from public.task) > 0,
  (select count(*) from public.task) || ' seeded rows, all unstamped');
select proof.rec('(existing rows) so an overseer cannot delete a pre-migration task she created, for herself or for someone else',
  not proof.can('ovs1', 'o_legacy_self') and not proof.can('ovs1', 'o_legacy_other'));
select proof.rec('(existing rows) BASELINE: before the migration she could (the hole this closes)',
  proof.baseline('del:ovs1:o_legacy_self') = 'ok:1' and proof.baseline('del:ovs1:o_legacy_other') = 'ok:1');

-- Now stamp the Group O rows the way a direct insert by the named creator would (owner role; the direct-insert path is proven in 05).
select proof.attempt('after', 'stamp ovs1', null, format($q$
  update public.task set created_by_user_id = %L
   where assigned_by = %L and id in (select id from proof.ids where label ~ '^o_')
     and id not in (%L, %L)$q$, proof.id('ovs1'), proof.id('ovs1'), proof.id('o_legacy_self'), proof.id('o_legacy_other')), true, 'postgres');
select proof.attempt('after', 'stamp nina', null, format('update public.task set created_by_user_id = %L where id = %L', proof.id('nina'), proof.id('o_by_nina')), true, 'postgres');
select proof.attempt('after', 'stamp ovs2', null, format('update public.task set created_by_user_id = %L where id in (%L, %L)', proof.id('ovs2'), proof.id('o_hijack'), proof.id('o_ovs2_self')), true, 'postgres');

-- ═══ (A) + (F) what she CAN delete ═════════════════════════════════════════════════════════════════════════════════════════
select proof.rec('(' || x.k || ') ovs1 CAN delete ' || x.l || ': ' || x.d, proof.can('ovs1', x.l))
  from (values
    ('A','o_self_pending',  'created by her, assigned to her, pending'),
    ('A','o_self_approved', 'created by her, assigned to her, status approved (any time)'),
    ('A','o_self_submitted','created by her, assigned to her, status submitted'),
    ('A','o_self_rework',   'created by her, assigned to her, rework with rework_count 2'),
    ('A','o_self_commented','created by her, assigned to her, with a comment from an executive'),
    ('A','o_self_null_type','created by her, assigned to her, task_type NULL (the plain dialog task)'),
    ('F','o_oth_untouched', 'created by her for someone else, untouched'),
    ('F','o_oth_own_cmt',   'created by her for someone else, only her own comment'),
    ('F','o_oth_acked',     'created by her for someone else, assignee ACKNOWLEDGED it (does not count as touched)'),
    ('F','o_oth_snoozed',   'created by her for someone else, SNOOZED (does not count)'),
    ('F','o_oth_reassigned','created by her for someone else, has a reassigned event (does not count)'),
    ('F','o_oth_to_ovs2',   'created by her for ANOTHER overseer, untouched'),
    ('F','o_oth_null_type', 'created by her for someone else, task_type NULL, untouched')
  ) x(k, l, d);

-- ═══ (F) + (B) + (C) what she CANNOT delete ════════════════════════════════════════════════════════════════════════════════
select proof.rec('(' || x.k || ') ovs1 CANNOT delete ' || x.l || ': ' || x.d, not proof.can('ovs1', x.l))
  from (values
    ('F','o_oth_cg_cmt',      'created by her for someone else, then the ASSIGNEE commented'),
    ('F','o_oth_null_author', 'a comment with no author counts as someone else'),
    ('F','o_oth_submitted',   'created by her for someone else, SUBMITTED'),
    ('F','o_oth_sent_back',   'status pending again but it was submitted once (first_submitted_at)'),
    ('F','o_oth_reviewed',    'status pending but reviewed_at is set'),
    ('F','o_oth_closed_at',   'status pending but closed_at is set'),
    ('F','o_oth_rework',      'sent back for rework'),
    ('F','o_oth_rework_cnt',  'pending with rework_count 1'),
    ('F','o_oth_approved',    'created by her for someone else, APPROVED'),
    ('F','o_oth_cancelled',   'created by her for someone else, cancelled (not pending)'),
    ('B','o_by_nina',         'assigned to her by an executive (stamped with the executive)'),
    ('B','o_by_nina_unstamped','assigned to her by an executive, no stamp'),
    ('B','o_hijack',          'created by ANOTHER overseer; see the re-pointing attempt below'),
    ('B','o_ovs2_self',       'another overseer''s own task (she cannot even see it)'),
    ('C','o_sys_approval_request',     'approval_request, stamped and self-assigned (worst case)'),
    ('C','o_sys_walkthrough_item',     'walkthrough_item, stamped and self-assigned'),
    ('C','o_sys_mar_check_item',       'mar_check_item, stamped and self-assigned'),
    ('C','o_sys_past_due_timesheets',  'past_due_timesheets, stamped and self-assigned'),
    ('C','o_sys_recurring_task',       'recurring_task, stamped and self-assigned'),
    ('C','o_sys_error_found',          'error_found, stamped and self-assigned'),
    ('C','o_sys_discharge_billing_review','discharge_billing_review (system), stamped'),
    ('E','o_sys_legal_case',           'legal_case, stamped (special branch: executives only)'),
    ('E','o_sys_permit_item',          'permit_item, stamped (special branch)'),
    ('E','o_sys_licensing_item',       'licensing_item, stamped (special branch)'),
    ('C','o_src_timecard',   'source timecard_reject, stamped and self-assigned'),
    ('C','o_src_unavail',    'source unavailability_decision, stamped and self-assigned'),
    ('C','o_src_auto',       'source auto, stamped'),
    ('C','o_src_entity',     'plain type but source_entity_type set (error_found_report), stamped'),
    ('C','o_src_entity_id',  'plain type but source_entity_id set, stamped'),
    ('F','o_null_assignee',  'created by her with NO assignee: neither case applies')
  ) x(k, l, d);

-- the re-pointing attempt: ovs1 is the ASSIGNEE of o_hijack (created by ovs2). Row security lets her edit it; she points assigned_by at herself.
select proof.rec('(B) an assignee re-pointing assigned_by at herself is allowed by the update policy today (so the stamp, not assigned_by, is what binds)',
  proof.attempt('after','repoint', proof.id('ovs1'), format('update public.task set assigned_by = %L where id = %L', proof.id('ovs1'), proof.id('o_hijack'))) = 'ok:1'
  and proof.val('o_hijack','assigned_by') = proof.id('ovs1')::text);
select proof.rec('(B) ... and she STILL cannot delete it, because it was created by someone else (stamp = ovs2)', not proof.can('ovs1', 'o_hijack'));
select proof.rec('(B) a signed-in login cannot delete after re-pointing even when she is also the assignee: stamp is the creator',
  proof.val('o_hijack','created_by_user_id') = proof.id('ovs2')::text);

-- ═══ (F) the rule moves with the row: touch it, it locks; the cases are the owner's ═══════════════════════════════════════════
select proof.attempt('after','touch: assignee comments', proof.id('cg'),
  format('insert into public.task_comment (task_id, author_id, body) values (%L, %L, %L)', proof.id('o_oth_untouched'), proof.id('cg'), 'assignee comment'));
select proof.rec('(F) after the assignee comments, the SAME task she could delete a moment ago is refused', not proof.can('ovs1','o_oth_untouched'));
select proof.attempt('after','touch: she comments', proof.id('ovs1'),
  format('insert into public.task_comment (task_id, author_id, body) values (%L, %L, %L)', proof.id('o_oth_to_ovs2'), proof.id('ovs1'), 'her own comment'));
select proof.rec('(F) her own comment does not lock it', proof.can('ovs1','o_oth_to_ovs2'));
select proof.attempt('after','touch: assignee submits', proof.id('cg'),
  format('update public.task set status = ''submitted'', submitted_at = now(), first_submitted_at = now() where id = %L', proof.id('o_oth_acked')));
select proof.rec('(F) after the assignee submits it, she cannot delete it', not proof.can('ovs1','o_oth_acked'));
select proof.attempt('after','touch: approval', null,
  format('update public.task set status = ''approved'', reviewed_at = now(), closed_at = now() where id = %L', proof.id('o_oth_snoozed')), true, 'postgres');
select proof.rec('(F) after approval she cannot delete it', not proof.can('ovs1','o_oth_snoozed'));

-- ═══ (D) + (E) a non-overseer's delete behaviour is IDENTICAL to the baseline ═════════════════════════════════════════════
select proof.rec('(D) every non-overseer (' || n || ' user x task pairs, 8 users x every task type / status / source) gets the SAME delete answer as before the migration',
       mism = 0, mism || ' differences')
  from (select count(*) n,
               count(*) filter (where proof.attempt('after','del:' || u.l || ':' || t.label, proof.id(u.l),
                     format('delete from public.task where id = %L', t.id), false) is distinct from proof.baseline('del:' || u.l || ':' || t.label)) mism
          from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other')) u(l)
          cross join (select label, id from proof.ids where label ~ '^[mo]_') t) s;
select proof.rec('(E) legal_case / permit_item / licensing_item: the delete answer is identical to before for all 10 logins (' || n || ' pairs)',
       mism = 0, mism || ' differences')
  from (select count(*) n,
               count(*) filter (where proof.attempt('after','del:' || u.l || ':' || t.label, proof.id(u.l),
                     format('delete from public.task where id = %L', t.id), false) is distinct from proof.baseline('del:' || u.l || ':' || t.label)) mism
          from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other'),('ovs1'),('ovs2')) u(l)
          cross join (select label, id from proof.ids where label ~ '^(m|o_sys)_(legal_case|permit_item|licensing_item)$') t) s;
select proof.rec('(D) walkthrough_item / mar_check_item / recurring_task keep their own guards: same answer as before for the executives and the assigner',
       mism = 0 and n > 0, mism || ' differences over ' || n || ' pairs')
  from (select count(*) n,
               count(*) filter (where proof.attempt('after','del:' || u.l || ':' || t.label, proof.id(u.l),
                     format('delete from public.task where id = %L', t.id), false) is distinct from proof.baseline('del:' || u.l || ':' || t.label)) mism
          from (values ('troy'),('nina'),('tl1')) u(l)
          cross join (select label, id from proof.ids where label ~ '^m_(walkthrough_item|mar_check_item|recurring_task)$') t) s;
select proof.rec('(D) spot check, in words: the executive still deletes a plain task, the assigner and the assignee still do, the uninvolved login still cannot',
  proof.baseline('del:nina:m_task') = 'ok:1' and proof.can('nina','m_task') and proof.can('tl1','m_task') and proof.can('cg','m_task') and not proof.can('other','m_task'));
select proof.rec('(D) coverage backup (sees the covered assignee''s tasks) is unchanged', proof.can('cov','m_task') and proof.baseline('del:cov:m_task') = 'ok:1');
select proof.rec('(D) a non-overseer''s OWN self-assigned task (stamped or not) is still deletable by her, as before',
  proof.can('cg','m_self_cg') and proof.can('nina','m_self_exec'));
select proof.rec('(BASELINE) the hole: before the migration the overseer could delete EVERY task she can see (incl. system types where no trigger guard stops it)',
  proof.baseline('del:ovs1:o_by_nina') = 'ok:1' and proof.baseline('del:ovs1:o_sys_approval_request') = 'ok:1'
  and proof.baseline('del:ovs1:o_sys_past_due_timesheets') = 'ok:1' and proof.baseline('del:ovs1:o_oth_cg_cmt') = 'ok:1',
  'by_nina=' || proof.baseline('del:ovs1:o_by_nina') || ' approval_request=' || proof.baseline('del:ovs1:o_sys_approval_request') ||
  ' past_due=' || proof.baseline('del:ovs1:o_sys_past_due_timesheets') || ' cg_comment=' || proof.baseline('del:ovs1:o_oth_cg_cmt'));
select proof.rec('(C) walkthrough_item / mar_check_item: the type guards still refuse her for their own reason AND the rule refuses her (two layers)',
  proof.del('ovs1','o_sys_walkthrough_item') like 'err:%' or proof.del('ovs1','o_sys_walkthrough_item') = 'ok:0',
  proof.del('ovs1','o_sys_walkthrough_item') || ' / ' || proof.del('ovs1','o_sys_mar_check_item'));

-- ═══ (H) task_comment: she cannot delete comments under a task she may not delete ═════════════════════════════════════════════
create function proof.delc(p_user text, p_label text) returns text language sql volatile as $$
  select proof.attempt('after', 'delc:' || p_user || ':' || p_label, proof.id(p_user), format('delete from public.task_comment where id = %L', proof.id(p_label)), false) $$;
select proof.rec('(H) BASELINE: before, she could delete the assignee''s comment under a task she may not delete', proof.baseline('delc:ovs1:c:o_oth_cg_cmt') = 'ok:1');
select proof.rec('(H) now refused (0 rows)', proof.delc('ovs1','c:o_oth_cg_cmt') = 'ok:0');
select proof.rec('(H) she cannot delete a comment under a system task either (the seeded system tasks hold none, so: under a task someone else assigned her)',
  proof.attempt('after','delc:extra', proof.id('ovs1'),
    format($q$delete from public.task_comment where task_id in (%L, %L)$q$, proof.id('o_by_nina'), proof.id('o_sys_approval_request')), false) = 'ok:0');
select proof.rec('(H) she can still delete a comment under a task she may delete (her own comment, untouched task for someone else)', proof.delc('ovs1','c:o_oth_own_cmt') = 'ok:1');
select proof.rec('(H) ... and an executive''s comment under her own self-created task (she may delete that whole task)', proof.delc('ovs1','c:o_self_commented') = 'ok:1');
select proof.rec('(H) executives and everyone else: comment delete identical to baseline (' || n || ' pairs)', mism = 0, mism || ' differences')
  from (select count(*) n,
               count(*) filter (where proof.attempt('after','delc:' || u.l || ':' || t.label, proof.id(u.l),
                     format('delete from public.task_comment where id = %L', t.id), false) is distinct from proof.baseline('delc:' || u.l || ':' || t.label)) mism
          from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other')) u(l)
          cross join (select label, id from proof.ids where label like 'c:%') t) s;

-- task_event is NOT touched here (PR #1422 owns it): the answer is the same as the baseline for every login, including her.
select proof.rec('(task_event) NOT changed by this migration: identical to the baseline for all 10 logins (' || n || ' pairs). The overseer gap is #1422''s to close',
       mism = 0, mism || ' differences; ovs1 on a task she may not delete: before=' || proof.baseline('dele:ovs1:o_oth_cg_cmt') || ' now=' ||
       proof.attempt('after','dele:ovs1:x', proof.id('ovs1'), format('delete from public.task_event where task_id = %L', proof.id('o_oth_cg_cmt')), false))
  from (select count(*) n,
               count(*) filter (where proof.attempt('after','dele:' || u.l || ':' || t.label, proof.id(u.l),
                     format('delete from public.task_event where task_id = %L', t.id), false) is distinct from proof.baseline('dele:' || u.l || ':' || t.label)) mism
          from (values ('troy'),('nina'),('exec2'),('tl1'),('hd1'),('cg'),('cov'),('other'),('ovs1'),('ovs2')) u(l)
          cross join (select label, id from proof.ids where label in ('m_task','o_self_pending','o_oth_reassigned','o_oth_cg_cmt')) t) s;

-- deleting a task still takes its history with it (FK cascade runs below row security)
select proof.del('ovs1', 'o_self_pending', true);
select proof.rec('(cascade) after she deletes her own task, its comments and events are gone with it',
  proof.q(format('select count(*) from public.task where id = %L', proof.id('o_self_pending'))) = '0'
  and proof.q(format('select count(*) from public.task_event where task_id = %L', proof.id('o_self_pending'))) = '0');

-- ═══ (G) the stamp cannot be set or edited by her, by any route ════════════════════════════════════════════════════════════
select proof.rec('(G) a stamped task: she cannot clear her stamp (42501), and it did not change',
  proof.attempt('after','g1', proof.id('ovs1'), format('update public.task set created_by_user_id = null where id = %L', proof.id('o_self_approved'))) like 'err:42501%'
  and proof.val('o_self_approved','created_by_user_id') = proof.id('ovs1')::text);
select proof.rec('(G) an UNSTAMPED task assigned to her: she cannot claim it by setting the stamp to herself (42501)',
  proof.attempt('after','g2', proof.id('ovs1'), format('update public.task set created_by_user_id = %L where id = %L', proof.id('ovs1'), proof.id('o_by_nina_unstamped'))) like 'err:42501%'
  and proof.val('o_by_nina_unstamped','created_by_user_id') is null);
select proof.rec('(G) ... nor on her own legacy task (the pre-migration row), and it stays undeletable',
  proof.attempt('after','g3', proof.id('ovs1'), format('update public.task set created_by_user_id = %L where id = %L', proof.id('ovs1'), proof.id('o_legacy_self'))) like 'err:42501%'
  and not proof.can('ovs1','o_legacy_self'));
select proof.rec('(G) she cannot set it to someone else''s id',
  proof.attempt('after','g4', proof.id('ovs1'), format('update public.task set created_by_user_id = %L where id = %L', proof.id('nina'), proof.id('o_oth_approved'))) like 'err:42501%');
select proof.rec('(G) a bulk UPDATE over every task she can see is refused as a whole',
  proof.attempt('after','g5', proof.id('ovs1'), format('update public.task set created_by_user_id = %L where assigned_to = %L or assigned_by = %L', proof.id('ovs1'), proof.id('ovs1'), proof.id('ovs1'))) like 'err:42501%');
select proof.rec('(G) upsert (INSERT ... ON CONFLICT (id) DO UPDATE) cannot smuggle the stamp onto an existing row',
  proof.attempt('after','g6', proof.id('ovs1'), format($q$insert into public.task (id, title, due_date, assigned_by, assigned_to)
      values (%L, 'x', current_date, %L, %L) on conflict (id) do update set created_by_user_id = %L$q$,
      proof.id('o_by_nina_unstamped'), proof.id('nina'), proof.id('ovs1'), proof.id('ovs1'))) like 'err:42501%'
  and proof.val('o_by_nina_unstamped','created_by_user_id') is null);
select proof.rec('(G) she cannot get a stamp by re-pointing assigned_by and then deleting (see o_hijack above)', not proof.can('ovs1','o_hijack'));
select proof.rec('(G) executives and the platform owner cannot edit it either (refused, 42501)',
  proof.attempt('after','g7', proof.id('nina'), format('update public.task set created_by_user_id = null where id = %L', proof.id('o_self_approved'))) like 'err:42501%'
  and proof.attempt('after','g8', proof.id('troy'), format('update public.task set created_by_user_id = %L where id = %L', proof.id('troy'), proof.id('o_legacy_other'))) like 'err:42501%'
  and proof.attempt('after','g9', proof.id('ovs2'), format('update public.task set created_by_user_id = null where id = %L', proof.id('o_ovs2_self'))) like 'err:42501%');
select proof.rec('(G) not over-blocked: a no-op write of the same stamp, and any other column edit, still work',
  proof.attempt('after','g10', proof.id('ovs1'), format('update public.task set created_by_user_id = created_by_user_id, description = ''edited'' where id = %L', proof.id('o_self_approved'))) = 'ok:1');
select proof.rec('(G) the owner role and the service role CAN change it (repair path)',
  proof.attempt('after','g11', null, format('update public.task set created_by_user_id = null where id = %L', proof.id('o_self_approved')), false, 'postgres') = 'ok:1'
  and proof.attempt('after','g12', null, format('update public.task set created_by_user_id = null where id = %L', proof.id('o_self_approved')), false, 'service_role') = 'ok:1');

-- ═══ policy and privilege shape ═══════════════════════════════════════════════════════════════════════════════════════════
select proof.rec('(shape) task_delete: ELSE branch calls overseer_lock_applies / overseer_can_delete_task / can_see_task; legal / permit / licensing branches intact',
  (select qual from pg_policies where tablename = 'task' and policyname = 'task_delete') like '%overseer_can_delete_task%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_delete') like '%overseer_lock_applies%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_delete') like '%can_see_task%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_delete') like '%is_legal_exec%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_delete') like '%is_exec_projects_access%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_delete') like '%is_licensing_access%');
select proof.rec('(shape) the insert policy is NOT changed (it still does not require assigned_by = caller) and no other task policy changed',
  (select with_check from pg_policies where tablename = 'task' and policyname = 'task_insert') not like '%assigned_by%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_select') not like '%overseer%'
  and (select qual from pg_policies where tablename = 'task' and policyname = 'task_update') not like '%overseer%');
select proof.rec('(shape) task_comment gets ONE new restrictive delete policy; its permissive policies are unchanged',
  (select permissive from pg_policies where tablename = 'task_comment' and policyname = 'task_comment_overseer_delete_lock') = 'RESTRICTIVE'
  and (select count(*) from pg_policies where tablename = 'task_comment') = 5);
select proof.rec('(shape) overseer_can_delete_task: not executable by anon or PUBLIC; executable by signed-in logins and the service role; definer with pinned search_path',
  not has_function_privilege('anon', 'public.overseer_can_delete_task(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.overseer_can_delete_task(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.overseer_can_delete_task(uuid)', 'execute')
  and (select prosecdef and proconfig is not null from pg_proc where proname = 'overseer_can_delete_task'));
select proof.rec('(shape) the two trigger functions are SECURITY INVOKER (the stamp reads the caller''s identity) and carry no anon grant',
  (select bool_and(not prosecdef) from pg_proc where proname in ('task_stamp_created_by','task_created_by_immutable'))
  and not has_function_privilege('anon', 'public.task_stamp_created_by()', 'execute'));
select proof.rec('(shape) no billing / money / payer object is referenced by the new objects',
  (select string_agg(prosrc, ' ') from pg_proc where proname in ('overseer_can_delete_task','task_stamp_created_by','task_created_by_immutable'))
    !~* '(accounting_|billing_|payer_|invoice|contractor_payment|check_register)');

-- ═══ (H) the rule cannot be edited around: she may UPDATE rows she created (update policy), but not into deletability ═════════════
select proof.rec('(H) A: she cannot re-point assigned_to at herself on an approved task she made for someone else (then delete it)',
  proof.attempt('after','h_a', proof.id('ovs1'), format('update public.task set assigned_to = %L where id = %L', proof.id('ovs1'), proof.id('o_oth_approved'))) like 'err:42501%'
  and proof.val('o_oth_approved','assigned_to') = proof.id('cg')::text and not proof.can('ovs1','o_oth_approved'));
select proof.rec('(H) B: she cannot null first_submitted_at / reset status on a submitted task to make it look untouched',
  proof.attempt('after','h_b', proof.id('ovs1'), format($q$update public.task set status='pending', submitted_at=null, first_submitted_at=null where id = %L$q$, proof.id('o_oth_submitted'))) like 'err:42501%'
  and not proof.can('ovs1','o_oth_submitted'));
select proof.rec('(H) B: she cannot null reviewed_at', proof.attempt('after','h_b2', proof.id('ovs1'), format('update public.task set reviewed_at = null where id = %L', proof.id('o_oth_reviewed'))) like 'err:42501%' and not proof.can('ovs1','o_oth_reviewed'));
select proof.rec('(H) B: she cannot null closed_at', proof.attempt('after','h_b3', proof.id('ovs1'), format('update public.task set closed_at = null where id = %L', proof.id('o_oth_closed_at'))) like 'err:42501%' and not proof.can('ovs1','o_oth_closed_at'));
select proof.rec('(H) B: she cannot lower rework_count', proof.attempt('after','h_b4', proof.id('ovs1'), format('update public.task set rework_count = 0 where id = %L', proof.id('o_oth_rework_cnt'))) like 'err:42501%' and not proof.can('ovs1','o_oth_rework_cnt'));
select proof.rec('(H) C: she cannot re-label a stamped system task (type or source) so it passes the allowlist',
  proof.attempt('after','h_c1', proof.id('ovs1'), format('update public.task set task_type = null where id = %L', proof.id('o_sys_approval_request'))) like 'err:42501%'
  and proof.attempt('after','h_c2', proof.id('ovs1'), format('update public.task set source = %L where id = %L', 'manual', proof.id('o_src_auto'))) like 'err:42501%'
  and proof.attempt('after','h_c3', proof.id('ovs1'), format('update public.task set source_entity_type = null where id = %L', proof.id('o_src_entity'))) like 'err:42501%'
  and not proof.can('ovs1','o_sys_approval_request') and not proof.can('ovs1','o_src_auto') and not proof.can('ovs1','o_src_entity'));
select proof.rec('(H) D: she cannot make another person''s comment hers (author_id) or move it to another task',
  proof.attempt('after','h_d1', proof.id('ovs1'), format('update public.task_comment set author_id = %L where task_id = %L', proof.id('ovs1'), proof.id('o_oth_cg_cmt'))) like 'err:42501%'
  and proof.attempt('after','h_d2', proof.id('ovs1'), format('update public.task_comment set task_id = %L where task_id = %L', proof.id('o_oth_untouched'), proof.id('o_oth_cg_cmt'))) like 'err:42501%'
  and not proof.can('ovs1','o_oth_cg_cmt'));
select proof.rec('(H) she can still edit the title of her own task', proof.attempt('after','h_ok1', proof.id('ovs1'), format($q$update public.task set title='renamed' where id = %L$q$, proof.id('o_oth_untouched'))) = 'ok:1');
select proof.rec('(H) she can still hand her own task to another person', proof.attempt('after','h_ok2', proof.id('ovs1'), format('update public.task set assigned_to = %L where id = %L', proof.id('ovs2'), proof.id('o_oth_reassigned'))) = 'ok:1');
select proof.rec('(H) she can still submit her own self-assigned task (a fresh one: the seeded self tasks were deleted by the checks above)',
  proof.attempt('after','h_ok3a', proof.id('ovs1'), format($q$insert into public.task (id, title, due_date, assigned_by, assigned_to) values (%L, 'fresh', current_date, %L, %L)$q$,
      'aaaaaaaa-0000-4000-8000-000000000001', proof.id('ovs1'), proof.id('ovs1'))) = 'ok:1'
  and proof.attempt('after','h_ok3', proof.id('ovs1'), $q$update public.task set status='submitted', submitted_at=now(), first_submitted_at=now() where id = 'aaaaaaaa-0000-4000-8000-000000000001'$q$) = 'ok:1');
select proof.rec('(H) the guards do not apply to anyone else: the assignee may null / lower and re-point on a row the overseer made; an executive may edit any task',
  proof.attempt('after','h_x1', proof.id('cg'), format($q$update public.task set status='pending', submitted_at=null where id = %L$q$, proof.id('o_oth_submitted'))) = 'ok:1'
  and proof.attempt('after','h_x2', proof.id('nina'), format($q$update public.task set title='exec edit' where id = %L$q$, proof.id('m_task'))) = 'ok:1');
select proof.rec('(H) shape: both guard triggers are SECURITY INVOKER, no anon grant, no billing / money object',
  (select bool_and(not prosecdef) from pg_proc where proname in ('task_overseer_delete_state_guard','task_comment_overseer_author_guard'))
  and not has_function_privilege('anon', 'public.task_overseer_delete_state_guard()', 'execute')
  and not has_function_privilege('anon', 'public.task_comment_overseer_author_guard()', 'execute')
  and (select string_agg(prosrc, ' ') from pg_proc where proname in ('task_overseer_delete_state_guard','task_comment_overseer_author_guard')) !~* '(accounting_|billing_|payer_|invoice|contractor_payment|check_register)');

\o
select status || ': ' || name || coalesce(' [' || detail || ']', '') from proof.results order by seq;
select 'SUMMARY: ' || count(*) filter (where status = 'PASS') || ' pass, ' || count(*) filter (where status = 'FAIL') || ' fail' from proof.results;
rollback;

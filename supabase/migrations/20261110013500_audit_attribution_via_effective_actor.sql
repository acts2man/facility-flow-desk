-- Route CRM-wide audit / stamp attribution through public.effective_actor_uuid()
-- (migration 20261109171449_effective_actor_identity_mapping).
--
-- WHAT CHANGES: in the 12 functions below, every `auth.uid()` that decides WHO a
-- row is attributed to becomes `public.effective_actor_uuid()`. That maps Troy
-- Johnson's user id to Nina Johnson's and passes every other id (and NULL =
-- system/automation) through unchanged. Email and display name already resolve
-- from that id, so future rows read as the mapped person end to end.
--
-- HOW: each function is re-created from its own CURRENT live definition with the
-- text `auth.uid()` replaced, so nothing else in any body (grants, search_path,
-- SECURITY mode, logic) can drift. The expected number of replacements per
-- function is asserted; a function that has changed shape since this was written
-- fails the migration instead of being patched blind. Re-running is safe: a
-- function that already has no `auth.uid()` and already calls the mapping is
-- skipped.
--
-- NOT CHANGED, on purpose:
--   * Authorization checks (is_exec(), is_legal_exec(), can_change_room_type(), ...)
--     keep reading the REAL auth.uid(). Only attribution moves.
--   * start_impersonation writes actor_email by design: impersonation must
--     record the real actor.
--   * pni_transaction_void_or_delete takes the actor from its p_actor_email
--     argument and log_unavailability_override from NEW.unavailability_override_by;
--     both are client-supplied values, not auth.uid(), so the database cannot map
--     them (see PR notes).
--   * pay_period_lock_sweep is a pure system actor (no user id at all).
--   * audit_log is append-only (audit_log_block_mutation): existing rows are NOT
--     rewritten. This changes FUTURE rows only.

do $$
declare
  t      record;
  v_oid  oid;
  v_def  text;
  v_n    int;
  v_done int := 0;
begin
  for t in
    select * from (values
      ('public.record_audit_event()',                                     1),
      ('public.payout_run_discard(uuid,text,boolean)',                    2),
      ('public.record_face_sheet_access(text)',                           1),
      ('public.set_room_type(uuid,text,text,boolean)',                    1),
      ('public.log_schedule_timecard_change()',                           1),
      ('public.admin_reset_sensitive_doc_pin(uuid)',                      1),
      ('public.vendor_1099_auto_flag(uuid,integer)',                      2),
      ('public.extend_timesheet_links(uuid[],timestamp with time zone,text)', 1),
      ('public.lead_tentative_hold_audit()',                              1),
      ('public.sync_ach_enrollment_to_task()',                            1),
      ('public.legal_stamp_actor()',                                      1),
      ('public.legal_case_set_strategy(uuid,text)',                       1)
    ) as x(sig, expected)
  loop
    v_oid := to_regprocedure(t.sig);
    if v_oid is null then
      raise exception 'audit attribution: function % not found', t.sig;
    end if;

    v_def := pg_get_functiondef(v_oid);
    v_n   := (length(v_def) - length(replace(v_def, 'auth.uid()', ''))) / length('auth.uid()');

    if v_n = 0 and position('effective_actor_uuid()' in v_def) > 0 then
      raise notice 'audit attribution: % already routed, skipped', t.sig;
      continue;
    end if;
    if v_n <> t.expected then
      raise exception 'audit attribution: % has % auth.uid() occurrence(s), expected %; review before patching',
        t.sig, v_n, t.expected;
    end if;

    execute replace(v_def, 'auth.uid()', 'public.effective_actor_uuid()');
    v_done := v_done + 1;
  end loop;

  raise notice 'audit attribution: % function(s) re-created', v_done;
end $$;

notify pgrst, 'reload schema';

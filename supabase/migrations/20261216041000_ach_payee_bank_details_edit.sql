-- ACH Payees: the account last 4 and the bank name become editable, server-side,
-- with the "one account per worker" rule enforced in one place and every change
-- written to the universal audit_log.
--
-- WHY THIS IS A MIGRATION AND NOT JUST A FORM
-- Three things the browser structurally cannot do:
--
--   1. AUDIT. public.audit_log is append-only and `authenticated` holds SELECT
--      ONLY (read from the live catalogue 2026-11-23) — there is no INSERT
--      grant, deliberately, so that an audit row can never be written or shaped
--      by a client. Every row comes from a trigger (record_audit_event) or from
--      a SECURITY DEFINER function (set_room_type is the precedent this follows
--      almost line for line). An audited edit therefore has to be an RPC.
--
--   2. THE STANDING RULE. "Every ACH setup for the same worker carries the same
--      last 4" is a statement about a SET of rows, not about the row being
--      edited. Writing it in the component would mean the browser issuing a
--      multi-row update and N audit writes, non-atomically, with a half-applied
--      state reachable by closing the tab. Here it is one statement in one
--      transaction.
--
--   3. ONE GATE. staff_llc_ach_enrollment has row security ON with four
--      policies gated by can_manage_ach_enrollment() (read live 2026-12-16).
--      These functions are SECURITY DEFINER (they must write audit_log), so
--      they ignore those policies; each one therefore asks the SAME predicate
--      first, through can_edit_ach_bank_details(). Nobody is widened or
--      narrowed: whoever may edit the row directly may edit it here.
--
-- WHAT IS DELIBERATELY NOT TOUCHED
--   * status, submitted_on, approved_on. trg_ach_enrollment_task_sync watches
--      exactly those two columns and status, and returns early when none of them
--      changed, so an edit made here fires no alert, moves no task due date and
--      writes no task comment. The UPDATEs below name only account_last4 /
--      bank_name, so that early return is the path every save takes.
--      (ztrg_ach_enrollment_rollup is FOR EACH STATEMENT and re-syncs the single
--      rollup task once per save, as it already does for any write.)
--   * The table's policies and grants are unchanged.
--   * payee_name_at_bank and its savePayeeNameAtBank path: unchanged.
--   * No backfill. Some workers hold DIFFERENT last 4s across their companies
--      (8 of 75 on 2026-11-23); this migration reports that state to the
--      operator in the confirmation and lets them resolve it by saving, rather
--      than guessing which value is right.
--
-- ONE ACCOUNT PER WORKER covers BOTH fields: the account last 4 and the bank
-- name are facts about the one bank account every company pays into, so both
-- savers write every enrollment row the worker has (owner rule, review of the
-- first draft, 2026-11-23).

-- ─────────────────────────────────────────────────────────────────────────────
-- Who may edit these fields.
--
-- A SEPARATE, NAMED predicate so it can move on its own later. TODAY it is
-- exactly can_manage_ach_enrollment(), the predicate behind every policy on
-- staff_llc_ach_enrollment (payroll tier on an active login, or an executive).
-- SECURITY INVOKER: it only calls that SECURITY DEFINER gate.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.can_edit_ach_bank_details()
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select public.can_manage_ach_enrollment();
$$;

comment on function public.can_edit_ach_bank_details() is
  'Who may edit staff_llc_ach_enrollment.account_last4 / bank_name through the audited savers. Today exactly can_manage_ach_enrollment(), the predicate behind the table''s own policies.';

revoke all on function public.can_edit_ach_bank_details() from public, anon;
grant execute on function public.can_edit_ach_bank_details() to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- The actor, and the audit row.
--
-- "Who" goes through public.effective_actor_uuid() — the CRM-wide rule since
-- 20261110013500 — which maps the platform owner's user id onto the Executive
-- Director seat and passes every other id through unchanged. That is also what
-- satisfies "never write the name Troy Johnson": the id is mapped BEFORE the
-- email and display name are resolved from it, so the row reads as the mapped
-- person end to end. "May they" keeps the real auth.uid(), via the gate.
--
-- An unresolvable actor falls back to the JWT email and then to 'System'; in
-- practice it cannot happen, because an anonymous caller is refused above.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.ach_bank_detail_audit(
  p_enrollment_id uuid,
  p_field         text,
  p_old           text,
  p_new           text,
  p_notes         text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_id    uuid  := public.effective_actor_uuid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_actor_email text;
  v_actor_name  text;
begin
  -- Resolved exactly as record_audit_event() / set_room_type() resolve them.
  if v_actor_id is not null then
    select up.email,
           coalesce(
             nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
             nullif(btrim(up.display_name), ''),
             'Unknown User (' || left(up.id::text, 8) || ')'
           )
      into v_actor_email, v_actor_name
      from public.user_profile up
     where up.id = v_actor_id;
  end if;
  v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
  v_actor_name  := coalesce(v_actor_name, v_claims ->> 'email', 'System');

  insert into public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    field_changes, ip_address, user_agent, notes
  ) values (
    now(), v_actor_id, v_actor_email, v_actor_name,
    case when v_actor_id is null then 'automation' else 'user' end,
    'mutation', 'update', 'staff_llc_ach_enrollment', p_enrollment_id::text, null,
    jsonb_build_object(p_field, jsonb_build_object('old', p_old, 'new', p_new)),
    nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    v_headers ->> 'user-agent',
    p_notes
  );
end;
$$;

comment on function public.ach_bank_detail_audit(uuid, text, text, text, text) is
  'Internal: writes ONE audit_log row for one changed column of one staff_llc_ach_enrollment row. SECURITY DEFINER because audit_log has no INSERT grant for authenticated. Actor via effective_actor_uuid(). No client grant - called only by save_ach_account_last4 / save_ach_bank_name.';

-- No client may call this directly: it writes an audit row and takes the old and
-- new values as arguments, so an untrusted caller could fabricate history.
revoke all on function public.ach_bank_detail_audit(uuid, text, text, text, text) from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- Account last 4 — the propagating save.
--
-- Updates EVERY enrollment row for the worker, at every company, including rows
-- that currently hold nothing (a row the payment-inference trigger created has a
-- NULL last 4 by design). One audit_log row per row actually changed; a row that
-- already holds this value is left alone and generates no audit noise.
--
-- p_dry_run DEFAULTS TO TRUE, the convention in this repo for anything that
-- writes money-adjacent data: a caller that forgets the argument reports what it
-- would do and changes nothing. The browser passes false explicitly.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.save_ach_account_last4(
  p_staff_id uuid,
  p_last4    text,
  p_dry_run  boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_last4   text := nullif(btrim(coalesce(p_last4, '')), '');
  v_worker  text;
  v_rows    jsonb;
  v_changed jsonb := '[]'::jsonb;
  r         record;
begin
  if auth.uid() is null or not public.can_edit_ach_bank_details() then
    raise exception 'Only the payroll seats can change a worker''s bank account details.'
      using errcode = '42501';
  end if;

  if p_staff_id is null then
    raise exception 'No worker was named.' using errcode = '22023';
  end if;

  -- Exactly four digits. Clearing the account number is NOT offered here: the
  -- field identifies the account every company pays into, and a blank save would
  -- wipe it at every company at once. A wrong value is corrected by typing the
  -- right one.
  if v_last4 is null or v_last4 !~ '^\d{4}$' then
    raise exception 'The account last 4 must be exactly four digits.' using errcode = '22023';
  end if;

  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker
    from public.staff s
   where s.id = p_staff_id;

  -- Lock the worker's rows in a stable order first, so two operators saving at
  -- once cannot interleave into a split account number, THEN read them.
  perform 1
     from public.staff_llc_ach_enrollment e
    where e.staff_id = p_staff_id
    order by e.llc_id
      for update;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'llc_id', e.llc_id, 'account_last4', e.account_last4
         ) order by e.llc_id), '[]'::jsonb)
    into v_rows
    from public.staff_llc_ach_enrollment e
   where e.staff_id = p_staff_id;

  if jsonb_array_length(v_rows) = 0 then
    raise exception 'This worker is not set up as an ACH payee at any company, so there is nothing to record an account number on.'
      using errcode = 'P0002';
  end if;

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'dry_run',        true,
      'staff_id',       p_staff_id,
      'worker',         v_worker,
      'new_last4',      v_last4,
      'company_count',  jsonb_array_length(v_rows),
      'rows',           v_rows,
      'would_change',   (select count(*) from jsonb_array_elements(v_rows) e
                          where (e ->> 'account_last4') is distinct from v_last4)
    );
  end if;

  for r in
    select e.id, e.llc_id, e.account_last4 as old_last4,
           coalesce(l.name, e.llc_id) as llc_name
      from public.staff_llc_ach_enrollment e
      left join public.llc l on l.llc_id = e.llc_id
     where e.staff_id = p_staff_id
       and e.account_last4 is distinct from v_last4
     order by e.llc_id
  loop
    -- ONLY this column. status / submitted_on / approved_on are never named, so
    -- trg_ach_enrollment_task_sync takes its early return.
    update public.staff_llc_ach_enrollment
       set account_last4 = v_last4
     where id = r.id;

    perform public.ach_bank_detail_audit(
      r.id, 'account_last4', r.old_last4, v_last4,
      'ACH payee account number, ' || coalesce(v_worker, 'unknown worker')
        || ' at ' || r.llc_name || ': ' || coalesce(r.old_last4, 'not recorded')
        || ' -> ' || v_last4
        || '. Applied to all ' || jsonb_array_length(v_rows)
        || ' company record(s) for this worker — one account per worker.'
    );

    v_changed := v_changed || jsonb_build_object(
      'enrollment_id', r.id, 'llc_id', r.llc_id, 'llc_name', r.llc_name,
      'old_last4', r.old_last4
    );
  end loop;

  return jsonb_build_object(
    'dry_run',       false,
    'staff_id',      p_staff_id,
    'worker',        v_worker,
    'new_last4',     v_last4,
    'company_count', jsonb_array_length(v_rows),
    'changed_count', jsonb_array_length(v_changed),
    'changed',       v_changed
  );
end;
$$;

comment on function public.save_ach_account_last4(uuid, text, boolean) is
  'Set a worker''s ACH account last 4 at EVERY company they are set up at (the standing rule: one account per worker). Exactly four digits; clearing is not offered. Writes one audit_log row per row changed. Never touches status / submitted_on / approved_on. p_dry_run defaults to true.';

revoke all on function public.save_ach_account_last4(uuid, text, boolean) from public, anon;
grant execute on function public.save_ach_account_last4(uuid, text, boolean) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- Bank name — also propagates (one account per worker).
--
-- Same shape as the last 4: every enrollment row the worker has is set, one
-- audit row per row changed. A blank CLEARS it everywhere (it is a label, not
-- an identifier, so a wrong entry must be undoable). p_dry_run defaults to true.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.save_ach_bank_name(
  p_staff_id  uuid,
  p_bank_name text,
  p_dry_run   boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_bank    text := nullif(btrim(coalesce(p_bank_name, '')), '');
  v_worker  text;
  v_rows    jsonb;
  v_changed jsonb := '[]'::jsonb;
  r         record;
begin
  if auth.uid() is null or not public.can_edit_ach_bank_details() then
    raise exception 'Only the payroll seats can change a worker''s bank account details.'
      using errcode = '42501';
  end if;

  if p_staff_id is null then
    raise exception 'No worker was named.' using errcode = '22023';
  end if;

  if length(v_bank) > 120 then
    raise exception 'That bank name is too long (120 characters maximum).' using errcode = '22023';
  end if;

  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker
    from public.staff s
   where s.id = p_staff_id;

  perform 1
     from public.staff_llc_ach_enrollment e
    where e.staff_id = p_staff_id
    order by e.llc_id
      for update;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'llc_id', e.llc_id, 'bank_name', e.bank_name
         ) order by e.llc_id), '[]'::jsonb)
    into v_rows
    from public.staff_llc_ach_enrollment e
   where e.staff_id = p_staff_id;

  if jsonb_array_length(v_rows) = 0 then
    raise exception 'This worker is not set up as an ACH payee at any company, so there is nothing to record a bank name on.'
      using errcode = 'P0002';
  end if;

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'dry_run',       true,
      'staff_id',      p_staff_id,
      'worker',        v_worker,
      'new_bank_name', v_bank,
      'company_count', jsonb_array_length(v_rows),
      'rows',          v_rows,
      'would_change',  (select count(*) from jsonb_array_elements(v_rows) e
                         where (e ->> 'bank_name') is distinct from v_bank)
    );
  end if;

  for r in
    select e.id, e.llc_id, e.bank_name as old_bank,
           coalesce(l.name, e.llc_id) as llc_name
      from public.staff_llc_ach_enrollment e
      left join public.llc l on l.llc_id = e.llc_id
     where e.staff_id = p_staff_id
       and e.bank_name is distinct from v_bank
     order by e.llc_id
  loop
    update public.staff_llc_ach_enrollment
       set bank_name = v_bank
     where id = r.id;

    perform public.ach_bank_detail_audit(
      r.id, 'bank_name', r.old_bank, v_bank,
      'ACH payee bank name, ' || coalesce(v_worker, 'unknown worker')
        || ' at ' || r.llc_name || ': ' || coalesce(r.old_bank, 'not recorded')
        || ' -> ' || coalesce(v_bank, 'cleared')
        || '. Applied to all ' || jsonb_array_length(v_rows)
        || ' company record(s) for this worker — one account per worker.'
    );

    v_changed := v_changed || jsonb_build_object(
      'enrollment_id', r.id, 'llc_id', r.llc_id, 'llc_name', r.llc_name,
      'old_bank_name', r.old_bank
    );
  end loop;

  return jsonb_build_object(
    'dry_run',       false,
    'staff_id',      p_staff_id,
    'worker',        v_worker,
    'new_bank_name', v_bank,
    'company_count', jsonb_array_length(v_rows),
    'changed_count', jsonb_array_length(v_changed),
    'changed',       v_changed
  );
end;
$$;

comment on function public.save_ach_bank_name(uuid, text, boolean) is
  'Set a worker''s ACH bank name at EVERY company they are set up at (one account per worker). A blank clears it everywhere. Writes one audit_log row per row changed. Never touches status / submitted_on / approved_on. p_dry_run defaults to true.';

revoke all on function public.save_ach_bank_name(uuid, text, boolean) from public, anon;
grant execute on function public.save_ach_bank_name(uuid, text, boolean) to authenticated;

notify pgrst, 'reload schema';

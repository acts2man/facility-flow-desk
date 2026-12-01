-- ROLLBACK for supabase/migrations/20261124142100_rls_close_batch_a_money_tables.sql.  Written as an emergency undo; not applied.
--
-- ONE STEP. Lives in supabase/rollbacks/, NOT supabase/migrations/, so a merge can never apply it. To use it in an
-- emergency: copy it to supabase/migrations/ under a version LATER than max(version) in the live ledger (CLAUDE.md 0A rules
-- 1 and 3), merge that, verify. Break-glass over MCP follows 0A rule 7.
--
-- RESTORES (the state read from live 2026-11-24, before the migration): row security OFF and no policy on the eleven tables;
-- `authenticated` holds TRUNCATE, REFERENCES and TRIGGER again; `anon` holds nothing (nothing is granted to it here);
-- (the two views are NOT changed by this rollback); tg_transport_ride_payout_guard() is SECURITY INVOKER again; the three
-- gate functions are gone. It does NOT touch any row, any other table, function, policy or cron job, so it cannot lose data.
-- The comment on can_use_cardholder_contacts(boolean) keeps its corrected text (a comment is documentation, not behaviour).
--
-- This restores the OPEN state, which is the problem the migration solves. Use it only if the migration breaks a screen that
-- cannot wait for a fix-forward.

do $undo$
declare t text; pol record;
begin
  foreach t in array array['bed_lease_payout_obligation','bed_lease_payout_payment','bed_lease_payout_rate','billing_exception',
                           'card_holder','intercompany_transfer','mastercare_remittance','mastercare_report_dispatch',
                           'pni_statement','pni_transaction','promise_to_pay'] loop
    for pol in select polname from pg_policy where polrelid = ('public.' || t)::regclass loop
      execute format('drop policy if exists %I on public.%I', pol.polname, t);
    end loop;
    execute format('alter table public.%I disable row level security', t);
    execute format('grant truncate, references, trigger on public.%I to authenticated', t);
  end loop;
end $undo$;

-- The two views are left as they are (security_invoker stays ON). Turning it off would hand these views' rows to any
-- signed-in login again, which is part of what the migration closed. See the owner decision list before changing it.
alter function public.tg_transport_ride_payout_guard() security invoker;

-- put back the original function body (no row-count check)

create or replace function public.pni_transaction_void_or_delete(p_txn_id uuid, p_action text, p_reason text default null::text, p_actor_email text default null::text)
 returns jsonb
 language plpgsql
as $function$
DECLARE
  v_txn pni_transaction%rowtype;
  v_touched_money boolean;
  v_on_sent_stmt  boolean;
  v_draft_stmts   uuid[];
BEGIN
  SELECT * INTO v_txn FROM pni_transaction WHERE id = p_txn_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pni_transaction not found');
  END IF;

  -- idempotent: already resolved
  IF v_txn.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', 'voided', 'txn_id', p_txn_id);
  END IF;
  IF v_txn.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'already', 'deleted', 'txn_id', p_txn_id);
  END IF;

  v_touched_money := (v_txn.check_group_id IS NOT NULL OR v_txn.bank_transaction_id IS NOT NULL);

  v_on_sent_stmt := EXISTS (
    SELECT 1 FROM pni_statement s
    WHERE s.sent_at IS NOT NULL
      AND p_txn_id::text = ANY (s.transaction_ids::text[])
  );

  SELECT COALESCE(array_agg(s.id), '{}') INTO v_draft_stmts
  FROM pni_statement s
  WHERE s.sent_at IS NULL
    AND p_txn_id::text = ANY (s.transaction_ids::text[]);

  IF p_action = 'delete' THEN
    IF v_touched_money OR v_on_sent_stmt THEN
      RETURN jsonb_build_object('ok', false, 'must_void', true,
        'error', 'This entry is reconciled or on a sent statement; it must be voided, not deleted.',
        'touched_money', v_touched_money, 'on_sent_statement', v_on_sent_stmt);
    END IF;
    UPDATE pni_transaction
      SET deleted_at = now(), deleted_by = p_actor_email, updated_at = now()
      WHERE id = p_txn_id;
    RETURN jsonb_build_object('ok', true, 'action', 'deleted', 'txn_id', p_txn_id,
      'affected_draft_statements', v_draft_stmts);

  ELSIF p_action = 'void' THEN
    UPDATE pni_transaction
      SET voided_at = now(), voided_by = p_actor_email, void_reason = p_reason, updated_at = now()
      WHERE id = p_txn_id;
    RETURN jsonb_build_object('ok', true, 'action', 'voided', 'txn_id', p_txn_id,
      'on_sent_statement', v_on_sent_stmt,
      'affected_draft_statements', v_draft_stmts);

  ELSE
    RETURN jsonb_build_object('ok', false,
      'error', 'invalid action: ' || COALESCE(p_action,'null') || ' (expected void or delete)');
  END IF;
END;
$function$;
-- Signed-in users and the server only. NEVER public or anon: a signed-out caller must not be able to void or delete a PNI entry.
revoke all on function public.pni_transaction_void_or_delete(uuid, text, text, text) from public, anon;
grant execute on function public.pni_transaction_void_or_delete(uuid, text, text, text) to authenticated, service_role;

drop function if exists public.can_read_resident_billing_tables();
drop function if exists public.can_use_bed_lease_payouts();
drop function if exists public.can_use_billing_money_tables();

do $check$
declare t text;
begin
  foreach t in array array['bed_lease_payout_obligation','bed_lease_payout_payment','bed_lease_payout_rate','billing_exception',
                           'card_holder','intercompany_transfer','mastercare_remittance','mastercare_report_dispatch',
                           'pni_statement','pni_transaction','promise_to_pay'] loop
    if (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'rollback: RLS is still on for %', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception 'rollback: a policy remains on %', t;
    end if;
    if not has_table_privilege('authenticated', 'public.' || t, 'truncate') then
      raise exception 'rollback: % did not get its privileges back', t;
    end if;
  end loop;
  if to_regprocedure('public.can_use_billing_money_tables()') is not null
     or to_regprocedure('public.can_read_resident_billing_tables()') is not null
     or to_regprocedure('public.can_use_bed_lease_payouts()') is not null then
    raise exception 'rollback: a gate function still exists';
  end if;
  if has_function_privilege('anon', 'public.pni_transaction_void_or_delete(uuid, text, text, text)', 'execute') then
    raise exception 'rollback: anon can execute pni_transaction_void_or_delete';
  end if;
  if (select prosecdef from pg_proc where oid = 'public.tg_transport_ride_payout_guard()'::regprocedure) then
    raise exception 'rollback: the ride guard is still security definer';
  end if;
end $check$;

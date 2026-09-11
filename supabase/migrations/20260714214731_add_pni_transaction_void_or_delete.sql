-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.pni_transaction_void_or_delete(
  p_txn_id uuid,
  p_action text,
  p_reason text DEFAULT NULL,
  p_actor_email text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
AS $function$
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

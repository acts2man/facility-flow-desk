-- auto_code_transactions(): honor vendor_rule.split_by_census.
--
-- THE PROBLEM: auto_code_transactions() matches a bank_transaction to a
-- vendor_rule, then always writes a single facility_id/category_id directly
-- onto the bank_transaction row. vendor_rule.split_by_census exists and is
-- populated true on several active rules, but nothing reads it — a matched
-- transaction that should be split proportionally across facilities by
-- census instead gets coded whole to one facility (or none).
--
-- FIX: when the matched rule has split_by_census = true, delegate to
-- split_transaction_by_census(t.id, v_cat, NULL) instead of writing
-- facility_id/category_id directly. That function already inserts the
-- transaction_allocation rows and sets bank_transaction.status = 'coded',
-- so this branch must not duplicate that status update. p_dry_run is still
-- respected: in a dry run we record what would happen without calling the
-- (writing) split function.
--
-- Matching logic, ordering, and the non-split branch are unchanged.
--
-- DRY-RUN FIRST: after this migration deploys, run
-- SELECT auto_code_transactions(NULL, true) manually to verify results
-- before ever calling it with p_dry_run := false.

CREATE OR REPLACE FUNCTION public.auto_code_transactions(p_import_batch_id text DEFAULT NULL::text, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  t bank_transaction%rowtype;
  r vendor_rule%rowtype;
  v_cat uuid; v_fac uuid; v_vendor_name text;
  v_coded int := 0; v_skipped int := 0;
  v_results jsonb := '[]'::jsonb;
begin
  for t in
    select * from bank_transaction bt
    where bt.direction = 'debit' and bt.status = 'pending_coding'
      and (p_import_batch_id is null or bt.import_batch_id = p_import_batch_id)
  loop
    select vr.* into r
    from vendor_rule vr
    where vr.active
      and (vr.llc_id is null or vr.llc_id = t.llc_id)
      and t.description ilike
          case vr.match_type when 'contains' then '%'||vr.match_pattern||'%' else vr.match_pattern end
    order by vr.priority asc, vr.created_at asc
    limit 1;

    if not found then v_skipped := v_skipped + 1; continue; end if;

    v_cat := r.category_id;
    if v_cat is null and r.vendor_id is not null then
      select default_expense_category_id into v_cat from vendor where id = r.vendor_id;
    end if;
    if v_cat is null then v_skipped := v_skipped + 1; continue; end if;

    if r.vendor_id is not null then select name into v_vendor_name from vendor where id = r.vendor_id;
    else v_vendor_name := null; end if;

    if r.split_by_census then
      if not p_dry_run then
        perform public.split_transaction_by_census(t.id, v_cat, NULL);
      end if;

      v_coded := v_coded + 1;
      v_results := v_results || jsonb_build_object(
        'bank_transaction_id', t.id, 'description', t.description,
        'rule_id', r.id, 'vendor', v_vendor_name, 'category_id', v_cat,
        'split_by_census', true);
    else
      v_fac := coalesce(r.facility_id, (select default_facility_id from vendor where id = r.vendor_id), t.facility_id);

      if not p_dry_run then
        update bank_transaction set
          payee_vendor_id = coalesce(r.vendor_id, payee_vendor_id),
          vendor_name     = coalesce(v_vendor_name, vendor_name),
          category_id     = v_cat,
          facility_id     = v_fac,
          status          = 'coded'
        where id = t.id;
      end if;

      v_coded := v_coded + 1;
      v_results := v_results || jsonb_build_object(
        'bank_transaction_id', t.id, 'description', t.description,
        'rule_id', r.id, 'vendor', v_vendor_name, 'category_id', v_cat);
    end if;
  end loop;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,
    'coded', v_coded, 'left_for_manual', v_skipped, 'results', v_results);
end; $function$

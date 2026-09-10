-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
DO $patch$
DECLARE
  r        record;
  v_oid    oid;
  v_def    text;
  v_new    text;
  v_n_old  int;
  v_n_new  int;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES

      ('get_period_payout_preview',
       'p_start date, p_end date',
       E'    select l.id lid, l.staff_id lsid, l.llc_id lllc, l.installment_amount amt\n' ||
       E'    from staff_loan l\n' ||
       E'    where l.status=''active''\n' ||
       '      and not exists (select 1 from staff_loan_installment i',
       E'    select l.id lid, l.staff_id lsid, l.llc_id lllc,\n' ||
       E'           least(l.installment_amount, l.balance_remaining) amt\n' ||
       E'    from staff_loan l\n' ||
       E'    where l.status=''active''\n' ||
       E'      and l.balance_remaining > 0\n' ||
       E'      and (l.first_period_start is null or l.first_period_start <= s)\n' ||
       '      and not exists (select 1 from staff_loan_installment i',
       1),

      ('get_period_loan_attachment',
       'p_start date, p_end date',
       'from get_period_payout_preview(p_start, p_end) v)',
       'from get_period_payout_preview(p_start, p_end) v where not v.supplemental)',
       1),

      ('get_period_loan_attachment',
       'p_start date, p_end date',
       E'    select l.id, l.staff_id, l.llc_id, l.installment_amount from staff_loan l\n' ||
       E'    where l.status = ''active''\n' ||
       '      and not exists',
       E'    select l.id, l.staff_id, l.llc_id,\n' ||
       E'           least(l.installment_amount, l.balance_remaining) as installment_amount\n' ||
       E'      from staff_loan l\n' ||
       E'    where l.status = ''active''\n' ||
       E'      and l.balance_remaining > 0\n' ||
       E'      and (l.first_period_start is null or l.first_period_start <= p_start)\n' ||
       '      and not exists',
       1),

      ('payout_run_close',
       'p_batch_id uuid',
       E'    insert into staff_loan_installment (loan_id, staff_id, period_start, period_end, amount, notes)\n' ||
       '    select rec.loan_id, rec.staff_id, b.period_start, b.period_end, rec.amount,',
       E'    insert into staff_loan_installment (loan_id, staff_id, period_start, period_end, amount, batch_id, notes)\n' ||
       '    select rec.loan_id, rec.staff_id, b.period_start, b.period_end, rec.amount, p_batch_id,',
       1),

      ('payout_run_close',
       'p_batch_id uuid',
       'balance_remaining = greatest(l.balance_remaining - rec.amount, 0),',
       'balance_remaining = l.balance_remaining - rec.amount,',
       1),

      ('void_contractor_payment',
       'p_payment_id uuid, p_reason text, p_dry_run boolean',
       'status = CASE WHEN status = ''paid_off'' THEN ''active'' ELSE status END,',
       'status = CASE WHEN status = ''paid'' AND balance_remaining + v_inst_amount > 0 THEN ''active'' ELSE status END,',
       1)

    ) AS t(proname, args, needle, replacement, expected)
  LOOP
    SELECT p.oid INTO v_oid
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = r.proname
       AND pg_get_function_identity_arguments(p.oid) = r.args;

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'public.%(%) does not exist - refusing to patch a function that is not there',
        r.proname, r.args;
    END IF;

    v_def := pg_get_functiondef(v_oid);

    v_n_old := (length(v_def) - length(replace(v_def, r.needle, ''))) / length(r.needle);
    v_n_new := (length(v_def) - length(replace(v_def, r.replacement, ''))) / length(r.replacement);

    IF v_n_old = 0 AND v_n_new = r.expected THEN
      RAISE NOTICE '% is already patched - left alone', r.proname;
      CONTINUE;
    END IF;

    IF v_n_old <> r.expected THEN
      RAISE EXCEPTION
        'Refusing to patch public.%: expected % occurrence(s) of the old expression, found %. The live function is not what this migration was written against - look before rewriting it.',
        r.proname, r.expected, v_n_old;
    END IF;

    v_new := replace(v_def, r.needle, r.replacement);

    IF (length(v_new) - length(replace(v_new, r.needle, ''))) / length(r.needle) <> 0 THEN
      RAISE EXCEPTION 'Patch of public.% left the old expression behind', r.proname;
    END IF;
    IF (length(v_new) - length(replace(v_new, r.replacement, ''))) / length(r.replacement) <> r.expected THEN
      RAISE EXCEPTION 'Patch of public.% did not produce % replacement(s)', r.proname, r.expected;
    END IF;
    IF length(v_new) <> length(v_def)
                        + r.expected * (length(r.replacement) - length(r.needle)) THEN
      RAISE EXCEPTION 'Patch of public.% changed the definition length unexpectedly', r.proname;
    END IF;

    EXECUTE v_new;
    RAISE NOTICE 'Patched public.% - % occurrence(s) replaced', r.proname, r.expected;
  END LOOP;
END
$patch$;

DO $verify$
DECLARE d text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO d
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_period_payout_preview'
     AND pg_get_function_identity_arguments(p.oid) = 'p_start date, p_end date';

  IF d NOT LIKE '%supplemental boolean, supplemental_note text, adjustment_lines jsonb%' THEN
    RAISE EXCEPTION 'get_period_payout_preview lost its supplemental columns';
  END IF;
  IF d NOT LIKE '%supp_src as (%' OR d NOT LIKE '%union all%' THEN
    RAISE EXCEPTION 'get_period_payout_preview lost its supplemental branch';
  END IF;
  IF d NOT LIKE '%order by 2, 4, 18;%' THEN
    RAISE EXCEPTION 'get_period_payout_preview lost its ORDER BY';
  END IF;
  IF d NOT LIKE '%least(l.installment_amount, l.balance_remaining)%' THEN
    RAISE EXCEPTION 'get_period_payout_preview did not take the loan cap';
  END IF;
  RAISE NOTICE 'get_period_payout_preview: supplemental columns, branch and ORDER BY all intact';
END
$verify$;

NOTIFY pgrst, 'reload schema';

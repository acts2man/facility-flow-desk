-- The resident note written for an approval request printed the raw category word for a reimbursement.
-- Body below is the live public.approval_note_body(task) (md5 of prosrc 6db5a5536c53d860e476c48e51d06fe2 on 2026-12-31)
-- plus ONE added label line: when 'reimbursement' then 'Reimbursement'. Nothing else changes.
create or replace function public.approval_note_body(t task)
 returns text
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  SELECT concat_ws(E'\n',
    'Approval request: ' || coalesce(nullif(trim(t.title), ''), '(untitled)'),
    'Category: ' || CASE t.approval_category
        WHEN 'payment_plan'     THEN 'Payment plan'
        WHEN 'write_off'        THEN 'Write-off'
        WHEN 'fee_waiver'       THEN 'Fee waiver'
        WHEN 'refund'           THEN 'Refund'
        WHEN 'ap_disbursement'  THEN 'AP disbursement'
        WHEN 'rate_exception'   THEN 'Rate exception'
        WHEN 'subscription'     THEN 'Subscription / membership'
        WHEN 'software'         THEN 'Software / license'
        WHEN 'equipment'        THEN 'Equipment / furniture'
        WHEN 'supplies'         THEN 'Supplies / bulk order'
        WHEN 'vendor_contract'  THEN 'New vendor or contract'
        WHEN 'repair'           THEN 'Repair / maintenance'
        WHEN 'marketing'        THEN 'Marketing / advertising'
        WHEN 'travel'           THEN 'Travel'
        WHEN 'hiring'           THEN 'Hiring / new contractor'
        WHEN 'contractor_rate'  THEN 'Contractor pay rate change'
        WHEN 'bonus'            THEN 'Bonus / incentive pay'
        WHEN 'policy_exception' THEN 'Policy exception'
        WHEN 'other'            THEN 'Other'
        WHEN 'reimbursement'    THEN 'Reimbursement'
        ELSE coalesce(t.approval_category, '—')
      END,
    'Amount: ' || CASE
        WHEN t.approval_amount IS NULL THEN '—'
        ELSE trim(to_char(t.approval_amount, 'FM$999,999,999,990.00'))
          || CASE t.approval_recurrence
               WHEN 'monthly'   THEN ' / month'
               WHEN 'quarterly' THEN ' / quarter'
               WHEN 'annual'    THEN ' / year'
               ELSE ''
             END
      END,
    'Done when: ' || coalesce(nullif(trim(t.acceptance_criteria), ''), '—'),
    -- Details only when they add something (some requests repeat "Done when").
    CASE WHEN nullif(trim(t.description), '') IS NOT NULL
              AND trim(t.description) IS DISTINCT FROM trim(t.acceptance_criteria)
         THEN 'Details: ' || trim(t.description) END,
    'Requested by: ' || coalesce(public.approval_note_user_name(coalesce(t.assigned_by, t.assigned_to)), '—'),
    'Due: ' || coalesce(to_char(t.due_date, 'Mon FMDD, YYYY'), '—')
  );
$function$;

revoke all on function public.approval_note_body(public.task) from public, anon, authenticated;

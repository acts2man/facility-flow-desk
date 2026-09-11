-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function match_mastercare_remittance()
returns table (matched int, review int, unmatched int)
language plpgsql security definer as $$
declare v_matched int; v_review int; v_unmatched int;
begin
  -- Reset everything a human has not already ruled on.
  update mastercare_remittance
    set matched_invoice_id=null, match_status='unmatched', match_confidence=null,
        match_notes=null, resident_hint=null, month_hint=null
    where match_status <> 'manual';

  -- Parse "<Initial> <Surname...> <Month><optional #>".
  update mastercare_remittance r
    set month_hint = lower((regexp_match(r.invoice_label,'(Jan|Feb|Mar|Apr|May|Jun|June|Jul|July|Aug|Sep|Oct|Nov|Dec)','i'))[1]),
        resident_hint = lower(trim(
          regexp_replace(
            regexp_replace(r.invoice_label, '^[A-Za-z]\s+', ''),
            '\s+(Jan|Feb|Mar|Apr|May|Jun|June|Jul|July|Aug|Sep|Oct|Nov|Dec).*$','','i')
        ))
    where match_status <> 'manual';

  -- PASS 0 — ALREADY RECORDED.
  -- If a payment already carries this confirmation number, the money is in and
  -- applied. Close the line instead of sending a human to re-decide it.
  -- This is what left 14 lines sitting in Review for four weeks.
  update mastercare_remittance r
    set matched_invoice_id = p.invoice_id,
        match_status       = 'auto',
        match_confidence   = 'already_recorded',
        match_notes        = 'Payment already recorded (conf '||r.confirmation_no||')'
    from accounting_payment p
    where r.match_status <> 'manual'
      and r.confirmation_no is not null
      and length(trim(r.confirmation_no)) >= 5
      and coalesce(p.is_soft_deleted,false) = false
      and p.notes like '%'||r.confirmation_no||'%';

  -- PASS 1 — OPEN INVOICE MATCH.
  -- Surname must match as a WHOLE TOKEN. The old rule used LIKE '%hint%',
  -- so 'ng' matched inside 'Ginnings' and put Hip Ng's money on Kenneth
  -- Ginnings' invoices.
  -- Half-month aware: two lines for the same resident/month/amount are paired
  -- against two invoices in period_start order rather than colliding on the first.
  with remit as (
    select r.id as remit_id, r.resident_hint, r.month_hint, r.amount,
           row_number() over (partition by r.resident_hint, r.month_hint, r.amount
                              order by r.confirmation_no, r.id) as remit_rank
    from mastercare_remittance r
    where r.match_status = 'unmatched'
      and r.resident_hint is not null and r.month_hint is not null
      and length(r.resident_hint) >= 3
  ),
  cand as (
    select rm.remit_id, ai.id as invoice_id, rm.remit_rank,
           row_number() over (partition by rm.resident_hint, rm.month_hint, rm.amount, rm.remit_rank
                              order by ai.period_start, ai.number) as inv_rank,
           count(*) over (partition by rm.remit_id) as n_cand
    from remit rm
    join accounting_invoice ai
      on ai.total = rm.amount and ai.balance > 0
     and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
    join resident res on res.id = ai.resident_id
     and (
       lower(res.last_name) = rm.resident_hint
       or lower(res.last_name) ~ ('(^|[^a-z])'||rm.resident_hint||'([^a-z]|$)')
       or rm.resident_hint    ~ ('(^|[^a-z])'||lower(res.last_name)||'([^a-z]|$)')
     )
     and lower(left(to_char(ai.period_start,'mon'),3)) = left(rm.month_hint,3)
  )
  update mastercare_remittance r
    set matched_invoice_id = c.invoice_id,
        match_status     = case when c.n_cand = 1 then 'auto' else 'review' end,
        match_confidence = case when c.n_cand = 1 then 'high' else 'medium' end,
        match_notes      = case when c.n_cand > 1 then c.n_cand||' candidates' end
    from cand c
    where c.remit_id = r.id and c.inv_rank = c.remit_rank;

  select count(*) filter (where match_status='auto'),
         count(*) filter (where match_status='review'),
         count(*) filter (where match_status='unmatched')
    into v_matched, v_review, v_unmatched from mastercare_remittance;
  return query select v_matched, v_review, v_unmatched;
end $$;

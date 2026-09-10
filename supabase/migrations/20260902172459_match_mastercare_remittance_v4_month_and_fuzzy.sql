-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Surname normalisation for comparison only. Never written anywhere.
-- Handles the real variants MasterCare sends: O'Conner/OConner (apostrophe),
-- MacArthur/McArthur (Mac vs Mc), Lindblom/Lindbloom, Gardner/Gargner.
create or replace function mc_norm_surname(p text)
returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(lower(coalesce(p,'')), '[^a-z]', '', 'g'),
           '^mac', 'mc');
$$;

create or replace function match_mastercare_remittance()
returns table (matched int, review int, unmatched int)
language plpgsql security definer as $$
declare v_matched int; v_review int; v_unmatched int;
begin
  update mastercare_remittance
    set matched_invoice_id=null, match_status='unmatched', match_confidence=null,
        match_notes=null, resident_hint=null, month_hint=null
    where match_status <> 'manual';

  -- THE MONTH IS THE LAST TOKEN, not the first month-like substring anywhere.
  -- The old pattern scanned the whole label, so "A MARshall Apr" parsed as
  -- March, "G MARcyes June" as March, "J MARks Jul" as March. Eight of the
  -- twenty-three unmatched lines failed on that alone: the surname ate the
  -- month. Anchoring to the end of the string fixes every one of them.
  update mastercare_remittance r
    set month_hint = lower((regexp_match(r.invoice_label,
          '(?:^|\s)(Jan|Feb|Mar|Apr|May|Jun|June|Jul|July|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\d*\s*$','i'))[1]),
        resident_hint = lower(trim(
          regexp_replace(
            regexp_replace(r.invoice_label, '^[A-Za-z]\s+', ''),
            '\s+(Jan|Feb|Mar|Apr|May|Jun|June|Jul|July|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\d*\s*$','','i')
        ))
    where match_status <> 'manual';

  -- PASS 0a — the confirmation number is already on a recorded payment.
  update mastercare_remittance r
    set matched_invoice_id = p.invoice_id, match_status='auto',
        match_confidence='already_recorded',
        match_notes='Payment already recorded (conf '||r.confirmation_no||')'
    from accounting_payment p
    where r.match_status <> 'manual' and r.confirmation_no is not null
      and length(trim(r.confirmation_no)) >= 5
      and coalesce(p.is_soft_deleted,false)=false
      and p.notes like '%'||r.confirmation_no||'%';

  -- PASS 0b — settled invoices, so a re-run does not lose what it matched last
  -- time. PASS 1 — still-open invoices.
  -- Surname matches on the NORMALISED form, or as a whole token, or within a
  -- Levenshtein distance of 1. Distance 1 is safe ONLY because amount and month
  -- must already agree; on its own it would confuse Marks and Marsh.
  for v_matched in 1..2 loop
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
      select rm.remit_id, ai.id as invoice_id, rm.remit_rank, ai.status as inv_status,
             row_number() over (partition by rm.resident_hint, rm.month_hint, rm.amount, rm.remit_rank
                                order by (ai.total = rm.amount) desc, ai.period_start, ai.number) as inv_rank,
             count(*) over (partition by rm.remit_id) as n_cand,
             (ai.total = rm.amount) as exact_amount,
             (mc_norm_surname(res.last_name) = mc_norm_surname(rm.resident_hint)) as exact_name
      from remit rm
      join accounting_invoice ai
        on abs(ai.total - rm.amount) <= 0.05
       and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null
       and ((v_matched = 1 and ai.status = 'paid') or (v_matched = 2 and ai.balance > 0))
      join resident res on res.id = ai.resident_id
       and (
         mc_norm_surname(res.last_name) = mc_norm_surname(rm.resident_hint)
         or lower(res.last_name) ~ ('(^|[^a-z])'||rm.resident_hint||'([^a-z]|$)')
         or levenshtein(mc_norm_surname(res.last_name), mc_norm_surname(rm.resident_hint)) <= 1
       )
       and lower(left(to_char(ai.period_start,'mon'),3)) = left(rm.month_hint,3)
    )
    update mastercare_remittance r
      set matched_invoice_id = c.invoice_id,
          match_status = case
            when c.inv_status = 'paid' then 'auto'
            when c.n_cand = 1 then 'auto' else 'review' end,
          match_confidence = case
            when c.inv_status = 'paid' then 'already_recorded'
            when c.n_cand = 1 and c.exact_name then 'high' else 'medium' end,
          match_notes = coalesce(
            case when c.inv_status = 'paid' then 'Invoice already settled'
                 when c.n_cand > 1 then c.n_cand||' candidates' end, '')
            || case when not c.exact_amount then ' (amount differs by pennies)' else '' end
            || case when not c.exact_name then ' (surname spelled differently by MasterCare)' else '' end
      from cand c
      where c.remit_id = r.id and c.inv_rank = c.remit_rank;
  end loop;

  select count(*) filter (where match_status='auto'),
         count(*) filter (where match_status='review'),
         count(*) filter (where match_status='unmatched')
    into v_matched, v_review, v_unmatched from mastercare_remittance;
  return query select v_matched, v_review, v_unmatched;
end $$;

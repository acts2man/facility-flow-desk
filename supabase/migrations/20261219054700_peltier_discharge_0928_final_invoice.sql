-- R.P. (LLC-0002, home #31, MasterCare Long-Term): real discharge date is 2026-09-28, not 2026-09-30.
-- Approved by Leadership 2026-12-18 as a one-resident exception to the rule that editing a discharge date never
-- changes billing (initials only in the public repo).
--
-- (1) The discharge date moves to 2026-09-28 everywhere it is stored:
--       resident.discharge_date                        2026-09-30 -> 2026-09-28
--       resident_stay (stay 1)                         discharge_date NULL -> 2026-09-28, is_current true -> false
--                                                      (the stay was never closed; the CHECK needs is_current false)
--       assignment end_date                            2026-09-30 -> 2026-09-28
--       billing_profile end_date (both profiles)       2026-09-30 -> 2026-09-28 (both already inactive)
--       resident_hold_event hold_end                   2026-09-30 23:59:59 -> 2026-09-28 23:59:59 (PT)
--     resident.status stays 'discharged', so the discharge triggers (billing review task, bed-lease payouts) do not fire.
--
-- (2) The final MasterCare invoice LLC0002-INV-2026-0041 is billed through the discharge day (arrears, program payer):
--       period 2026-09-01..2026-09-30, 30 days x 177.2847 = 5,318.54, paid 4,963.97, balance 354.57 (open)
--    -> period 2026-09-01..2026-09-28, 28 days x 177.2847 = 4,963.97, paid 4,963.97, balance 0.00 (paid)
--    4,963.97 is exactly what MasterCare deposited on 11/24/26 (the same rate prorated to 28 days), so the open
--    354.57 goes away because the charge is smaller, not because a payment is added. One line item, edited in place.
--    The resident's-portion invoice for September (private pay, billed in advance, paid) is NOT changed.
--
-- Nothing is deleted. No payment row changes. Audit rows: billing_audit_log performed_by 'System'.
-- Every row is checked against the values read on live 2026-12-19 first; any mismatch rolls back the whole block with
-- a WARNING (never fails the deploy; re-running after success writes nothing).

do $peltier$
declare
  c_res   constant uuid := 'a6dd9a73-30c7-4638-8d23-e204ebf2d6f9';
  c_stay  constant uuid := 'e9b34f71-9f70-4065-aa54-a663eeecd033';
  c_asg   constant uuid := 'ba56343a-cfaa-404b-81c3-ccb63b726deb';
  c_bp_mc constant uuid := '017d37cc-3a36-42b2-b5c7-acd879e15f1c';
  c_bp_pp constant uuid := '0a18fa80-2665-4a33-9da5-459b87043565';
  c_hold  constant uuid := '46387ab5-23dd-49a2-ab01-a5388640cb7a';
  c_inv   constant uuid := 'ac101f4d-cbef-494f-98b6-c1dbcb4c276b';
  c_line  constant uuid := 'c06d26ef-f9d7-452b-82e5-7172fcb0f76a';
  c_mclt  constant uuid := '70391de7-21d5-4c81-b4b4-7f87b6a7b02b';
  c_old   constant date := '2026-09-30';
  c_new   constant date := '2026-09-28';
  c_note  constant text := 'approved by Leadership 2026-12-18';
  v_today text := to_char((now() at time zone 'America/Los_Angeles')::date, 'YYYY-MM-DD');
  r record; v_paid numeric; v_n int;
begin
  -- Already done? Then nothing to do.
  if (select discharge_date from resident where id = c_res) = c_new
     and (select period_end from accounting_invoice where id = c_inv) = c_new then
    raise notice 'R.P. discharge 2026-09-28 already applied; nothing written';
    return;
  end if;

  -- ── Guards: every row exactly as read on live ──
  select * into r from resident where id = c_res for update;
  if not found then raise exception 'ABORT row missing'; end if;
  if r.id is null or r.status is distinct from 'discharged' or r.discharge_date is distinct from c_old or r.llc_id is distinct from 'LLC-0002'
     or coalesce(r.is_soft_deleted,false) then
    raise exception 'ABORT resident not as expected'; end if;

  select * into r from resident_stay where id = c_stay for update;
  if not found then raise exception 'ABORT row missing'; end if;
  if r.resident_id is distinct from c_res or r.discharge_date is not null or r.is_current is not true then
    raise exception 'ABORT stay not as expected'; end if;
  if (select count(*) from resident_stay where resident_id = c_res) is distinct from 1 then
    raise exception 'ABORT expected exactly one stay'; end if;

  select * into r from assignment where id = c_asg for update;
  if not found then raise exception 'ABORT row missing'; end if;
  if r.resident_id is distinct from c_res or r.end_date is distinct from c_old or r.status is distinct from 'completed' then
    raise exception 'ABORT assignment not as expected'; end if;
  if (select count(*) from assignment where resident_id = c_res) is distinct from 1 then
    raise exception 'ABORT expected exactly one assignment'; end if;

  select count(*) into v_n from billing_profile
   where resident_id = c_res and id in (c_bp_mc, c_bp_pp) and end_date = c_old
     and status = 'inactive' and billing_active = false;
  if v_n is distinct from 2 or (select count(*) from billing_profile where resident_id = c_res) is distinct from 2 then
    raise exception 'ABORT billing profiles not as expected'; end if;

  select * into r from resident_hold_event where id = c_hold for update;
  if not found then raise exception 'ABORT row missing'; end if;
  if r.resident_id is distinct from c_res or r.status is distinct from 'closed'
     or r.hold_end is distinct from '2026-09-30 23:59:59-07'::timestamptz then
    raise exception 'ABORT hold not as expected'; end if;

  select * into r from accounting_invoice where id = c_inv for update;
  if not found then raise exception 'ABORT row missing'; end if;
  if r.number is distinct from 'LLC0002-INV-2026-0041' or r.resident_id is distinct from c_res or r.payer_alias_id is distinct from c_mclt
     or r.llc_id is distinct from 'LLC-0002' or r.period_start is distinct from '2026-09-01' or r.period_end is distinct from c_old
     or r.total is distinct from 5318.54 or r.subtotal is distinct from 5318.54 or coalesce(r.tax,0) is distinct from 0
     or r.amount_paid is distinct from 4963.97 or r.balance is distinct from 354.57 or r.status is distinct from 'open'
     or coalesce(r.credits_applied,0) is distinct from 0 or coalesce(r.write_offs_applied,0) is distinct from 0
     or coalesce(r.is_soft_deleted,false) or r.voided_at is not null then
    raise exception 'ABORT invoice not as expected'; end if;

  if (select count(*) from invoice_line_item where invoice_id = c_inv) is distinct from 1 then
    raise exception 'ABORT expected exactly one line item'; end if;
  select * into r from invoice_line_item where id = c_line for update;
  if not found then raise exception 'ABORT row missing'; end if;
  if r.invoice_id is distinct from c_inv or r.quantity is distinct from 30 or r.amount is distinct from 5318.54
     or r.period_start is distinct from '2026-09-01' or r.period_end is distinct from c_old then
    raise exception 'ABORT line item not as expected'; end if;

  select coalesce(sum(amount),0) into v_paid from accounting_payment
   where invoice_id = c_inv and not coalesce(is_soft_deleted,false)
     and coalesce(status,'completed') is distinct from 'reversed' and coalesce(payment_kind,'care') = 'care';
  if v_paid is distinct from 4963.97 then raise exception 'ABORT live payments total %', v_paid; end if;

  -- ── (1) Discharge date ──
  perform set_config('app.suppress_discharge_task', 'on', true);

  update resident set discharge_date = c_new where id = c_res;

  update resident_stay
     set discharge_date = c_new, is_current = false,
         discharge_reason = coalesce(discharge_reason, 'Discharged 2026-09-28 (left the home 9/28/26; MasterCare ended services)'),
         notes = coalesce(notes||E'\n','')||'[Closed by system on '||v_today||': discharge 2026-09-28 ('||c_note||')]'
   where id = c_stay;

  update assignment set end_date = c_new where id = c_asg;

  update billing_profile set end_date = c_new where id in (c_bp_mc, c_bp_pp);

  update resident_hold_event
     set hold_end = '2026-09-28 23:59:59-07'::timestamptz,
         return_notes = coalesce(return_notes||E'\n','')||'Discharge date corrected to 2026-09-28 by system on '||v_today||' ('||c_note||')'
   where id = c_hold;

  -- ── (2) Final MasterCare invoice through 2026-09-28 ──
  update invoice_line_item
     set quantity = 28, amount = 4963.97, period_end = c_new,
         description = '2026-09-01–2026-09-28 | Abundant Peace | 28d'
   where id = c_line;

  update accounting_invoice
     set period_end = c_new, subtotal = 4963.97, total = 4963.97,
         balance = round(4963.97 - v_paid, 2), status = 'paid',
         notes = 'Auto-generated monthly invoice — MasterCare Long-Term | 2026-09-01 to 2026-09-28 | 28d',
         correction_note = coalesce(correction_note||' | ','')
           ||'Discharge corrected 2026-09-30 -> 2026-09-28 by system on '||v_today
           ||': period 09/01-09/30 (30d, 5,318.54) -> 09/01-09/28 (28d, 4,963.97) ('||c_note||')'
   where id = c_inv;

  -- ── Audit ──
  insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
  values
    (c_res::text, 'Resident', c_res::text, 'discharge_date_corrected',
     'discharge_date 2026-09-30 -> 2026-09-28; stay closed 2026-09-28; assignment, both billing profiles and hold end 2026-09-30 -> 2026-09-28',
     'System', now(), 'Real discharge date was 2026-09-28 ('||c_note||').'),
    (c_res::text, 'Invoice', c_inv::text, 'final_invoice_corrected',
     'period_end 2026-09-30 -> 2026-09-28; quantity 30 -> 28; total 5318.54 -> 4963.97; balance 354.57 -> 0.00; status open -> paid',
     'System', now(), 'LLC0002-INV-2026-0041 billed through the discharge day 2026-09-28; equals the MasterCare deposit of 11/24/26 ('||c_note||').');

  -- Re-total any open collection case for this resident/payer (both are closed today; kept for safety).
  update collection_case cc
     set balance_due = greatest((select coalesce(sum(ai.balance),0) from accounting_invoice ai
                                  where ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
                                    and ai.status not in ('paid','void') and not coalesce(ai.is_soft_deleted,false)
                                    and ai.voided_at is null),0),
         last_activity_at = now()
   where cc.resident_id = c_res and cc.payer_alias_id = c_mclt and cc.status <> 'closed';

  -- ── Post-checks ──
  if (select discharge_date from resident where id = c_res) <> c_new
     or (select end_date from assignment where id = c_asg) <> c_new
     or (select count(*) from billing_profile where resident_id = c_res and end_date = c_new) <> 2
     or not exists (select 1 from resident_stay where id = c_stay and not is_current and discharge_date = c_new)
     or not exists (select 1 from resident_hold_event where id = c_hold and hold_end = '2026-09-28 23:59:59-07'::timestamptz) then
    raise exception 'ABORT post-check: dates'; end if;
  select * into r from accounting_invoice where id = c_inv;
  if r.total <> 4963.97 or r.balance <> 0 or r.status <> 'paid' or r.period_end <> c_new or r.amount_paid <> 4963.97 then
    raise exception 'ABORT post-check: invoice'; end if;
  if (select sum(amount) from invoice_line_item where invoice_id = c_inv) <> r.total then
    raise exception 'ABORT post-check: lines do not sum to total'; end if;

  if coalesce(current_setting('app.peltier_fix_dry_run', true),'') = 'on' then
    raise exception 'DRY RUN (rolled back): invoice total %, balance %', r.total, r.balance; end if;
  raise notice 'R.P. discharge moved to 2026-09-28; final invoice 4,963.97 paid';
exception when others then
  raise warning 'R.P. discharge/final-invoice correction skipped, nothing written: %', sqlerrm;
end $peltier$;

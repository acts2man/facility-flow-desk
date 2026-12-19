-- Post 23 MasterCare Long-Term payments (Bill.com ACH, QuickBooks memo "Inv <resident> Oct"), $129,115.96 in all:
--   Vita Bella (LLC-0012): 14 deposited 12/17/26 ($78,698.51) and 8 deposited 12/10/26 ($45,461.52);
--   Legacy Lane (LLC-0006): 1 deposited 12/15/26 ($4,955.93).
-- Each pays one October 2026 invoice in full; every amount equals that invoice's total and open balance, and no invoice
-- had a payment yet (read on live 2026-12-19).
-- Rows: invoice number, initials only (public repo), amount, Bill.com reference.
-- One payment row per invoice (rule 9). The payment is inserted FIRST, while the invoice still shows its full balance,
-- so the overpayment cascade finds no excess; then the invoice is credited with the RE-READ payment amount and its
-- balance recomputed from scratch (total - paid - credits - write-offs). The open collection cases for these
-- resident/payer pairs are then re-totalled the same way trg_payment_clears_collections does (it runs before the
-- invoice update). Attributed to System. No bank_transaction link (none imported yet; deposit matching does that).
-- Guarded and all-or-nothing: any invoice not open, not at its full balance, already carrying a payment, or a Bill.com
-- reference already posted rolls the whole block back with a WARNING (never fails the deploy; re-running writes nothing).
-- Nothing here bills, schedules, emails or changes a billing profile.

do $post$
declare
  r record; inv record; v_pid uuid; v_amt numeric; v_bal numeric; c record; v_open numeric;
  v_n int := 0; v_sum numeric := 0;
begin
  create temp table _mc_oct_pay (invoice_id uuid, num text, ini text, amount numeric, ref text, d date, llc text) on commit drop;
  insert into _mc_oct_pay values
    ('1c5fc195-3616-48b9-9479-57564919df9b'::uuid,'LLC0012-INV-2026-0200','D.V.',8700.00::numeric,'996OSKAPF1JATRZ','2026-12-17'::date,'LLC-0012'),
    ('86731290-e08f-4bb2-acea-992b9a161dd8'::uuid,'LLC0012-INV-2026-0214','H.W.',8139.45::numeric,'996OEXCJQ1JATRY','2026-12-17'::date,'LLC-0012'),
    ('a74d48a8-13b0-4d5d-ac71-47f5adcb79be'::uuid,'LLC0012-INV-2026-0207','R.P.',6500.00::numeric,'996FSXXLG1JATRX','2026-12-17'::date,'LLC-0012'),
    ('0d4600cd-c4cc-4fe6-84ea-692a1bdd5e66'::uuid,'LLC0012-INV-2026-0213','V.F.',6500.00::numeric,'996ONYAAY1JATRW','2026-12-17'::date,'LLC-0012'),
    ('1e1dc2cb-ff5a-4773-b2ee-809aef722b3e'::uuid,'LLC0012-INV-2026-0206','A.J.',6500.00::numeric,'996YLGDCP1JATRV','2026-12-17'::date,'LLC-0012'),
    ('a6aba472-6735-4c09-afb4-fdc54e265c1c'::uuid,'LLC0012-INV-2026-0208','R.W.',6372.25::numeric,'996BNRRCE1JATRU','2026-12-17'::date,'LLC-0012'),
    ('f3537ad7-5749-4733-96fb-05ec1dbebd0a'::uuid,'LLC0012-INV-2026-0205','F.C.',6355.93::numeric,'996HXSSME1JATRT','2026-12-17'::date,'LLC-0012'),
    ('d54caf9b-74b3-48b5-b3c6-58efa73c9194'::uuid,'LLC0012-INV-2026-0209','C.P.',6334.20::numeric,'996FJSOVF1JATRS','2026-12-17'::date,'LLC-0012'),
    ('40d7e4ee-a3a1-4c80-9e6e-97cf48969f07'::uuid,'LLC0012-INV-2026-0216','M.F.',6000.00::numeric,'996KIMWUB1JATRR','2026-12-17'::date,'LLC-0012'),
    ('6c81358d-e4b9-41ff-b08c-2f672b73549e'::uuid,'LLC0012-INV-2026-0198','K.C.',5212.10::numeric,'996YWCMIN1JATRQ','2026-12-17'::date,'LLC-0012'),
    ('d80208c6-f3c2-4c83-b320-90ac9e2455fe'::uuid,'LLC0012-INV-2026-0203','J.J.',4357.20::numeric,'996JWARPP1JATRP','2026-12-17'::date,'LLC-0012'),
    ('d2bae44c-784a-4d5e-af16-c5cc29b6d877'::uuid,'LLC0012-INV-2026-0219','Je.J.',4020.30::numeric,'996UOIJLO1JATRO','2026-12-17'::date,'LLC-0012'),
    ('e2359394-9d46-4bc2-8e13-673e5b5dc50d'::uuid,'LLC0012-INV-2026-0204','B.M.',3053.70::numeric,'996WMJHIH1JATRN','2026-12-17'::date,'LLC-0012'),
    ('b62303b6-94a3-4f27-b591-f1df0be3944f'::uuid,'LLC0012-INV-2026-0210','R.E.',653.38::numeric,'996HGHVUT1JATRM','2026-12-17'::date,'LLC-0012'),
    ('f971b59f-99cb-40bb-ae87-a3c479da4025'::uuid,'LLC0012-INV-2026-0201','M.R.',7200.00::numeric,'996EKWJSF1INBU6','2026-12-10'::date,'LLC-0012'),
    ('2cfe78d7-0800-4ee6-a744-7989372d6489'::uuid,'LLC0012-INV-2026-0212','R.S.T.',6400.00::numeric,'996DCDXOI1INBU5','2026-12-10'::date,'LLC-0012'),
    ('2f77e793-16b3-45ce-9c42-3d164e1bb7b2'::uuid,'LLC0012-INV-2026-0215','G.T.',6300.00::numeric,'996QZSPBJ1INBU4','2026-12-10'::date,'LLC-0012'),
    ('6a79a70d-24ba-469c-835f-1728921f6720'::uuid,'LLC0012-INV-2026-0218','D.C.',6263.75::numeric,'996DMSGZO1INBU3','2026-12-10'::date,'LLC-0012'),
    ('dbbd6333-e861-444a-9497-3068cbdfd7a2'::uuid,'LLC0012-INV-2026-0199','T.L.',6000.00::numeric,'996TFJRQX1INBU2','2026-12-10'::date,'LLC-0012'),
    ('1394be02-f901-478a-a493-ecf2a5032a94'::uuid,'LLC0012-INV-2026-0211','R.D.O.',5463.88::numeric,'996QRMPBO1INBU1','2026-12-10'::date,'LLC-0012'),
    ('3decfa11-906f-4f0e-b7c5-d0192f307043'::uuid,'LLC0012-INV-2026-0195','L.B.',4207.74::numeric,'996HTQQCW1INBU0','2026-12-10'::date,'LLC-0012'),
    ('c950125e-3142-41e4-badc-c81670bbe3b8'::uuid,'LLC0012-INV-2026-0217','C.H.',3626.15::numeric,'996YUAWLE1INBTZ','2026-12-10'::date,'LLC-0012'),
    ('55a5b836-cae6-494b-b6f8-07a21b8036e8'::uuid,'LLC0006-INV-2026-0207','D.Q.',4955.93::numeric,'996LDAXPV1J20D4','2026-12-15'::date,'LLC-0006');

  if (select count(*) from _mc_oct_pay) <> 23 or (select sum(amount) from _mc_oct_pay) <> 129115.96 then
    raise exception 'ABORT row list does not add up'; end if;

  -- Guards
  for r in select * from _mc_oct_pay loop
    select * into inv from accounting_invoice where id = r.invoice_id for update;
    if not found then raise exception 'ABORT invoice % missing', r.num; end if;
    if inv.number <> r.num or inv.llc_id <> r.llc then raise exception 'ABORT invoice % number/company mismatch', r.num; end if;
    if inv.status not in ('open','overdue') or coalesce(inv.is_soft_deleted,false) or inv.voided_at is not null then
      raise exception 'ABORT invoice % is %', r.num, inv.status; end if;
    if inv.total <> r.amount or inv.balance <> r.amount or coalesce(inv.amount_paid,0) <> 0 then
      raise exception 'ABORT invoice % total/balance % / % does not equal payment %', r.num, inv.total, inv.balance, r.amount; end if;
    if inv.period_start < '2026-10-01' or inv.period_end > '2026-10-31' then raise exception 'ABORT invoice % is not October', r.num; end if;
    if not exists (select 1 from payer_alias pa where pa.id = inv.payer_alias_id and pa.canonical = 'mastercare_long_term') then
      raise exception 'ABORT invoice % payer is not MasterCare Long-Term', r.num; end if;
    if exists (select 1 from accounting_payment p where p.invoice_id = r.invoice_id and not coalesce(p.is_soft_deleted,false)) then
      raise exception 'ABORT invoice % already has a payment', r.num; end if;
    if exists (select 1 from accounting_payment p where btrim(p.reference_number) = r.ref) then
      raise exception 'ABORT reference % already posted', r.ref; end if;
  end loop;

  -- Post
  for r in select * from _mc_oct_pay order by num loop
    select * into inv from accounting_invoice where id = r.invoice_id;
    insert into accounting_payment
      (llc_id, facility_id, invoice_id, resident_id, customer_id, payer_alias_id, amount, payment_date, method,
       reference_number, status, notes, posted_by_email, payment_kind)
    values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.customer_id, inv.payer_alias_id, r.amount, r.d, 'ach',
       r.ref, 'completed',
       'MasterCare Long-Term deposit '||to_char(r.d,'MM/DD/YY')||' (Bill.com ACH), memo "Inv '||r.ini||' Oct". Posted by System from the bank deposit list.',
       'system', 'care')
    returning id into v_pid;

    select amount into v_amt from accounting_payment where id = v_pid;          -- re-read (cascade may reduce it)
    if v_amt <> r.amount then raise exception 'ABORT cascade moved money off %', r.num; end if;

    v_bal := round(inv.total - (coalesce(inv.amount_paid,0) + v_amt) - coalesce(inv.credits_applied,0)
                   - coalesce(inv.write_offs_applied,0), 2);
    update accounting_invoice
       set amount_paid = round(coalesce(amount_paid,0) + v_amt, 2),
           balance = v_bal,
           status = case when v_bal <= 0 then 'paid' when status = 'overdue' then 'overdue' else 'open' end
     where id = inv.id;
    v_n := v_n + 1; v_sum := v_sum + v_amt;
  end loop;

  -- Re-total open collection cases for these resident/payer pairs (same rule as payment_clears_collections_queue).
  for c in
    select cc.id, cc.resident_id, cc.payer_alias_id, max(x.d) as d
    from collection_case cc join accounting_invoice ai on ai.resident_id = cc.resident_id and ai.payer_alias_id = cc.payer_alias_id
    join _mc_oct_pay x on x.invoice_id = ai.id
    where cc.status <> 'closed'
    group by cc.id, cc.resident_id, cc.payer_alias_id
  loop
    select coalesce(sum(ai.balance),0) into v_open from accounting_invoice ai
     where ai.resident_id = c.resident_id and ai.payer_alias_id = c.payer_alias_id
       and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null;
    update collection_case set balance_due = greatest(v_open,0), last_activity_at = now() where id = c.id;
    if v_open <= 0 then
      update collection_case set status='closed', closed_at=now(), balance_due=0,
        notes = coalesce(notes||' | ','')||'Closed automatically on '||to_char(c.d,'Mon DD YYYY')||' - balance paid in full.' where id = c.id;
      update collection_payment_plan set status='completed', updated_at=now() where collection_case_id = c.id and status='active';
      update collections_worklist_item set status='done', completed_at=now() where collection_case_id = c.id and status='open';
    end if;
  end loop;

  -- Post-check
  if v_n <> 23 or v_sum <> 129115.96 then raise exception 'ABORT post-check: % rows, %', v_n, v_sum; end if;
  if exists (select 1 from accounting_invoice ai join _mc_oct_pay x on x.invoice_id = ai.id where ai.status <> 'paid' or ai.balance <> 0) then
    raise exception 'ABORT post-check: an invoice is not paid in full'; end if;
  if (select count(*) from accounting_payment p join _mc_oct_pay x on x.ref = p.reference_number and p.payment_date = x.d) <> 23 then
    raise exception 'ABORT post-check: payment row count'; end if;

  if coalesce(current_setting('app.mc_oct_pay_dry_run', true),'') = 'on' then
    raise exception 'DRY RUN (rolled back): % payments, %', v_n, v_sum; end if;
  raise notice 'Posted % MasterCare payments, %', v_n, v_sum;
exception when others then
  raise warning 'MasterCare October payments (Vita Bella / Legacy Lane) skipped, nothing written: %', sqlerrm;
end $post$;

-- 2026 office-staff payouts paid by online payroll after the CRM payout cutover (Sep 17 - Dec 24 2026)
-- that never got a contractor_payment row: 66 rows, $132485.30, so they reach the 1099 report.
--
-- Data migration only, no DDL. Part 1 inserts the contractor_payment rows, all or nothing. Part 2 codes the
-- bank lines that are still pending_coding to 320 Contract Labor (company level for LLC-0013, the placement
-- office home for LLC-0014), the same way the other
-- online-payroll payout lines are coded (one transaction_allocation line, then public.code_transaction).
-- Lines that are already coded are left exactly as they are.
--
-- Source: read-only match of every "Basic Online Payroll Payment" debit on Chase 3809 (LLC-0013) and
-- 2327 (LLC-0014) after 2026-09-07 against contractor_payment (same receiving account, same amount, pay
-- date within 5 days). These 66 had no match. 9 payees, all 1099 (owner rule 2026-12-23: office and
-- placement staff paid by online payroll are 1099). Owner draws and bed lease partner payouts are not here.
-- Payee ids are the ones each person's earlier 2026 rows use. Service period = the half-month before the
-- pay date (paid on the last day of a month: 16th to that day); the 1099 counts by pay date.
--
-- Guarded: if any bank line is already referenced by a contractor_payment (notes marker), a row id already
-- exists, or a bank line / payee / bank account is missing, Part 1 raises a WARNING and inserts nothing.
-- Any error, including a failed post-check (66 rows, $132485.30), rolls Part 1 back with a WARNING, so the
-- deploy never fails. Running it again is a no-op. Part 2 skips (WARNING) any line that is no longer a
-- pending, unallocated debit of the same amount in the same company.
-- Row shape: source 'manual', status 'cleared', method 'ach', taxable_1099 true, entered_by 'System',
-- notes '2026 bank payout import (bank_txn <id>), split 1/1', id md5('payout_import_2026:<id>:1/1').

do $mig$
declare
  -- [bank line id, payee code, pay date, bank reference, amount]
  v_rows jsonb := '[
    ["2c70c10e-fbec-453a-be8a-69a8ff74fd6e","CA","2026-09-17","11235169818",1850.00],
    ["21db41cb-1b13-4e14-89c0-1abd8f09303d","CA","2026-10-02","11237124513",1850.00],
    ["f1b28a10-5e1c-4762-bb2e-db0c151aa823","CA","2026-10-19","11239445792",1850.00],
    ["a368ea56-0a48-4b0d-b4e4-a4aacb2c0f59","CA","2026-11-04","11241701150",1850.00],
    ["a974889b-0ffd-4ba1-9600-8b09ebf0cce0","CA","2026-11-19","11244147456",1850.00],
    ["2ffa5402-7935-4362-9ac4-bc7ac098c104","CA","2026-12-03","11246400763",1850.00],
    ["61f2abf7-6d90-4952-8972-057e35928716","CA","2026-12-17","11248457120",1850.00],
    ["e3b005b3-88d6-4c54-85aa-2623fccc8aa2","CA","2026-12-24","11251779887",388.48],
    ["6a2f02cd-f8ca-41ec-bbca-12249e25ffe8","DM","2026-10-02","11237126973",2750.00],
    ["5ecb707d-28ba-406d-a771-3c03139e391d","DM","2026-10-19","11239447714",2750.00],
    ["0ee88870-2554-4944-98c2-22b97b1c037c","DM","2026-11-04","11241701584",2750.00],
    ["e5645da2-fbd4-4871-aa8b-569c0b634641","DM","2026-11-19","11244150149",2750.00],
    ["ee907a3f-71b6-44d8-ad3e-bce432cc65a2","DM","2026-12-03","11246404420",2750.00],
    ["61872f3b-4bb5-4c05-ac89-975d2681143c","DM","2026-12-17","11248461753",2750.00],
    ["f5a273be-5163-45d7-b817-453be739aa25","ET","2026-09-17","11234522356",1850.00],
    ["be0121c7-e1fe-45a6-a382-77103f6c03bf","ET","2026-09-30","11237115303",1850.00],
    ["3ce5cadd-b3e7-4dce-aca7-f7a35bb0283b","ET","2026-10-19","11238848926",2000.00],
    ["2e0ac216-884b-4fa5-b230-a5ced2c40b63","ET","2026-10-28","11243000012",15.00],
    ["06c43e6d-5670-469f-8798-b558eb773069","ET","2026-10-29","11241687913",2000.00],
    ["0b4bdf05-21af-4ada-8fb3-2b2cc3910cdb","ET","2026-11-19","11243182082",2000.00],
    ["673feab0-bbf5-4d99-93c1-97efd264b084","ET","2026-11-30","11246391302",2000.00],
    ["65564444-ff1f-4fca-ac0f-3abd9ead8555","ET","2026-12-17","11247784133",2000.00],
    ["29138a1d-59f9-4ae8-b92b-a6beab9cd078","EW","2026-09-17","11235169407",1250.00],
    ["f2b1908c-52a3-4300-a748-db42e8f97005","EW","2026-10-02","11237124306",1250.00],
    ["b8aeb21f-7adc-4034-bf30-a0c141756e00","EW","2026-10-19","11239444725",568.18],
    ["d9d69648-8240-4b84-a79e-c1569b7bbd02","EW","2026-11-04","11241701093",1022.73],
    ["8ced129e-84fe-42d7-824a-4a852039d4b1","EW","2026-11-19","11244147336",1250.00],
    ["6e73a7df-f8f1-4f3a-9a9a-3c08f2bd30e4","EW","2026-12-03","11246400562",1136.36],
    ["929d4a27-065b-43f7-b17a-294486e8a592","EW","2026-12-17","11248456815",1022.73],
    ["f274ae8f-c315-456c-a314-8d2c81c9ea4e","JP","2026-09-17","11235174211",1750.00],
    ["43b47afe-b1f3-45d4-9f80-c0edb67cf8a8","JP","2026-10-02","11237126778",1750.00],
    ["8769ab64-3206-4a5c-871f-8fbb9b9b89bc","JP","2026-10-19","11239447584",2050.00],
    ["7f98b76f-a218-40c7-a365-3fb9dd0d7694","JP","2026-10-30","11243646764",50.00],
    ["0aea90b3-7dd2-43dd-b357-3d486d7521f0","JP","2026-11-04","11241701532",2050.00],
    ["da619efb-0193-4dd5-88ca-2115e97eea83","JP","2026-11-19","11244150054",1900.00],
    ["da612545-8944-4c59-9af4-04be29b7f6e3","JP","2026-12-03","11246404243",1900.00],
    ["93ff68dd-4d46-4344-8e91-9a9bd5673d6d","JP","2026-12-17","11248461507",1900.00],
    ["8067348e-0a77-4f85-a7dd-3e83f74bc75c","JA","2026-10-02","11235149909",3000.00],
    ["a6375e3b-1a5b-44a6-95d4-acc03a4afc73","JA","2026-10-06","11239935242",450.00],
    ["f123a899-acbf-4cd8-8452-f16e68c1687c","JA","2026-11-04","11244301250",2800.00],
    ["87282e11-7ffa-4a0b-a674-dfa75c30588d","JA","2026-11-05","11244301276",200.00],
    ["dfd19de6-14a4-44ee-84a7-e514e8e9e452","JA","2026-11-06","11244301364",1650.00],
    ["cac81865-58b6-43f4-b4ee-33280d0390a1","JA","2026-11-24","11247249166",900.00],
    ["e1c22fef-1ec0-4089-8d5f-241f07804db9","JA","2026-12-03","11244141437",3000.00],
    ["40a84177-a0fc-46b3-a553-3d345c4eb26c","JA","2026-12-15","11250234189",800.00],
    ["4bc2c4ce-d818-4bff-93bb-61aeb583cd18","JN","2026-09-17","11232927434",2000.00],
    ["bc31aa18-89e2-431a-ab3c-6cd69f2cb4b0","JN","2026-09-30","11234565601",3500.00],
    ["6b0ebaa1-4eeb-4179-8f7f-cb4b3bffdaa9","JN","2026-10-19","11237127071",2000.00],
    ["a7f23d81-a084-41da-b6d2-2337c3128650","JN","2026-10-29","11238894682",3500.00],
    ["ed9f0783-c2e7-448f-bbeb-8d76bcdb8613","JN","2026-11-19","11241701611",2000.00],
    ["63156463-62ac-4765-ac8c-808e0353f11d","JN","2026-11-30","11243244732",3500.00],
    ["f0e5266a-79fd-4e92-bd6c-3078bffe1499","JN","2026-12-17","11246404521",2000.00],
    ["4daeffca-b37e-4cf3-9a18-2f61f86df10e","LT","2026-09-17","11235156519",1600.00],
    ["4e61e38f-37f9-4f12-92b7-e5332bdd994e","LT","2026-10-02","11237119588",1600.00],
    ["14b359bd-7396-4a86-be3a-5d622a56b8ff","LT","2026-10-19","11239439708",1850.00],
    ["bd80a872-e449-43e6-8488-d24cdfa9efae","LT","2026-11-04","11241700106",1850.00],
    ["fd006288-ab2e-42d7-8575-f6d39f8fd69a","LT","2026-11-19","11244144114",1850.00],
    ["5ca07b08-1b24-4e8f-91b4-7c6c0bc7b024","LT","2026-12-03","11246394320",1850.00],
    ["f56f42ad-fd40-46db-925b-da1030e53708","LT","2026-12-17","11248447457",1681.82],
    ["2e6970f1-99cd-49cc-a3d1-42a4fb31d199","NJ","2026-09-17","11235175557",3500.00],
    ["5a0dadc4-25ac-4e77-ab29-2345dfa185cf","NJ","2026-10-02","11237127017",3500.00],
    ["313eb025-0b83-4d28-b782-56864ae6d68b","NJ","2026-10-19","11239447761",3500.00],
    ["ef61bfaf-028b-4450-8d3c-0a125e288c5e","NJ","2026-11-04","11241701592",3500.00],
    ["7e85acdb-c27b-4afa-9794-55c60cf78f38","NJ","2026-11-19","11244150188",3500.00],
    ["4f2d8eb0-a16e-4748-8bde-2291a444eaa3","NJ","2026-12-03","11246404468",3500.00],
    ["c77eac4e-28f8-4074-b9bc-d8f4d42deb63","NJ","2026-12-17","11248461822",3500.00]
  ]'::jsonb;
  v_k int; v_n int; v_sum numeric;
  r record; v jsonb;
  n_ok int := 0; n_left int := 0; n_skip int := 0; t_ok numeric := 0;
begin
  -- ---------------- Part 1: contractor_payment rows (all or nothing) ----------------
  <<part1>>
  begin
    if jsonb_array_length(v_rows) <> 66 then raise exception 'expected 66 rows'; end if;

    select count(*) into v_k
      from public.contractor_payment cp, jsonb_array_elements(v_rows) e
     where position((e->>0) in coalesce(cp.notes, '')) > 0;
    if v_k > 0 then
      raise warning 'payout_import_2026_post_cutover part 1 skipped: % contractor_payment row(s) already reference these bank lines', v_k;
      exit part1;
    end if;
    select count(*) into v_k from public.contractor_payment cp, jsonb_array_elements(v_rows) e
     where cp.id = md5('payout_import_2026:' || (e->>0) || ':1/1')::uuid;
    if v_k > 0 then raise warning 'payout_import_2026_post_cutover part 1 skipped: % row id(s) already exist', v_k; exit part1; end if;

    with src as (select (e->>0)::uuid txn, e->>1 pc, (e->>4)::numeric amt from jsonb_array_elements(v_rows) e),
         payee(pc, llc) as (values ('CA','LLC-0013'),('DM','LLC-0013'),('ET','LLC-0013'),('EW','LLC-0013'),
           ('JP','LLC-0013'),('JA','LLC-0014'),('JN','LLC-0013'),('LT','LLC-0013'),('NJ','LLC-0013'))
    select count(*) into v_k from src s join payee p using (pc)
     where not exists (select 1 from public.bank_transaction b
                        where b.id = s.txn and b.direction = 'debit' and abs(b.amount) = s.amt and b.llc_id = p.llc);
    if v_k > 0 then raise warning 'payout_import_2026_post_cutover part 1 skipped: % bank line(s) missing or changed', v_k; exit part1; end if;

    select count(*) into v_k from unnest(array[
      '0f7ed063-1d01-43be-a2bc-c2db6efe9d95','490cdb59-6e8e-437b-8ed6-353e7043023d','836c7361-f84e-4e87-b737-625c26746a02',
      '11a023ea-cc6b-428c-8ed7-7046507acafb','af6301bb-478e-4a9f-880b-9eb37a71cbba','583909e8-968d-487e-8ab8-cb2643890163',
      'd6c64769-bc3f-4611-9999-327d5da09959','065ec196-1487-450f-9366-82597d41ddde','6c54ee62-3374-4513-9ce0-f22a3151c32b']::uuid[]) s
     where not exists (select 1 from public.vendor x where x.id = s);
    if v_k > 0 then raise warning 'payout_import_2026_post_cutover part 1 skipped: % vendor id(s) missing', v_k; exit part1; end if;
    select count(*) into v_k from unnest(array['752c2f06-ec34-4185-9fe0-19beb3395254','e6c5e1d6-b2be-446c-9fdf-51b813804329',
      '482e8009-9d8e-4ccf-bf34-5e3103b2359d']::uuid[]) s where not exists (select 1 from public.staff x where x.id = s);
    if v_k > 0 then raise warning 'payout_import_2026_post_cutover part 1 skipped: % staff id(s) missing', v_k; exit part1; end if;
    select count(*) into v_k from unnest(array['9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8','08873a30-90b2-40a2-965e-f6f2d0a41b36']::uuid[]) s
     where not exists (select 1 from public.bank_account x where x.id = s);
    if v_k > 0 then raise warning 'payout_import_2026_post_cutover part 1 skipped: % bank account id(s) missing', v_k; exit part1; end if;

    insert into public.contractor_payment
      (id, staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date, method, reference,
       bank_account_id, gross, net_amount, loan_deduction, adjustments_total, payment_type, taxable_1099,
       status, source, notes, entered_by, covered_timecard_ids)
    with src as (
      select (e->>0)::uuid txn, e->>1 pc, (e->>2)::date pay, e->>3 ref, round((e->>4)::numeric, 2) amt
        from jsonb_array_elements(v_rows) e),
    payee(pc, staff_id, vendor_id, llc, bank) as (values
      ('CA', null::uuid, '0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('DM', null::uuid, '490cdb59-6e8e-437b-8ed6-353e7043023d'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('ET', '752c2f06-ec34-4185-9fe0-19beb3395254'::uuid, '836c7361-f84e-4e87-b737-625c26746a02'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('EW', 'e6c5e1d6-b2be-446c-9fdf-51b813804329'::uuid, '11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('JP', null::uuid, 'af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('JA', null::uuid, '583909e8-968d-487e-8ab8-cb2643890163'::uuid, 'LLC-0014', '08873a30-90b2-40a2-965e-f6f2d0a41b36'::uuid),
      ('JN', null::uuid, 'd6c64769-bc3f-4611-9999-327d5da09959'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('LT', '482e8009-9d8e-4ccf-bf34-5e3103b2359d'::uuid, '065ec196-1487-450f-9366-82597d41ddde'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid),
      ('NJ', null::uuid, '6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid, 'LLC-0013', '9c42b4e7-6eca-4c70-8ea4-6b549ce1c7b8'::uuid)),
    per as (
      select s.*,
             case when s.pay = (date_trunc('month', s.pay) + interval '1 month - 1 day')::date
                    then date_trunc('month', s.pay)::date + 15
                  when extract(day from s.pay) >= 15 then date_trunc('month', s.pay)::date
                  else (date_trunc('month', s.pay) - interval '1 month')::date + 15 end as ps,
             case when s.pay = (date_trunc('month', s.pay) + interval '1 month - 1 day')::date then s.pay
                  when extract(day from s.pay) >= 15 then date_trunc('month', s.pay)::date + 14
                  else (date_trunc('month', s.pay) - interval '1 day')::date end as pe
        from src s)
    select md5('payout_import_2026:' || x.txn || ':1/1')::uuid, p.staff_id, p.vendor_id, p.llc, null::uuid,
           x.ps, x.pe, x.pay, 'ach', x.ref, p.bank, x.amt, x.amt, 0, 0, 'contractor_payout', true,
           'cleared', 'manual', '2026 bank payout import (bank_txn ' || x.txn || '), split 1/1', 'System', null
      from per x join payee p using (pc);

    select count(*), sum(net_amount) into v_n, v_sum from public.contractor_payment cp, jsonb_array_elements(v_rows) e
     where cp.id = md5('payout_import_2026:' || (e->>0) || ':1/1')::uuid;
    if v_n <> 66 or v_sum <> 132485.30 then
      raise exception 'post-check failed: % rows, total %', v_n, v_sum;
    end if;
    raise notice 'payout_import_2026_post_cutover: inserted % contractor_payment rows, total %', v_n, v_sum;
  exception when others then
    raise warning 'payout_import_2026_post_cutover part 1 rolled back, nothing changed: %', sqlerrm;
  end part1;

  -- ---------------- Part 2: code the bank lines still pending (320 Contract Labor, company level) ----------------
  for r in
    with src as (select (e->>0)::uuid txn_id, e->>1 pc, round((e->>4)::numeric, 2) amt from jsonb_array_elements(v_rows) e),
         payee(pc, vendor_id, llc) as (values
           ('CA','0f7ed063-1d01-43be-a2bc-c2db6efe9d95'::uuid,'LLC-0013'),('DM','490cdb59-6e8e-437b-8ed6-353e7043023d'::uuid,'LLC-0013'),
           ('ET','836c7361-f84e-4e87-b737-625c26746a02'::uuid,'LLC-0013'),('EW','11a023ea-cc6b-428c-8ed7-7046507acafb'::uuid,'LLC-0013'),
           ('JP','af6301bb-478e-4a9f-880b-9eb37a71cbba'::uuid,'LLC-0013'),('JA','583909e8-968d-487e-8ab8-cb2643890163'::uuid,'LLC-0014'),
           ('JN','d6c64769-bc3f-4611-9999-327d5da09959'::uuid,'LLC-0013'),('LT','065ec196-1487-450f-9366-82597d41ddde'::uuid,'LLC-0013'),
           ('NJ','6c54ee62-3374-4513-9ce0-f22a3151c32b'::uuid,'LLC-0013'))
    -- LLC-0013 codes at company level (blank home). LLC-0014 is not a company-level company
    -- (is_company_level_coding = false), so code_transaction needs a home: its only home,
    -- "Sacramento Senior Placement - Office".
    select s.txn_id, p.vendor_id, s.amt, p.llc,
           case when p.llc = 'LLC-0014' then '18b09d25-23da-4fcf-8082-37f73dfb503c'::uuid end as fac
      from src s join payee p using (pc)
  loop
    begin
      if exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = r.txn_id)
         and exists (select 1 from public.bank_transaction b where b.id = r.txn_id and b.status = 'coded') then
        n_left := n_left + 1; continue;   -- already coded: leave as is
      end if;
      if not exists (select 1 from public.bank_transaction b
                      where b.id = r.txn_id and b.direction = 'debit' and b.status = 'pending_coding'
                        and abs(b.amount) = r.amt and b.llc_id = r.llc)
         or exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = r.txn_id)
         or exists (select 1 from public.accounting_payment p where p.bank_transaction_id = r.txn_id) then
        raise warning 'line % skipped: not a pending uncoded debit of %', r.txn_id, r.amt;
        n_skip := n_skip + 1; continue;
      end if;
      update public.bank_transaction
         set payee_vendor_id = coalesce(payee_vendor_id, r.vendor_id),   -- keep a payee already set
             vendor_name = coalesce((select coalesce(v.display_name, v.name, v.legal_name, v.dba_name)
                                       from public.vendor v where v.id = r.vendor_id), vendor_name)
       where id = r.txn_id;
      insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
      values (r.txn_id, r.fac, '5913f091-1612-4dd0-ba88-05e26c54a7da'::uuid, r.amt,
              case when r.fac is null then 'Payroll-style ACH payout, company level (2026 payout import)'
                   else 'Payroll-style ACH payout, placement office (2026 payout import)' end);
      v := public.code_transaction(r.txn_id, null, null, null, false);
      if not coalesce((v->>'success')::boolean, false) then
        raise exception 'code_transaction refused: %', v->>'error';
      end if;
      n_ok := n_ok + 1; t_ok := t_ok + r.amt;
    exception when others then
      raise warning 'line % not coded: %', r.txn_id, sqlerrm;
      n_skip := n_skip + 1;
    end;
  end loop;
  raise notice 'payout_import_2026_post_cutover coding: % coded (% total), % already coded, % skipped, of 66', n_ok, t_ok, n_left, n_skip;
end
$mig$;

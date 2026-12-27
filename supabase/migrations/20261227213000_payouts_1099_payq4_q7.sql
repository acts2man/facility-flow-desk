-- 2026 payouts / 1099 batch: PAY-Q4, PAY-Q5, PAY-Q6, PAY-Q7 owner answers.
-- Seven independent steps. Each step is its own DO block: all or nothing for
-- that step, a failed line inside a step is skipped with a warning, and no
-- step can fail the deploy. Ids only, no names. Re-running changes nothing.
--
-- Step 1 (PAY-Q4): 26 Bed Lease (LLC-0013, Chase 1053) checks from March
--   2026, $121,214.32, that move money deposited into the Bed Lease account by
--   mistake to the home that should have had it (same-amount mobile deposit at
--   the home the same or next day). Coded 900 Intercompany, company level.
--   Check 192 and the other checks with no matching deposit are left out.
-- Step 2 (PAY-Q5): two service vendors paid by Zelle, 56 bank lines,
--   $36,731.50 (vendor J 37 lines $26,521.50, vendor N 19 lines $10,210).
--   Each line gets its payee vendor, and one 1099 contractor_payment
--   (vendor, the line's company, date, amount, bank account, Zelle ref,
--   source manual, note naming the bank line). The one line coded 320
--   Contract Labor is recoded 210 Maintenance & Repairs. Lines that are still
--   uncoded stay uncoded (coding from Nov 1 belongs to the accountant).
-- Step 3 (PAY-Q5): one bank line ($250 Zelle, 8/28, LLC-0013) to a staff
--   vendor whose CRM payment already exists: coded 320 company level with
--   the payee vendor set. Two smaller lines to the same person are left
--   uncoded (likely reimbursements).
-- Step 4 (PAY-Q7): 129 existing staff payments recorded from the old
--   disbursement log (method "other", no bank account) are stamped with the
--   bank account of the bank line that paid them, and the method and
--   reference read from that line (check number, Direct Pay Tran ID, Zelle
--   ref). 19 of them sit under the wrong company; their company is moved to
--   the company whose bank paid them (the home stays as it is). Two payments
--   that may be swapped between two companies are left out.
-- Step 5 (PAY-Q6): Golden Legacy (LLC-0004) check 1361. The bank paid
--   $90,000 on 8/17 (inside the 8/17 consulting deposit to the main company);
--   the register row says $9,000 and void ("wrong check book"). The row is
--   set to $90,000, cleared, matched to that bank line, with the bank line's
--   home split, and a note.
-- Step 6 (returned check): an active Golden Legacy (LLC-0004) resident's
--   September private-pay check ($1,444.07, deposited 9/15) was returned
--   unpaid by the bank on 9/16 and never redeposited (checked against the
--   bank's check images). The payment is voided the way the "Payment
--   returned" action does it (no fee, no resend), the return is recorded in
--   returned_payment_event, the invoice is owed again, and the bank's return
--   line is coded 985 Returned Deposit Items (with a bank_returned_item row).
-- Step 7 (PAY-Q5): two small Zelle lines (8/24 $41.73, 10/05 $18.09,
--   LLC-0013) to the staff vendor of step 3 are reimbursements: coded 950
--   Reimbursable - Employee, payee set. No 1099 payment is created.
do $s1$
declare
  v_plan jsonb := $p$[{"t":"e827f1b2-620c-4d86-ac82-a08928ee96fe","a":"5085.8","n":"Intercompany - Bed Lease check 182 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"473a90c5-cb56-4466-9e8a-d4aa3b93cab5","a":"4323.5","n":"Intercompany - Bed Lease check 184 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"dde50b79-f2d4-4ebc-b591-2e4e6b9444b8","a":"4323.5","n":"Intercompany - Bed Lease check 186 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"d0dd5391-bf11-41fd-b13b-cdfb2149b11f","a":"4258.06","n":"Intercompany - Bed Lease check 188 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"82a3aa58-cf83-4a02-a2e2-c25f82fb564a","a":"3243.2","n":"Intercompany - Bed Lease check 189 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"bc8622b2-c8d0-40b8-ab52-686820cf21c8","a":"2053.33","n":"Intercompany - Bed Lease check 190 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"059afaa2-c98d-48f5-b790-2f793747b849","a":"1418.9","n":"Intercompany - Bed Lease check 191 moves money deposited in the Bed Lease account by mistake to LLC-0001 (Abounding Peace) account 2233 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"5438d700-8d80-4728-81de-bee62f536953","a":"5543.8","n":"Intercompany - Bed Lease check 194 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"bee44a6e-7359-4c03-bad9-c9d64c9fe9cb","a":"5375","n":"Intercompany - Bed Lease check 195 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"0d36f80e-79f7-4613-9052-5f7b2e1022a6","a":"5375","n":"Intercompany - Bed Lease check 196 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"e61c3621-75ca-42ea-b27a-902519987a18","a":"5156.46","n":"Intercompany - Bed Lease check 197 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"fd0bf3a3-8cd6-4c6f-ab07-8cd841375b0a","a":"5156.46","n":"Intercompany - Bed Lease check 198 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"a185f0d1-73f2-438c-8971-7046e7c4857b","a":"4716","n":"Intercompany - Bed Lease check 199 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"cf65b908-4854-447f-b370-8684421bd9dc","a":"4716","n":"Intercompany - Bed Lease check 200 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"46de7a42-cc0c-4c04-a539-ba52f373757d","a":"4308.3","n":"Intercompany - Bed Lease check 201 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"ff200889-c409-4101-a5c8-2b86e9b3c9f0","a":"4308.3","n":"Intercompany - Bed Lease check 202 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"a77e38db-f3c1-41e1-a026-7f6dd303bc64","a":"4308.3","n":"Intercompany - Bed Lease check 203 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"0600e512-ba4d-4fd5-b771-bd779151d95a","a":"3655.33","n":"Intercompany - Bed Lease check 204 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"7dcba321-c8ba-4382-ada7-5b1ea8024a6a","a":"3582.44","n":"Intercompany - Bed Lease check 205 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"f5677e57-d89d-4c25-a850-ec9d056bdac1","a":"3582.44","n":"Intercompany - Bed Lease check 206 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"9a5a804a-cdfb-4076-9253-1939720be63b","a":"3040.5","n":"Intercompany - Bed Lease check 207 moves money deposited in the Bed Lease account by mistake to LLC-0005 (Golden Residence) account 1686 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"6361d725-34b6-4389-837f-a83489906856","a":"7400","n":"Intercompany - Bed Lease check 208 moves money deposited in the Bed Lease account by mistake to LLC-0004 (Golden Legacy) account 7898 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"1c149bf8-9d6b-4056-b611-e81cff42ca7e","a":"7400","n":"Intercompany - Bed Lease check 209 moves money deposited in the Bed Lease account by mistake to LLC-0004 (Golden Legacy) account 7898 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"f7f52756-412b-4b3c-a9a2-1b4c651ec98a","a":"6300","n":"Intercompany - Bed Lease check 210 moves money deposited in the Bed Lease account by mistake to LLC-0004 (Golden Legacy) account 7898 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"63884b4f-eac4-4d3a-a340-71e206d956e9","a":"6300","n":"Intercompany - Bed Lease check 211 moves money deposited in the Bed Lease account by mistake to LLC-0004 (Golden Legacy) account 7898 (same-amount mobile deposit there) - payouts 1099 batch Q4"},{"t":"1fae94c0-94fd-4991-9fd4-0f36df5fff87","a":"6283.7","n":"Intercompany - Bed Lease check 212 moves money deposited in the Bed Lease account by mistake to LLC-0004 (Golden Legacy) account 7898 (same-amount mobile deposit there) - payouts 1099 batch Q4"}]$p$::jsonb;
  r record; v jsonb; n_ok int := 0; n_skip int := 0; n int; t numeric;
begin
  select count(*), sum((e->>'a')::numeric) into n, t from jsonb_array_elements(v_plan) e;
  if n <> 26 or t <> 121214.32 then
    raise warning 'payq batch step 1: plan check failed (% lines, %), nothing changed', n, t; return;
  end if;
  for r in select (e->>'t')::uuid txn, (e->>'a')::numeric amt, e->>'n' note from jsonb_array_elements(v_plan) e loop
    begin
      perform 1 from public.bank_transaction b
       where b.id = r.txn and b.status = 'pending_coding' and b.direction = 'debit'
         and abs(b.amount) = r.amt and b.llc_id = 'LLC-0013'
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
       for update;
      if not found then
        n_skip := n_skip + 1; raise warning 'payq batch step 1: skipped % (no longer an uncoded debit as planned)', r.txn; continue;
      end if;
      insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
      values (r.txn, null, 'bc404ba0-2dc5-4941-a231-2679440c3d9f', null, r.amt, r.note);
      v := public.code_transaction(r.txn, null, null, null, false);
      if (v->>'success') is distinct from 'true' then
        raise exception 'code_transaction refused: %', coalesce(v->>'error', v::text);
      end if;
      n_ok := n_ok + 1;
    exception when others then
      n_skip := n_skip + 1; raise warning 'payq batch step 1: skipped % (%)', r.txn, sqlerrm;
    end;
  end loop;
  raise notice 'payq batch step 1: % coded, % skipped', n_ok, n_skip;
exception when others then
  raise warning 'payq batch step 1: stopped (%), nothing from this step was kept', sqlerrm;
end
$s1$;

do $s2$
declare
  v_plan jsonb := $p$[{"t":"e21dcde2-48a4-4e64-b26d-89a7420e7963","v":"N","a":"470"},{"t":"463e4fca-aaa7-4a9c-87a0-1c0df22d5364","v":"N","a":"60"},{"t":"fc0ea5cf-bc7a-4df2-ac3f-87985135c512","v":"J","a":"263"},{"t":"77aaa245-696a-4633-8e00-4d577d8fe488","v":"N","a":"300"},{"t":"01e5c866-517c-4959-a5e1-2898e7101318","v":"J","a":"1000"},{"t":"666d75c6-9fdf-41a5-8c9b-602c9c2b27e6","v":"J","a":"385"},{"t":"94b99030-a861-4e66-b7cd-272618424ab9","v":"N","a":"80"},{"t":"b24c1f47-d1f9-4527-b1dd-d409b6c11df6","v":"J","a":"140"},{"t":"4df82c6a-c5f9-44a5-bb61-e193e5b72087","v":"N","a":"4000"},{"t":"bd39b3a2-ccfa-4a25-a9f6-3d4c2db64d17","v":"J","a":"140"},{"t":"1a7a6649-a4e6-408b-9cf3-96b614693cc7","v":"J","a":"245"},{"t":"fa06b726-66c8-49bc-a0f6-2a520ac767c8","v":"J","a":"718"},{"t":"f888a6c1-69c9-4e61-9eca-09bab3ccb2a0","v":"J","a":"100"},{"t":"f1b1f2dd-b7b0-44ed-bcf5-16174322ebc0","v":"J","a":"1417.5"},{"t":"8d568afa-f742-423d-8ff8-0c00610b12f0","v":"N","a":"80"},{"t":"96228b9a-4038-4ce6-9825-cf1a9ee6ce7a","v":"N","a":"160"},{"t":"daab7812-4b00-4a64-a472-1c92350fd62e","v":"N","a":"320"},{"t":"02cf1f59-d14b-4be5-9603-6ad055723371","v":"N","a":"180"},{"t":"b7dcbb84-9198-4ddd-80c8-970c94d75727","v":"J","a":"120"},{"t":"876b114a-a029-4a65-95f4-47c57b63a190","v":"J","a":"1068"},{"t":"20d0effd-7890-47c0-a2f0-333b904e67e7","v":"N","a":"80"},{"t":"c37ba9aa-56e6-45ae-bd85-6c3fbc3d2fad","v":"N","a":"80"},{"t":"a1f3e401-d6a2-48d3-917f-b65b6c19e058","v":"J","a":"105"},{"t":"459a1499-75d3-40ab-b934-3e9923483677","v":"J","a":"260"},{"t":"8d9b967d-441a-4835-b55f-4efe7d64b172","v":"N","a":"890"},{"t":"8ed4e150-1d95-4617-800f-0f5e157e8ff0","v":"N","a":"940"},{"t":"7de5665c-ab7d-4bf6-829e-c86a13b37fde","v":"J","a":"175"},{"t":"ac8d3512-cfbc-4bb7-977d-ade38002b3dc","v":"N","a":"300"},{"t":"49a37fbd-8596-43a9-918c-d6ca19603d0d","v":"J","a":"100"},{"t":"aa7683b9-2cee-4005-9128-75e040d17267","v":"J","a":"260"},{"t":"e79be978-7fe1-45b9-866e-64a6b775b6fd","v":"N","a":"200"},{"t":"1602b0e6-5be9-42cf-912c-65aa1f19b398","v":"N","a":"500"},{"t":"9937ec07-2233-421e-92b4-8dad8e14e9cc","v":"J","a":"560"},{"t":"dbe0b0fd-774e-419d-aa04-66f21e653b95","v":"J","a":"500"},{"t":"d5ce989a-f67e-43c1-bbe4-df39bad46ae6","v":"J","a":"1230"},{"t":"59770296-b68a-4dbf-b7cd-5618d220dd9e","v":"J","a":"1650"},{"t":"79eed977-5785-4b15-8ba3-b241c42800c3","v":"J","a":"380"},{"t":"aadcb972-0278-4fc9-9b05-23f6a1bbd4e1","v":"J","a":"1400"},{"t":"98bce691-d4d1-4289-bc1b-300af4221b86","v":"J","a":"1300"},{"t":"3c570927-be2b-4505-b7cd-cf12bd4ef29a","v":"J","a":"1000"},{"t":"c22748c5-706c-464e-a951-7aff71ce161e","v":"J","a":"900"},{"t":"dce11f58-c547-4b82-a0da-01f2283a0ef0","v":"J","a":"120"},{"t":"0545a2e0-5d49-4c0f-98b7-b82f7a01a720","v":"J","a":"1400"},{"t":"505f0f42-e4b7-4635-a83c-3671fd193c8b","v":"J","a":"1500"},{"t":"0341b0e9-a3cb-4a8f-8787-c131e04ecece","v":"J","a":"1000"},{"t":"b5b4cfd5-3462-4b95-a8b5-7cb03c696604","v":"N","a":"60"},{"t":"8bc51577-f2fd-4605-b7e6-13e568b2d10d","v":"J","a":"1400"},{"t":"1cdabdbe-40f0-48a8-8246-bc6897f0d84d","v":"J","a":"200"},{"t":"303205a0-417c-4d49-9a18-e12f208ef1e0","v":"N","a":"750"},{"t":"3a4da130-64b9-4b25-b306-1a28be5d8c7f","v":"J","a":"1400"},{"t":"69fa82c7-5675-4304-a552-00c728a507d4","v":"J","a":"1250"},{"t":"20ba54ef-67a0-4c9d-b0fa-fdd07fb6950b","v":"N","a":"760"},{"t":"9ea0badf-a91b-4a54-bad2-b3699a194185","v":"J","a":"600"},{"t":"d8127440-0a4d-4d5b-bfdc-e51abb2acadc","v":"J","a":"560"},{"t":"0f9face1-6bd7-4f2e-b00b-7b278ec51a9f","v":"J","a":"1015"},{"t":"898380c0-8b6a-49ee-bdf5-82ad84d5ecb5","v":"J","a":"660"}]$p$::jsonb;
  r record; b record; n_cp int := 0; n_skip int := 0; n int; t numeric;
  v_vendor uuid; v_method text; v_ref text; v_fac uuid;
begin
  select count(*), sum((e->>'a')::numeric) into n, t from jsonb_array_elements(v_plan) e;
  if n <> 56 or t <> 36731.50 then
    raise warning 'payq batch step 2: plan check failed (% lines, %), nothing changed', n, t; return;
  end if;
  if (select count(*) from public.vendor where is_1099 and id in
        ('a9f1e78f-77e0-46c5-b17b-957a7cdfd38e', '6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7005')) <> 2 then
    raise warning 'payq batch step 2: vendor check failed, nothing changed'; return;
  end if;
  for r in select (e->>'t')::uuid txn, e->>'v' k, (e->>'a')::numeric amt from jsonb_array_elements(v_plan) e loop
    begin
      v_vendor := case r.k when 'J' then 'a9f1e78f-77e0-46c5-b17b-957a7cdfd38e'::uuid
                           when 'N' then '6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7005'::uuid end;
      select * into b from public.bank_transaction x
       where x.id = r.txn and x.direction = 'debit' and abs(x.amount) = r.amt
         and x.transaction_date between '2026-01-01' and '2026-12-31'
         and x.description ilike '%zelle%'
         and x.description ilike case r.k when 'J' then '%resendiz%' else '%neng%' end
       for update;
      if not found then
        n_skip := n_skip + 1; raise warning 'payq batch step 2: skipped % (line not as planned)', r.txn; continue;
      end if;
      if exists (select 1 from public.contractor_payment c where c.notes like '%' || r.txn::text || '%')
         or exists (select 1 from public.contractor_payment c where c.vendor_id = v_vendor
                      and coalesce(c.status, '') <> 'voided' and c.net_amount = r.amt
                      and c.pay_date between b.transaction_date - 3 and b.transaction_date + 3
                      -- a payment this batch made for ANOTHER bank line is not a duplicate of this one
                      -- (two $80 Zelles on 06/09 from two accounts, different REF #s)
                      and coalesce(c.notes, '') not like '%(payouts 1099 batch Q5) - bank line %') then
        n_skip := n_skip + 1; raise warning 'payq batch step 2: skipped % (a payment for it already exists)', r.txn; continue;
      end if;
      v_ref := coalesce(substring(b.description from 'REF # ([A-Z0-9]+)'), substring(b.description from '([0-9]{9,})\s*$'));
      select a.facility_id into v_fac from public.transaction_allocation a
       where a.bank_transaction_id = b.id and a.facility_id is not null
       group by a.facility_id order by sum(a.amount) desc limit 1;

      update public.bank_transaction set payee_vendor_id = v_vendor
       where id = b.id and payee_vendor_id is distinct from v_vendor;

      -- the one line coded 320 Contract Labor: maintenance work, recode to 210
      if b.status = 'coded' then
        update public.transaction_allocation
           set expense_category_id = 'cd8ce097-0fcc-4673-9df0-846642418833',
               notes = btrim(coalesce(notes, '') || ' - recoded 320 to 210 (maintenance vendor) - payouts 1099 batch Q5')
         where bank_transaction_id = b.id and expense_category_id = '5913f091-1612-4dd0-ba88-05e26c54a7da';
        update public.bank_transaction set category_id = 'cd8ce097-0fcc-4673-9df0-846642418833'
         where id = b.id and category_id = '5913f091-1612-4dd0-ba88-05e26c54a7da';
      end if;

      insert into public.contractor_payment
        (vendor_id, llc_id, facility_id, pay_date, method, reference, bank_account_id, net_amount,
         payment_type, taxable_1099, status, source, entered_by, notes)
      values
        (v_vendor, b.llc_id, v_fac, b.transaction_date, 'zelle', v_ref, b.bank_account_id, r.amt,
         'contractor_payout', true, 'recorded', 'manual', 'System',
         'Service vendor Zelle payment from the bank (payouts 1099 batch Q5) - bank line ' || b.id::text);
      n_cp := n_cp + 1;
    exception when others then
      n_skip := n_skip + 1; raise warning 'payq batch step 2: skipped % (%)', r.txn, sqlerrm;
    end;
  end loop;
  raise notice 'payq batch step 2: % payments recorded, % skipped', n_cp, n_skip;
exception when others then
  raise warning 'payq batch step 2: stopped (%), nothing from this step was kept', sqlerrm;
end
$s2$;

do $s3$
declare v jsonb;
begin
  perform 1 from public.bank_transaction b
   where b.id = 'f962c202-6ad8-4429-9ed0-8e3b4f49fd32' and b.status = 'pending_coding' and b.direction = 'debit'
     and abs(b.amount) = 250 and b.llc_id = 'LLC-0013' and b.transaction_date = '2026-08-28'
     and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
     and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
   for update;
  if not found then raise warning 'payq batch step 3: skipped (line not as planned)'; return; end if;
  if not exists (select 1 from public.contractor_payment c
                  where c.id = 'c5278622-75e6-42d6-aef4-1af2da675609' and coalesce(c.status, '') <> 'voided'
                    and c.net_amount = 250 and c.llc_id = 'LLC-0013') then
    raise warning 'payq batch step 3: skipped (payment c5278622 not as planned)'; return;
  end if;
  update public.bank_transaction set payee_vendor_id = '0ed87bc1-1165-46cb-9dc0-580c1b4f42f6'
   where id = 'f962c202-6ad8-4429-9ed0-8e3b4f49fd32';
  insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
  values ('f962c202-6ad8-4429-9ed0-8e3b4f49fd32', null, '5913f091-1612-4dd0-ba88-05e26c54a7da', null, 250,
          'Staff pay - payouts 1099 batch Q5 - payment c5278622-75e6-42d6-aef4-1af2da675609');
  v := public.code_transaction('f962c202-6ad8-4429-9ed0-8e3b4f49fd32', null, null, null, false);
  if (v->>'success') is distinct from 'true' then
    raise exception 'code_transaction refused: %', coalesce(v->>'error', v::text);
  end if;
  raise notice 'payq batch step 3: coded';
exception when others then
  raise warning 'payq batch step 3: stopped (%), nothing from this step was kept', sqlerrm;
end
$s3$;

do $s4$
declare
  v_plan jsonb := $p$[{"c":"29cbe94c-955f-4718-ae26-b3bbe536d366","t":"9881462a-748e-4d24-bc32-163d0c09a64b","a":"960","l":"LLC-0007","o":"LLC-0007"},{"c":"4bca3a36-8ff7-4729-9d6e-63f9ce3ee114","t":"aec8250e-3755-4954-a4e6-42a6903d0c61","a":"1600","l":"LLC-0004","o":"LLC-0004"},{"c":"3bdc0886-7239-4f68-bb5d-27e7fee20a44","t":"0fb12245-4df8-497c-b341-8b73a13bde14","a":"1600","l":"LLC-0009","o":"LLC-0009"},{"c":"80564be3-a25a-47b4-8f06-b89d87551fab","t":"52980213-496b-4322-ba0e-ee68680ab86a","a":"1600","l":"LLC-0006","o":"LLC-0006"},{"c":"0c6a4c32-6bd6-4dcb-92cc-4b69c0da69d9","t":"16067172-3f12-41c3-8b7a-cd2455d25b3e","a":"1600","l":"LLC-0007","o":"LLC-0007"},{"c":"29238b86-40bc-46af-9985-bccef514fe4d","t":"b8fbebf0-da6b-498a-b773-d4d78e113171","a":"640","l":"LLC-0007","o":"LLC-0007"},{"c":"4952e749-12f5-41d0-a330-622af2d88de1","t":"b4adb8bc-f3bd-4468-a698-b6432ce6bb78","a":"480","l":"LLC-0010","o":"LLC-0010"},{"c":"e48480b3-b4b2-429d-b7b2-19d3aa0b5cdc","t":"30b065ca-fa75-49fb-9cbb-f99bfbc3354f","a":"160","l":"LLC-0005","o":"LLC-0005"},{"c":"aaa88b7b-2cbb-4662-bc53-27a9fc30ed70","t":"5bda10b5-a357-4d05-8c67-cf343bfb1da2","a":"320","l":"LLC-0001","o":"LLC-0001"},{"c":"e452c76f-b695-4db4-ab6e-5322b9e92144","t":"41c7546d-387b-4b13-842a-2006005512d4","a":"1120","l":"LLC-0006","o":"LLC-0006"},{"c":"4120828c-1baf-44ca-b653-960361748001","t":"30714c2f-45cd-4496-9855-570ce05dacf3","a":"2520","l":"LLC-0001","o":"LLC-0001"},{"c":"90ebbd70-85e3-414d-b95a-19c5c703e311","t":"e1b421f9-67e3-4673-9250-0f21da7a4ccb","a":"72","l":"LLC-0003","o":"LLC-0003"},{"c":"dacfc01d-67ae-4840-8298-e5e34f8b24e5","t":"0af15103-29fb-4223-94bf-3f50b137c2d5","a":"560","l":"LLC-0001","o":"LLC-0001"},{"c":"9fe31e05-6e75-465a-afd8-bddc797d21b5","t":"cb0ed803-f71f-4437-b20d-b66cfa5d04e4","a":"320","l":"LLC-0001","o":"LLC-0001"},{"c":"2d7164ba-ccdc-4613-bd4e-b6b897d7ab2a","t":"539efcfb-9b1a-47a5-9c1a-cf8fbe1264fb","a":"320","l":"LLC-0009","o":"LLC-0009"},{"c":"9b52a941-56bb-499e-bef3-f6411496ec26","t":"3ffc4034-e3f0-4355-ba91-6ef66080c2c7","a":"640","l":"LLC-0004","o":"LLC-0004"},{"c":"6fc6f5fd-0096-44db-a913-19b4ce4f80b6","t":"e6649b34-30b4-4f24-9825-d2e19f8233d5","a":"160","l":"LLC-0009","o":"LLC-0009"},{"c":"d48e4e5e-0d92-4378-a087-f27a2d26fcc0","t":"d7706096-e92e-4feb-9ada-a8cd1070e492","a":"480","l":"LLC-0005","o":"LLC-0005"},{"c":"a365e03b-e067-4b6f-99a1-61a0532f6462","t":"86ce6a09-416b-461b-baa9-18bec4cf67a1","a":"2240","l":"LLC-0007","o":"LLC-0007"},{"c":"07eabf97-6133-4e8f-95ee-eab790b5b736","t":"002f5d1c-d48c-4ed5-9e4f-55500e694264","a":"190","l":"LLC-0007","o":"LLC-0007"},{"c":"5cffbcaf-8a2f-4ba4-88b1-c907154e653d","t":"1a0e570e-2bdd-4497-a48e-cc9e9631de68","a":"1600","l":"LLC-0001","o":"LLC-0001"},{"c":"cf5096d0-d07d-4ad3-b550-af80a5166b8e","t":"1ce82a24-fcaf-4b51-980b-f0b860c24079","a":"160","l":"LLC-0010","o":"LLC-0010"},{"c":"9d786b38-a63b-43ff-b609-71e18ab349d6","t":"22171f1a-ffdb-48e1-8511-fbda9726c826","a":"320","l":"LLC-0006","o":"LLC-0006"},{"c":"5c5eb7fc-ec15-42dc-9db2-26975517198d","t":"a38632d6-8c51-452c-8bb6-bd2cb776ad16","a":"320","l":"LLC-0005","o":"LLC-0005"},{"c":"ed861fb5-4ef2-4ca5-aea7-4cd08d2f822c","t":"9fbb67ef-11a6-4fd2-a09c-6e9605b0725c","a":"340","l":"LLC-0010","o":"LLC-0006"},{"c":"048e09d6-a9d9-4852-99c2-5425321aaa04","t":"eccffcb2-819c-45f6-96a2-a4e840b7db36","a":"640","l":"LLC-0001","o":"LLC-0001"},{"c":"6f852c4c-4d7f-4280-9a9a-1e855228178f","t":"2c58b27e-fb8a-449b-8367-86b7006d3a91","a":"680","l":"LLC-0001","o":"LLC-0001"},{"c":"942ff614-e4da-40fb-bc20-20bfd41d76a3","t":"04333abe-fc96-40f4-b779-d0c85001311e","a":"1890","l":"LLC-0001","o":"LLC-0001"},{"c":"e0d52ed3-5094-4160-b906-f2f397e38c0c","t":"920a0d12-1014-482f-a040-32a399d43219","a":"720","l":"LLC-0001","o":"LLC-0001"},{"c":"bf78420b-bb3d-4c78-84ca-dcca93ba6c1a","t":"87718a3a-76db-48ad-88d4-48aac97256ac","a":"160","l":"LLC-0007","o":"LLC-0007"},{"c":"f1dfa0b5-2c92-4ba3-ac42-d60f8211272f","t":"f03efd9e-05e8-47e2-a8f8-cbaabd91a68f","a":"170","l":"LLC-0003","o":"LLC-0003"},{"c":"a1d919d4-964f-4d54-80e8-5aa94d72ae86","t":"e5a0dec6-8f07-43ce-83f7-c9e6a55fd488","a":"170","l":"LLC-0007","o":"LLC-0007"},{"c":"4f1e7646-d392-485d-9ccc-426fda54f036","t":"630463c3-6087-4424-b015-435f806c38f5","a":"640","l":"LLC-0012","o":"LLC-0012"},{"c":"ca3b6d4e-07fb-4291-b1b0-5c92e066e709","t":"73d69a9a-662f-405d-864d-c97807618149","a":"160","l":"LLC-0005","o":"LLC-0005"},{"c":"d0ce1d16-b457-4052-afd4-5cfecc036184","t":"5e755f43-364d-4eeb-94f5-4c8f04c2ce85","a":"1600","l":"LLC-0001","o":"LLC-0001"},{"c":"172b3f84-9fd5-484a-91b8-5f852442bc40","t":"64a7e6f4-a056-4e84-9167-01878bed4878","a":"1920","l":"LLC-0001","o":"LLC-0001"},{"c":"bee26111-fddc-40c7-9a75-5955c912153c","t":"5f0e14a5-15eb-4547-96fd-086e98286bc1","a":"320","l":"LLC-0010","o":"LLC-0010"},{"c":"3ae6caa2-fa8c-4f61-afcf-fbbc5fcdf758","t":"eea285ac-a156-4dd5-a0df-3eebfbe7d79a","a":"640","l":"LLC-0001","o":"LLC-0001"},{"c":"4d30756c-bdc4-445a-a324-4b0a9ad3a186","t":"165e2e99-ab93-4456-a008-92026d248313","a":"1440","l":"LLC-0012","o":"LLC-0012"},{"c":"31ca5cbc-bc91-4511-b974-770327ace521","t":"6482eac4-40dc-47ca-afa5-57bff197d7aa","a":"960","l":"LLC-0009","o":"LLC-0009"},{"c":"f748a016-d9b2-430f-b878-06695ad7fece","t":"053e8478-b759-4c3d-9982-aea6d6d1580c","a":"340","l":"LLC-0001","o":"LLC-0001"},{"c":"1610e2a1-27a6-4bbd-9598-bb805afbb292","t":"59bfa212-2ef2-477f-87c9-2745e1605266","a":"800","l":"LLC-0007","o":"LLC-0007"},{"c":"585a25cb-f20c-499f-9f5a-b4f83132ad69","t":"30d2c224-c8dc-44e4-9aee-9e9e73151eb3","a":"1920","l":"LLC-0010","o":"LLC-0010"},{"c":"378b2794-e753-449d-bd18-62de3c0c8572","t":"75c846c5-a301-46dc-84da-21db9679c7ca","a":"1080","l":"LLC-0001","o":"LLC-0001"},{"c":"4bdc26f9-e7d9-4fce-ae8f-6c9abadec272","t":"54efc22f-2d0a-4df4-877b-fb71afec621d","a":"320","l":"LLC-0001","o":"LLC-0001"},{"c":"bcc5d1f5-6869-4d62-b89a-c79cd51d8b03","t":"1a0ee5f6-454b-43ff-a7ec-ac6205de69b3","a":"320","l":"LLC-0005","o":"LLC-0005"},{"c":"b42a0899-0895-4a82-8fde-d828c5a99cf1","t":"ed4fbec9-fd81-43c8-b4ce-ce1d992e4ede","a":"160","l":"LLC-0003","o":"LLC-0003"},{"c":"a7965464-ca6d-46dc-b777-b89549311106","t":"892ecf7e-4454-4fc3-8319-2ec4bbf094fc","a":"320","l":"LLC-0003","o":"LLC-0003"},{"c":"ba032244-9ca3-4ede-adca-f732b61ec9e4","t":"00ba79ff-3b14-4718-8fbd-db616a01c2fe","a":"2520","l":"LLC-0001","o":"LLC-0001"},{"c":"2af008e9-010d-4ca1-b0b0-1b6b8ec80e8c","t":"cde1ac1a-70d3-42b8-9737-89a2562d8c5a","a":"2240","l":"LLC-0007","o":"LLC-0007"},{"c":"9841c950-9d31-40cd-945c-1b27057e23be","t":"68cf102f-95f6-409b-9733-fba3fe1a306f","a":"960","l":"LLC-0001","o":"LLC-0001"},{"c":"2ced3b8b-a993-42bd-8979-3f27127f7a96","t":"ad115471-524b-4458-94a5-b89631321af6","a":"1700","l":"LLC-0009","o":"LLC-0009"},{"c":"70b44fd8-26be-4c2f-ba30-da0d9cd31726","t":"e7b3132c-ed80-4943-8e67-54bc17624d23","a":"900","l":"LLC-0007","o":"LLC-0007"},{"c":"1098fd58-f527-4dd7-b789-8c5abd0131de","t":"a273201f-af8f-49b8-a81b-1b18c0a49adc","a":"320","l":"LLC-0003","o":"LLC-0003"},{"c":"ee66427e-0286-473c-a2f3-eee8b5bc0e30","t":"c1bc2b01-681b-4d17-bcd4-71d61dcbe72e","a":"340","l":"LLC-0004","o":"LLC-0004"},{"c":"67b3b1ef-7bb3-46d5-9db5-249bc8df31d5","t":"1bbbd9ef-25b2-401d-ad70-dad3bedf32ff","a":"1440","l":"LLC-0010","o":"LLC-0010"},{"c":"9cdf3e7a-b90b-4780-9fd5-2eaebd94287d","t":"de4a25f6-dfd0-4102-b823-418c033076b4","a":"2240","l":"LLC-0013","o":"LLC-0001"},{"c":"b3d64553-89b9-4fd9-a216-47875d88177a","t":"f68db086-ea38-4d4c-9cf9-a7a57198d079","a":"960","l":"LLC-0010","o":"LLC-0010"},{"c":"9569710c-d994-430d-9fa2-16ad2aaffa9d","t":"e29616cb-cfd5-4f8a-8319-1ad6f6610439","a":"360","l":"LLC-0001","o":"LLC-0001"},{"c":"f2ee4d6d-dab9-402d-9ab4-da88f207af09","t":"fd1987db-7e65-4f0e-9c2e-2de2073a087f","a":"640","l":"LLC-0009","o":"LLC-0009"},{"c":"84c7f0b5-e100-49bb-9008-b7e181aa8b48","t":"ca5b4d33-0711-478b-8f9c-31516e92bad5","a":"480","l":"LLC-0003","o":"LLC-0003"},{"c":"fe8db8ac-873b-4095-99a6-c53cfe14d94e","t":"e019ff93-72da-44be-9eae-c5b9e0a4faaf","a":"1440","l":"LLC-0007","o":"LLC-0007"},{"c":"af1654f8-73fd-4ba3-82ad-588d66fc20f3","t":"af782c8a-e9ed-4cde-a0a0-6a24d90ebd5f","a":"1360","l":"LLC-0009","o":"LLC-0009"},{"c":"faad1716-0aab-4231-b538-5e08b89e09fd","t":"6ec0babf-8b60-4bf8-bb0b-7898629a0a66","a":"800","l":"LLC-0001","o":"LLC-0001"},{"c":"243abc76-c80b-4c6a-b9bb-9a026fe2f14e","t":"5d785ad9-1bb8-4296-a1fe-4f55ed2bdd0e","a":"2240","l":"LLC-0001","o":"LLC-0001"},{"c":"3d7177ba-0550-494f-9a69-40bfd0e3ad04","t":"fcabbd02-6b40-4b7f-8f5a-62b00b9740f8","a":"320","l":"LLC-0003","o":"LLC-0003"},{"c":"76370830-9614-4b78-ae8e-fd111e787e25","t":"b5972aa4-c2d6-4006-91ec-4983072ba81f","a":"160","l":"LLC-0010","o":"LLC-0010"},{"c":"c6d0711a-a89d-4f12-a05c-f1aae53d1c9c","t":"12455f65-43a2-4470-a2ea-bfef852254b8","a":"2080","l":"LLC-0009","o":"LLC-0009"},{"c":"e35aae39-0afb-46b6-a2f2-98017a3324b1","t":"642c3206-3cc3-4356-a66d-0ba41e027ba8","a":"480","l":"LLC-0001","o":"LLC-0001"},{"c":"37175ed5-5548-43e7-a28d-a6d1ab3412a0","t":"2b8f1a6c-337f-4c38-a79d-540b3a0c1340","a":"160","l":"LLC-0001","o":"LLC-0001"},{"c":"52e56925-5c54-4035-b27f-539633ad7679","t":"9226ec2d-19ff-4be1-831f-62b6d25f9846","a":"130","l":"LLC-0006","o":"UNASSIGNED"},{"c":"ac192db7-6a94-466c-9b3b-e9a761a3c064","t":"f08444e8-6cac-41a5-bb06-3d552c42b6d5","a":"1980","l":"LLC-0001","o":"LLC-0001"},{"c":"634069ba-7de3-469e-ac05-aea8f75bd96d","t":"95e0fb9f-678f-4e62-b9b6-29c31a5819b1","a":"160","l":"LLC-0001","o":"LLC-0001"},{"c":"a96986be-4a10-44b4-aa8f-e7943a54e16b","t":"665fadbe-9c1a-494b-a42b-c3c972e03f5f","a":"640","l":"LLC-0007","o":"LLC-0007"},{"c":"1909efdd-f63e-4463-8b98-367c9f8247d8","t":"86872163-f89c-4b5c-b3e3-d2b3620a99c6","a":"65","l":"LLC-0009","o":"UNASSIGNED"},{"c":"98630e1f-31fc-44ed-9343-5ee2396a8444","t":"95cec49a-26bd-43fe-bcf2-4701ac4848b3","a":"130","l":"LLC-0010","o":"UNASSIGNED"},{"c":"8da3ea4e-0db7-42d0-9dbb-72e52985ae48","t":"7631e3ca-4dac-4159-9f75-21077f5080f2","a":"2240","l":"LLC-0007","o":"LLC-0007"},{"c":"6828dd28-6ad9-46d0-afc8-e5bc22d74978","t":"d8f040aa-df5c-4984-a530-abc32431e878","a":"1920","l":"LLC-0007","o":"LLC-0007"},{"c":"e084015e-9f09-4a57-af67-df0b0c3c78e7","t":"2fd68ca8-c49a-4c13-95ad-24185bc587f7","a":"680","l":"LLC-0010","o":"LLC-0010"},{"c":"8894d259-bfb7-4d23-b506-d09edf7c96c4","t":"e47a898d-ba62-43fb-8031-f0b3f30a9a55","a":"960","l":"LLC-0001","o":"LLC-0001"},{"c":"c8960674-0251-4832-861b-22c8df7cd403","t":"4f41c84b-5a09-4f1b-ad35-29cdf201fc52","a":"1400","l":"LLC-0009","o":"LLC-0009"},{"c":"ac1a4f70-6bb9-4fc7-8f49-4ae99e9f2506","t":"cda7cefe-dd4e-4de4-80c7-d3fd172a06e1","a":"50","l":"LLC-0001","o":"UNASSIGNED"},{"c":"afc406d1-b827-4d92-8b51-584886ff9e45","t":"3e371a30-fcc7-4769-9249-eabea36a94af","a":"1920","l":"LLC-0001","o":"LLC-0001"},{"c":"8049db44-a77f-4844-8c90-1f863e5f56fb","t":"9204792d-81d8-42be-a617-098992095053","a":"1506","l":"LLC-0010","o":"LLC-0010"},{"c":"8b4b32d2-d52e-43d7-a9a5-124d66be9ba5","t":"93ce4cb9-065b-431a-bfb5-2e230ff85773","a":"146","l":"LLC-0010","o":"LLC-0010"},{"c":"be8a168d-56a4-4b87-831c-c20f98efed69","t":"97e097bf-cb71-4803-965b-e19b28f6b012","a":"2750","l":"LLC-0001","o":"LLC-0001"},{"c":"2413aa62-17df-4867-aca2-594d8c414c14","t":"c9b1e87c-ebf5-46a7-92c6-a70b1858f631","a":"800","l":"LLC-0001","o":"LLC-0001"},{"c":"c6234f61-06f3-4b8c-8ae9-11c8575b4562","t":"cf0946c0-daba-4ea1-8ccf-cc12aac9fcee","a":"1360","l":"LLC-0009","o":"LLC-0009"},{"c":"874c3368-dbec-4f19-b7fc-f5eb59d54f42","t":"f0b6615d-0d11-4a79-82bc-0a790d211a8d","a":"160","l":"LLC-0010","o":"LLC-0010"},{"c":"3062093d-cb46-4cf0-8dc4-ce8d02c777fd","t":"0e14b5e4-2201-471e-9bdf-71a54c27c933","a":"800","l":"LLC-0010","o":"LLC-0010"},{"c":"43123e2a-649d-4529-8d3f-5a94784aa0eb","t":"78623ed4-717f-433f-9114-7ca9f8b19151","a":"221.07","l":"LLC-0010","o":"LLC-0010"},{"c":"76d5849c-a216-4e09-8f26-4a38c41296d0","t":"f50b80aa-0911-4fef-84f0-818b9772a2ba","a":"160","l":"LLC-0001","o":"LLC-0012"},{"c":"4a55c794-2bf5-41be-a3d6-54c9f1c8ebc0","t":"b254a9f4-d999-4a25-8a7f-5c8ac4e2066a","a":"640","l":"LLC-0007","o":"LLC-0007"},{"c":"1f0af0da-4fe4-4e23-86d0-7860738e33ee","t":"b95d1859-2a07-4f6f-93c5-b9cdc8eefdee","a":"1691.57","l":"LLC-0009","o":"LLC-0009"},{"c":"1bcb0c4e-e544-41e1-83e8-14de4eafbab6","t":"058fd931-c499-4f5c-83ee-9e233be2f06a","a":"160","l":"LLC-0001","o":"LLC-0012"},{"c":"1b1afd57-474a-49e6-9d3c-313065352633","t":"7523e6c8-9380-4f38-b90b-4fe943f74ed3","a":"1120","l":"LLC-0001","o":"LLC-0001"},{"c":"22056607-13de-46a8-86b0-c4a6a423ea8c","t":"574e9eb2-a9ff-4065-82f0-7be5ba475067","a":"2080","l":"LLC-0010","o":"LLC-0010"},{"c":"716afba5-1281-44fb-ba6e-937c91ba8248","t":"366032d9-5bf2-42b3-96c1-a69f8ff3574e","a":"800","l":"LLC-0003","o":"LLC-0003"},{"c":"a316713e-6cdd-4940-9ea4-24eb745e8490","t":"5e860f78-e5c0-49d5-ae27-ac80c42e018c","a":"160","l":"LLC-0001","o":"LLC-0001"},{"c":"a591bac7-cf5b-4737-9a62-5b23bed3bbf0","t":"1b5e22c2-2e75-4b05-900f-20c5a2e9aa74","a":"640","l":"LLC-0009","o":"LLC-0009"},{"c":"45cbdc92-5630-4597-872d-2303052749ae","t":"43c185c1-ce41-4eac-b3e7-648bdda285e8","a":"160","l":"LLC-0010","o":"LLC-0010"},{"c":"5eb22232-b3c3-48b9-80c8-27069ec1ed07","t":"fe227bf6-1c7a-49aa-96ac-49aaeb2574fc","a":"480","l":"LLC-0001","o":"LLC-0001"},{"c":"2b481479-2011-4d63-8d4b-03d2c6cc2064","t":"05b63f34-9749-4814-bfac-00394dc7df93","a":"360","l":"LLC-0010","o":"LLC-0010"},{"c":"465efa5a-2998-45da-9b47-1a1ed99abc24","t":"56142bfa-7e02-4b98-b30b-5b5a0f1f35ba","a":"480","l":"LLC-0009","o":"LLC-0009"},{"c":"603dc3ce-0e15-42f5-95d3-fd33a30a1cee","t":"fe0923a4-8c9c-430d-b69c-9d25dcdc9021","a":"1700","l":"LLC-0009","o":"LLC-0009"},{"c":"a45cede4-11f0-47d1-8e6a-1d81cfbbb56e","t":"7ec54f45-b0ce-43ea-992e-c89452cca181","a":"100","l":"LLC-0001","o":"UNASSIGNED"},{"c":"69bcd5b4-f5ab-4151-9780-4cda5d13c8ec","t":"2bcdd77d-87da-4783-b9bd-29cf7e541786","a":"50","l":"LLC-0001","o":"UNASSIGNED"},{"c":"72fd21a9-cd4f-486d-9ddc-4ffc7bbf14ba","t":"86dce04f-bba7-4415-9372-af29e6a90188","a":"320","l":"LLC-0001","o":"LLC-0008"},{"c":"4bb95d87-d678-4fa1-b3c5-cf1344eea6c1","t":"9deeeec0-b593-4229-8937-55246757f171","a":"2225.05","l":"LLC-0003","o":"LLC-0003"},{"c":"1d4c0608-6a0c-499c-8f2b-bfbbd3b9fbbb","t":"cb99b7cd-70ec-42bc-8506-8fed140bc724","a":"320","l":"LLC-0003","o":"LLC-0003"},{"c":"199c688d-2fcb-4b1c-a759-9e5d8182a929","t":"132a4e6f-1110-4ede-b39c-9b0308fe1817","a":"160","l":"LLC-0005","o":"LLC-0005"},{"c":"0ba1b1e7-188e-4112-a53f-48e6066af595","t":"afd06f05-c25d-4c86-866d-88b05cad059e","a":"2660","l":"LLC-0001","o":"LLC-0001"},{"c":"0af0c783-be51-4525-bfea-7f9efb67cad5","t":"478b915e-da7d-4e4b-9ee9-f4478f7b1e12","a":"2240","l":"LLC-0009","o":"LLC-0009"},{"c":"093be6ea-7e3c-4891-aaf0-390b7fe9b6e2","t":"116a6c80-00a1-41b6-b861-b8afc35ee16a","a":"1020","l":"LLC-0009","o":"LLC-0009"},{"c":"02cfc8ad-8bdd-4051-b7a8-956d5d32dda4","t":"4cd44fc6-edb7-4717-9119-92f6d38c1551","a":"146.06","l":"LLC-0001","o":"LLC-0001"},{"c":"1b99a275-9a41-436c-8a23-30d945b253b6","t":"d1c29315-d9f5-40d1-85fd-aaf6784388c9","a":"960","l":"LLC-0001","o":"LLC-0001"},{"c":"5ffafce7-ad33-4dd9-b9b5-f65d6e9b98ce","t":"681fb007-428e-411f-ae3b-457ad4ea5a06","a":"320","l":"LLC-0001","o":"LLC-0009"},{"c":"1af37a7e-b2ca-48ee-bbeb-7cfafb1cbf80","t":"c190f0dd-bbb1-491c-aa06-539d88992ca9","a":"160","l":"LLC-0003","o":"LLC-0001"},{"c":"ad99fbae-be48-4587-90bb-791deeb651e7","t":"56c423b7-6757-41f2-8b60-dfa533ce87cf","a":"2380","l":"LLC-0007","o":"LLC-0007"},{"c":"9d60b629-3b73-42dc-8725-647a05e17ee0","t":"cb68190a-75ae-424a-80ce-7eea02bf96fb","a":"170","l":"LLC-0009","o":"LLC-0009"},{"c":"c6407565-1ef2-4a12-b9a2-f3bd95ca9108","t":"d0121d47-c97a-45f4-b894-cc7b53acc79b","a":"1700","l":"LLC-0012","o":"LLC-0001"},{"c":"084b12d3-278b-4065-8acb-1a14a0faec94","t":"86704909-528f-4808-8293-6ed95c0c9fe6","a":"480","l":"LLC-0005","o":"LLC-0005"},{"c":"6b92008f-1e33-4906-88bb-b089eb73ee2c","t":"9ea34a38-8f79-43ab-be48-6d72a22f1a28","a":"1270","l":"LLC-0009","o":"LLC-0009"},{"c":"32a35cda-f3e3-470c-8c51-7d09889d7753","t":"fc1ff572-6822-462e-adb8-6eefefa7971c","a":"2010","l":"LLC-0004","o":"LLC-0012"},{"c":"caad19fc-f086-48a6-8dd6-06947a6a889c","t":"840d3e83-764b-40cd-b0c6-50969f7256f4","a":"2160","l":"LLC-0004","o":"LLC-0001"},{"c":"1099972b-3190-48ac-9752-b298f8e48f32","t":"a10cd65e-76d5-40d3-aaf9-dd05c9f3b84e","a":"1220","l":"LLC-0004","o":"LLC-0001"},{"c":"17944a49-1be0-413b-87b5-46c204bffed0","t":"13a0137b-bebf-48b5-a980-bc8494ebee83","a":"2530","l":"LLC-0004","o":"LLC-0012"},{"c":"2fabb06f-d396-4b9e-9f08-99eac6d7b35a","t":"71c57ca4-b892-4325-8faa-742ea3ab9063","a":"360","l":"LLC-0004","o":"UNASSIGNED"},{"c":"bb2b1eac-364f-4ae3-9f45-93430a92b400","t":"60423850-b2ab-4bd0-818e-d46b04e57248","a":"360","l":"LLC-0010","o":"LLC-0010"}]$p$::jsonb;
  r record; b record; c record; n_ok int := 0; n_move int := 0; n_skip int := 0; n int; t numeric; nm int;
  v_method text; v_ref text;
begin
  select count(*), sum((e->>'a')::numeric), count(*) filter (where e->>'l' <> e->>'o')
    into n, t, nm from jsonb_array_elements(v_plan) e;
  if n <> 129 or t <> 117802.75 or nm <> 19 then
    raise warning 'payq batch step 4: plan check failed (% rows, %, % moves), nothing changed', n, t, nm; return;
  end if;
  for r in select (e->>'c')::uuid cp, (e->>'t')::uuid txn, (e->>'a')::numeric amt, e->>'l' bl, e->>'o' ol
             from jsonb_array_elements(v_plan) e loop
    begin
      select * into b from public.bank_transaction x
       where x.id = r.txn and x.direction = 'debit' and abs(x.amount) = r.amt and x.llc_id = r.bl;
      if not found then
        n_skip := n_skip + 1; raise warning 'payq batch step 4: skipped % (bank line not as planned)', r.cp; continue;
      end if;
      select * into c from public.contractor_payment x
       where x.id = r.cp and coalesce(x.status, '') <> 'voided' and x.net_amount = r.amt
         and x.llc_id = r.ol and x.bank_account_id is null
         and x.pay_date between b.transaction_date - 10 and b.transaction_date + 10
       for update;
      if not found then
        n_skip := n_skip + 1; raise warning 'payq batch step 4: skipped % (payment not as planned)', r.cp; continue;
      end if;
      -- this bank line must back exactly one planned payment
      if (select count(*) from jsonb_array_elements(v_plan) e where e->>'t' = r.txn::text) <> 1 then
        n_skip := n_skip + 1; raise warning 'payq batch step 4: skipped % (bank line used twice)', r.cp; continue;
      end if;
      if r.bl <> r.ol and c.check_register_id is not null then
        n_skip := n_skip + 1; raise warning 'payq batch step 4: skipped % (has a check register row, company not moved)', r.cp; continue;
      end if;
      if b.description ilike '%direct pay%' then
        v_method := 'ach'; v_ref := substring(b.description from 'Tran ID ([A-Z0-9]+)');
      elsif b.description ilike '%zelle%' then
        v_method := 'zelle'; v_ref := coalesce(substring(b.description from 'REF # ([A-Z0-9]+)'), substring(b.description from '([0-9]{9,})\s*$'));
      elsif b.check_number is not null then
        v_method := 'check'; v_ref := b.check_number;
      else
        n_skip := n_skip + 1; raise warning 'payq batch step 4: skipped % (cannot read the method)', r.cp; continue;
      end if;
      update public.contractor_payment
         set bank_account_id = b.bank_account_id,
             method = case when coalesce(method, 'other') = 'other' then v_method else method end,
             reference = coalesce(nullif(reference, ''), v_ref),
             llc_id = r.bl,
             notes = btrim(coalesce(notes, '') || ' | Bank details from bank line ' || b.id::text
                     || case when r.bl <> r.ol then ' - company moved from ' || r.ol || ' to ' || r.bl || ' (paid by that company''s bank)' else '' end
                     || ' (payouts 1099 batch Q7)')
       where id = r.cp;
      n_ok := n_ok + 1;
      if r.bl <> r.ol then n_move := n_move + 1; end if;
    exception when others then
      n_skip := n_skip + 1; raise warning 'payq batch step 4: skipped % (%)', r.cp, sqlerrm;
    end;
  end loop;
  raise notice 'payq batch step 4: % stamped (% company moves), % skipped', n_ok, n_move, n_skip;
exception when others then
  raise warning 'payq batch step 4: stopped (%), nothing from this step was kept', sqlerrm;
end
$s4$;

do $s5$
declare v_alloc jsonb;
begin
  perform 1 from public.check_register
   where id = '82ea3772-f147-416f-b462-fb8073a26488' and check_number = '1361' and llc_id = 'LLC-0004'
     and amount = 9000 and status = 'void' and matched_bank_transaction_id is null
   for update;
  if not found then raise warning 'payq batch step 5: skipped (register row not as planned)'; return; end if;
  perform 1 from public.bank_transaction
   where id = 'f3b4e303-a713-4b4c-b74d-cafcab334a88' and llc_id = 'LLC-0004' and check_number = '1361'
     and abs(amount) = 90000 and direction = 'debit';
  if not found then raise warning 'payq batch step 5: skipped (bank line not as planned)'; return; end if;
  if exists (select 1 from public.check_register where matched_bank_transaction_id = 'f3b4e303-a713-4b4c-b74d-cafcab334a88') then
    raise warning 'payq batch step 5: skipped (bank line already matched to a register row)'; return;
  end if;
  select jsonb_agg(jsonb_build_object('notes', 'Investment (consulting fee to the main company)', 'amount', a.amount,
                    'facility_id', a.facility_id, 'resident_id', null, 'expense_category_id', a.expense_category_id) order by a.amount desc, a.facility_id)
    into v_alloc
    from public.transaction_allocation a where a.bank_transaction_id = 'f3b4e303-a713-4b4c-b74d-cafcab334a88';
  if v_alloc is null or (select sum((x->>'amount')::numeric) from jsonb_array_elements(v_alloc) x) <> 90000 then
    raise warning 'payq batch step 5: skipped (bank line split is not $90,000)'; return;
  end if;
  update public.check_register
     set amount = 90000, status = 'cleared', voided_at = null, voided_reason = null,
         matched_bank_transaction_id = 'f3b4e303-a713-4b4c-b74d-cafcab334a88', matched_at = now(),
         allocations = v_alloc,
         memo = btrim(coalesce(memo, '') || ' - corrected per leadership decision: the bank paid check 1361 for $90,000 on 8/17 (consulting fee to the main company); the $9,000 void entry was wrong')
   where id = '82ea3772-f147-416f-b462-fb8073a26488';
  raise notice 'payq batch step 5: check 1361 corrected';
exception when others then
  raise warning 'payq batch step 5: stopped (%), nothing from this step was kept', sqlerrm;
end
$s5$;

do $s6$
declare
  c_pay constant uuid := 'e0c93c97-8ee4-4da9-a527-f81d7ae03a2a';
  c_inv constant uuid := '03eb2bb5-789e-43dc-a3b4-3c1acffd1e2b';
  c_dep constant uuid := 'ff50b6c5-6394-4b68-98d2-0d4126c06332';
  c_ret constant uuid := 'e5e79529-dfd6-425d-a87b-a4bac56b5f4a';
  v_reason text := 'returned unpaid 09/16/2026 (returned by the bank) - no redeposit found';
  v jsonb;
begin
  perform 1 from public.accounting_payment p
   where p.id = c_pay and p.amount = 1444.07 and coalesce(p.is_soft_deleted, false) = false
     and coalesce(p.payment_kind, 'care') = 'care' and p.cascaded_from_payment_id is null
     and p.invoice_id = c_inv and p.bank_transaction_id = c_dep and p.reference_number = '168'
     and not exists (select 1 from public.accounting_payment c where c.cascaded_from_payment_id = p.id)
     and not exists (select 1 from public.returned_payment_event e where e.payment_id = p.id)
   for update;
  if not found then raise warning 'payq batch step 6: skipped (payment changed since the plan)'; return; end if;
  perform 1 from public.accounting_invoice i
   where i.id = c_inv and i.total = 1444.07 and i.amount_paid = 1444.07 and i.balance = 0 and i.status = 'paid'
     and coalesce(i.credits_applied, 0) = 0 and coalesce(i.write_offs_applied, 0) = 0
     and coalesce(i.is_soft_deleted, false) = false and i.llc_id = 'LLC-0004'
   for update;
  if not found then raise warning 'payq batch step 6: skipped (invoice changed since the plan)'; return; end if;
  if (select count(*) from public.accounting_payment where invoice_id = c_inv and coalesce(is_soft_deleted, false) = false) <> 1 then
    raise warning 'payq batch step 6: skipped (other payments on the invoice)'; return;
  end if;
  perform 1 from public.bank_transaction b
   where b.id = c_ret and b.llc_id = 'LLC-0004' and b.amount = 1444.07 and b.direction = 'debit'
     and b.status = 'pending_coding' and b.transaction_date = '2026-09-16'
     and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
     and not exists (select 1 from public.bank_returned_item r where r.return_txn_id = b.id)
   for update;
  if not found then raise warning 'payq batch step 6: skipped (return bank line changed since the plan)'; return; end if;

  update public.accounting_payment
     set is_soft_deleted = true, soft_deleted_at = now(), soft_deleted_by = 'System', soft_deleted_reason = v_reason,
         notes = btrim(coalesce(notes, '') || E'\n' ||
                 format('[VOIDED %s by System: %s]', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), v_reason))
   where id = c_pay;

  insert into public.returned_payment_event (payment_id, resident_id, invoice_id, return_date, reason_code, note,
                                             reversed_payment_ids, reversed_amount, fee_amount, fee_line_item_id,
                                             resend_queued, created_by)
  select p.id, p.resident_id, p.invoice_id, date '2026-09-16', 'other',
         'Bank: deposited item returned unpaid 9/16. No redeposit found in the bank. Amount is owed again.',
         array[p.id], 1444.07, null, null, false, null
    from public.accounting_payment p where p.id = c_pay;

  update public.accounting_invoice
     set amount_paid = 0, balance = 1444.07, status = 'overdue', last_edited_at = now(),
         notes = btrim(coalesce(notes, '') || E'\n' || '[payouts 1099 batch Q6: check 168 for $1,444.07 returned unpaid 09/16/2026, no redeposit found; amount owed again]')
   where id = c_inv;

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
  select p.resident_id::text, 'Payment', p.id::text, 'payment_returned',
         'Payment of $1444.07 returned (returned by the bank) on 09/16/2026; 1 row(s) reversed. No returned check fee.', 'System', now()
    from public.accounting_payment p where p.id = c_pay;

  insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
  values (c_ret, (select facility_id from public.accounting_invoice where id = c_inv), 'dbf245ff-4f74-4175-807a-af513fed20c5', null, 1444.07,
          'Returned deposit item - check 168 from the 9/15 deposit returned unpaid - payouts 1099 batch Q6');
  v := public.code_transaction(c_ret, null, null, null, false);
  if (v->>'success') is distinct from 'true' then
    raise exception 'code_transaction failed: %', v;
  end if;

  insert into public.bank_returned_item (return_txn_id, deposit_txn_id, return_date, reason_code, note,
                                         returned_payment_ids, already_returned_payment_ids, returned_amount,
                                         deposit_recoded, return_prior_allocations, deposit_prior_allocations,
                                         deposit_prior_status, created_by)
  values (c_ret, c_dep, date '2026-09-16', 'other', 'Recorded by payouts 1099 batch Q6 (no redeposit found)',
          array[c_pay], '{}'::uuid[], 1444.07, false, '[]'::jsonb, '[]'::jsonb,
          (select status from public.bank_transaction where id = c_dep), null);

  raise notice 'payq batch step 6: returned check recorded';
exception when others then
  raise warning 'payq batch step 6: stopped (%), nothing from this step was kept', sqlerrm;
end
$s6$;

do $s7$
declare r record; v jsonb; n_ok int := 0;
begin
  for r in select * from (values
      ('7044b6c7-f0a6-4b6f-af50-25ab9c94838d'::uuid, 41.73::numeric, date '2026-08-24'),
      ('a1a97e6b-272d-437f-8c39-579efcd2b1c6'::uuid, 18.09::numeric, date '2026-10-05')) x(txn, amt, d)
  loop
    begin
      perform 1 from public.bank_transaction b
       where b.id = r.txn and b.llc_id = 'LLC-0013' and b.direction = 'debit' and abs(b.amount) = r.amt
         and b.transaction_date = r.d and b.status = 'pending_coding' and b.description ilike '%zelle%'
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
       for update;
      if not found then raise exception 'line changed since the plan'; end if;
      update public.bank_transaction set payee_vendor_id = '0ed87bc1-1165-46cb-9dc0-580c1b4f42f6' where id = r.txn;
      insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
      values (r.txn, null, '0ad05551-2657-4bd9-9d77-a93123ed813a', null, r.amt,
              'Staff reimbursement (not 1099) per leadership decision - payouts 1099 batch Q5');
      v := public.code_transaction(r.txn, null, null, null, false);
      if (v->>'success') is distinct from 'true' then raise exception 'code_transaction failed: %', v; end if;
      n_ok := n_ok + 1;
    exception when others then
      raise warning 'payq batch step 7: line % skipped (%)', r.txn, sqlerrm;
    end;
  end loop;
  raise notice 'payq batch step 7: % of 2 reimbursement lines coded', n_ok;
exception when others then
  raise warning 'payq batch step 7: stopped (%), nothing from this step was kept', sqlerrm;
end
$s7$;

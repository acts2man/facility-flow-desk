-- 2026 bank coding, batch B11: Jan-Oct 2026 uncoded bank debits
-- whose check images (read in the bank) explain them. 10 bank lines, $16689,
-- 31 allocation rows. Nothing here pays anyone or changes a 1099 total.
-- 920: four checks a licensee was paid by the company they are licensee for
--   (owner draw by the standing rule; not 1099). The check images were read.
-- 560: one check to the management company with memo "Investment"
--   (consulting fee by the standing rule).
-- 520: one state licensing fee check and four small staff screening costs
--   (live scan, TB test, health screening) shown on the check images.
-- Every line is split by resident census for its month, remainder on the
-- largest home, as in B2-B10.
-- A line is coded only if it is still an uncoded debit with the same amount and
-- company, no allocation and no payment. code_transaction checks the split and
-- marks it coded. A line that fails is skipped with a warning. Ids only. Never
-- fails the deploy. Re-running codes nothing new.
-- Undo: supabase/rollbacks/20261231205500_rollback_bank_coding_2026_batch_b11.sql
do $mig$
declare
  v_plan jsonb := $plan$[
{"t":"a53548a0-0b20-477b-a627-849a438b7c53","l":"LLC-0001","a":"2200","p":[{"f":"d7f27084-3d7e-46de-bc6a-2166a1e8c15c","a":"1100.00","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #20: 12 of 24 residents (2026-01) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"df1ccc79-5604-445d-b804-bdac3b56adc7","a":"550.00","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #5: 6 of 24 residents (2026-01) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"edb9aad7-684d-4a6a-bbda-0fe854d9a463","a":"550.00","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #15: 6 of 24 residents (2026-01) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"}]},
{"t":"bcf65aad-0aec-46cf-9381-b60eddc8aa65","l":"LLC-0001","a":"4000","p":[{"f":"d7f27084-3d7e-46de-bc6a-2166a1e8c15c","a":"1920.00","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #20: 12 of 25 residents (2026-10) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"df1ccc79-5604-445d-b804-bdac3b56adc7","a":"1120.00","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #5: 7 of 25 residents (2026-10) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"edb9aad7-684d-4a6a-bbda-0fe854d9a463","a":"960.00","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #15: 6 of 25 residents (2026-10) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"}]},
{"t":"06182493-fd26-4154-ad8c-8bafb5499726","l":"LLC-0003","a":"1000","p":[{"f":"166ea0df-3c5f-4b19-888f-31013c77e12c","a":"285.73","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #17: 6 of 21 residents (2026-09) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"7feffb08-9314-4cff-9ba5-c15422b500b2","a":"285.71","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #13: 6 of 21 residents (2026-09) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"4f7a2623-9014-45c4-b5d0-11dab8ad4d23","a":"238.09","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #9: 5 of 21 residents (2026-09) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"19cab6ac-b9bc-4880-9b58-ece28b0a1fe5","a":"190.47","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #12: 4 of 21 residents (2026-09) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"}]},
{"t":"bf2572b1-0c91-4de3-b745-650ef979c37f","l":"LLC-0004","a":"1000","p":[{"f":"e0c26237-b796-4fd8-8a3f-782647bca9ed","a":"352.95","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #22: 6 of 17 residents (2026-10) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"8c749002-251a-4a7c-8bf5-0f501f62dea8","a":"352.94","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #4: 6 of 17 residents (2026-10) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"},{"f":"ba9443d6-b22f-49b7-ad5f-33029cc39e7c","a":"294.11","k":"9b7d5840-416c-4bf7-9aed-bac051e23d08","s":null,"n":"2026 bank coding batch B11 - census split #21: 5 of 17 residents (2026-10) - check image: licensee paid by the company they are licensee for (owner draw, not 1099)"}]},
{"t":"8f3623ca-c702-436f-a21a-2735eb6d8a7d","l":"LLC-0010","a":"7500","p":[{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"2647.07","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","s":null,"n":"2026 bank coding batch B11 - census split #24: 6 of 17 residents (2026-04) - check image: payable to the management company, memo Investment (consulting fee)"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"2647.05","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","s":null,"n":"2026 bank coding batch B11 - census split #25: 6 of 17 residents (2026-04) - check image: payable to the management company, memo Investment (consulting fee)"},{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"2205.88","k":"eb9190f4-f87a-4a72-bf8f-77023564bb66","s":null,"n":"2026 bank coding batch B11 - census split #7: 5 of 17 residents (2026-04) - check image: payable to the management company, memo Investment (consulting fee)"}]},
{"t":"ebca1d87-7fc9-440c-bd9a-a3e45b491074","l":"LLC-0007","a":"500","p":[{"f":"4530c7c8-bda0-4245-aa5d-d2f5d448a8bf","a":"214.29","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #27: 6 of 14 residents (2026-10) - check image: state licensing agency facility fee"},{"f":"2e08ac8e-735f-421e-a2ed-3ee02fe905a7","a":"178.57","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #6: 5 of 14 residents (2026-10) - check image: state licensing agency facility fee"},{"f":"5244396a-034c-42e9-b09c-8fa7cb780dc8","a":"107.14","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #26: 3 of 14 residents (2026-10) - check image: state licensing agency facility fee"}]},
{"t":"24f41790-53e2-435d-bdc8-407b82a3dc5a","l":"LLC-0001","a":"127","p":[{"f":"d7f27084-3d7e-46de-bc6a-2166a1e8c15c","a":"63.50","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #20: 12 of 24 residents (2026-01) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"df1ccc79-5604-445d-b804-bdac3b56adc7","a":"31.75","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #5: 6 of 24 residents (2026-01) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"edb9aad7-684d-4a6a-bbda-0fe854d9a463","a":"31.75","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #15: 6 of 24 residents (2026-01) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"}]},
{"t":"61d6092c-375b-4046-b0b7-c3eb97ed2396","l":"LLC-0006","a":"144","p":[{"f":"e4a9d097-b679-43d1-acb4-37be5e262d34","a":"68.88","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #28: 11 of 23 residents (2026-01) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"33adb4fb-e4ef-465a-8483-41d81a08410a","a":"37.56","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #29: 6 of 23 residents (2026-01) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"ebf47aef-5504-4508-885a-2b23a82b0018","a":"37.56","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #16: 6 of 23 residents (2026-01) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"}]},
{"t":"ce0bcff7-8f9c-4399-a212-79c091416229","l":"LLC-0012","a":"134","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"54.61","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #23: 11 of 27 residents (2026-09) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"49.62","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #14: 10 of 27 residents (2026-09) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"29.77","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #18: 6 of 27 residents (2026-09) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"}]},
{"t":"52b5d5a6-0303-4765-bc6b-3d4b456525dc","l":"LLC-0012","a":"84","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"34.23","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #23: 11 of 27 residents (2026-09) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"31.11","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #14: 10 of 27 residents (2026-09) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"18.66","k":"dbe27a3a-0d7d-4b33-93c7-135720d4d817","s":null,"n":"2026 bank coding batch B11 - census split #18: 6 of 27 residents (2026-09) - check image: staff live scan / TB / health screening cost or reimbursement (not pay, not 1099)"}]}
]$plan$::jsonb;
  r record;
  v jsonb;
  n_coded int := 0;
  n_skip int := 0;
  n_lines int;
  n_parts int;
  v_total numeric;
  v_done_lines int;
  v_done_total numeric;
begin
  select count(*), sum((e->>'a')::numeric), sum(jsonb_array_length(e->'p'))
    into n_lines, v_total, n_parts
    from jsonb_array_elements(v_plan) e;
  if n_lines <> 10 or v_total <> 16689 or n_parts <> 31 then
    raise warning 'coding batch B11: plan check failed (% lines, %, % parts), nothing changed', n_lines, v_total, n_parts;
    return;
  end if;

  for r in select (e->>'t')::uuid as txn, e->>'l' as llc, (e->>'a')::numeric as amt, e->'p' as parts
             from jsonb_array_elements(v_plan) e loop
    begin
      perform 1 from public.bank_transaction b
       where b.id = r.txn and b.status = 'pending_coding' and b.direction = 'debit'
         and abs(b.amount) = r.amt and b.llc_id = r.llc
         and not exists (select 1 from public.transaction_allocation a where a.bank_transaction_id = b.id)
         and not exists (select 1 from public.accounting_payment p where p.bank_transaction_id = b.id)
       for update;
      if not found then
        n_skip := n_skip + 1;
        raise warning 'coding batch B11: skipped % (no longer an uncoded debit as planned)', r.txn;
        continue;
      end if;

      insert into public.transaction_allocation (bank_transaction_id, facility_id, expense_category_id, staff_id, amount, notes)
      select r.txn, (p->>'f')::uuid, (p->>'k')::uuid, (p->>'s')::uuid, (p->>'a')::numeric, p->>'n'
        from jsonb_array_elements(r.parts) p;

      v := public.code_transaction(r.txn, null, null, null, false);
      if (v->>'success') is distinct from 'true' then
        raise exception 'code_transaction refused: %', coalesce(v->>'error', v::text);
      end if;
      n_coded := n_coded + 1;
    exception when others then
      n_skip := n_skip + 1;
      raise warning 'coding batch B11: skipped % (%)', r.txn, sqlerrm;
    end;
  end loop;

  select count(distinct a.bank_transaction_id), sum(a.amount)
    into v_done_lines, v_done_total
    from public.transaction_allocation a
   where a.notes like '2026 bank coding batch B11 -%';
  raise notice 'coding batch B11: coded % now, skipped %; lines carrying B11 notes % (%)', n_coded, n_skip, v_done_lines, v_done_total;
end
$mig$;

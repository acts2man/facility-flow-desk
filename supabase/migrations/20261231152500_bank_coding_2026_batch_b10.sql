-- 2026 bank coding, batch B10: Jan-Oct 2026 uncoded bank debits that the CRM
-- or the matching bank line already explains. 13 bank lines, $12529,
-- 33 allocation rows. Nothing here pays anyone or changes a 1099 total.
-- 900: five LLC-0010 lines that sent a resident's misdirected deposits on to
--   LLC-0013; each has the matching ACH credit in LLC-0013's bank data (same
--   amount, sender description dated the same day). Marked intercompany, not an
--   expense; split by census like earlier 900 lines at home companies.
-- 225 / 240 / 150: checks the CRM check register already records, matched to
--   this bank line, with this category (appliances; transportation with its
--   recorded payment and worker; a loan advance tracked in staff loans).
-- Three appliance checks name the street of a home of the same company and go
-- to that home; the rest are split by resident census for the line's month,
-- remainder on the largest home, as in B2-B9.
-- A line is coded only if it is still an uncoded debit with the same amount and
-- company, no allocation and no payment. code_transaction checks the split and
-- marks it coded. A line that fails is skipped with a warning. Ids only. Never
-- fails the deploy. Re-running codes nothing new.
-- Undo: supabase/rollbacks/20261231152500_rollback_bank_coding_2026_batch_b10.sql
do $mig$
declare
  v_plan jsonb := $plan$[
{"t":"9ea38332-35e9-4337-9104-fd79dfef9339","l":"LLC-0010","a":"3751","p":[{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"1406.64","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #7: 6 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"1172.18","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #24: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"1172.18","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #25: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"}]},
{"t":"59cdeae4-117c-4703-9382-ff1f49513912","l":"LLC-0010","a":"749","p":[{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"280.88","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #7: 6 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"234.06","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #24: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"234.06","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #25: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"}]},
{"t":"fce69fba-f754-4048-9758-ce87f070a3b1","l":"LLC-0010","a":"749","p":[{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"280.88","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #7: 6 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"234.06","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #24: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"234.06","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #25: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"}]},
{"t":"96628150-2e26-4df0-9301-ca8ba42b6561","l":"LLC-0010","a":"3751","p":[{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"1406.64","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #7: 6 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"1172.18","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #24: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"1172.18","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #25: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"}]},
{"t":"a37d5b08-5867-4cd5-9b8f-c7944ccfdd8d","l":"LLC-0010","a":"749","p":[{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"280.88","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #7: 6 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"234.06","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #24: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"234.06","k":"bc404ba0-2dc5-4941-a231-2679440c3d9f","s":null,"n":"2026 bank coding batch B10 - census split #25: 5 of 16 residents (2026-07) - intercompany transfer: deposit for a resident of another company sent on to Sacramento Senior Care; the matching ACH credit is in the LLC-0013 bank data"}]},
{"t":"d2f0adef-06de-473d-9232-6abc06e88001","l":"LLC-0010","a":"180","p":[{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"63.54","k":"4f73c032-3eaa-41b7-ba72-65777c5b15f2","s":null,"n":"2026 bank coding batch B10 - census split #24: 6 of 17 residents (2026-04) - check register record (appliance), category 225"},{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"63.52","k":"4f73c032-3eaa-41b7-ba72-65777c5b15f2","s":null,"n":"2026 bank coding batch B10 - census split #25: 6 of 17 residents (2026-04) - check register record (appliance), category 225"},{"f":"479f5fa0-b084-4488-9a04-75c1a29e30af","a":"52.94","k":"4f73c032-3eaa-41b7-ba72-65777c5b15f2","s":null,"n":"2026 bank coding batch B10 - census split #7: 5 of 17 residents (2026-04) - check register record (appliance), category 225"}]},
{"t":"2f9388b8-240d-42c0-a9f4-acedd6424e96","l":"LLC-0010","a":"180","p":[{"f":"0df788e6-131c-4e3e-bbec-31ba29c43026","a":"180","k":"4f73c032-3eaa-41b7-ba72-65777c5b15f2","s":null,"n":"2026 bank coding batch B10 - home #24 - check register record (appliance), memo names the street of home #24"}]},
{"t":"b3f45263-011e-46a5-9899-d9c13350cc6e","l":"LLC-0010","a":"280","p":[{"f":"73b2db90-3961-4e3e-9df7-3289eb0c9412","a":"280","k":"4f73c032-3eaa-41b7-ba72-65777c5b15f2","s":null,"n":"2026 bank coding batch B10 - home #25 - check register record (appliance), memo names the street of home #25"}]},
{"t":"ddf0b4cc-84d9-47c6-924e-e67d12bb7da4","l":"LLC-0012","a":"180","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"180","k":"4f73c032-3eaa-41b7-ba72-65777c5b15f2","s":null,"n":"2026 bank coding batch B10 - home #23 - check register record (washer), memo names the street of home #23"}]},
{"t":"3a585dd4-c5bc-4475-b491-c0a2ec1ae092","l":"LLC-0012","a":"260","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"130.01","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"422c7f7c-aef4-47dd-88c5-69e988b5f226","n":"2026 bank coding batch B10 - census split #23: 14 of 28 residents (2026-03) - check register record (transportation) and its recorded payment"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"74.28","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"422c7f7c-aef4-47dd-88c5-69e988b5f226","n":"2026 bank coding batch B10 - census split #14: 8 of 28 residents (2026-03) - check register record (transportation) and its recorded payment"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"55.71","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"422c7f7c-aef4-47dd-88c5-69e988b5f226","n":"2026 bank coding batch B10 - census split #18: 6 of 28 residents (2026-03) - check register record (transportation) and its recorded payment"}]},
{"t":"0b4da3e8-b6dc-459f-9fdb-74c22767f2f1","l":"LLC-0012","a":"450","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"225.01","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"84927249-cebb-4c5c-bcbd-e35cadf1ea67","n":"2026 bank coding batch B10 - census split #23: 14 of 28 residents (2026-03) - check register record (transportation) and its recorded payment"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"128.57","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"84927249-cebb-4c5c-bcbd-e35cadf1ea67","n":"2026 bank coding batch B10 - census split #14: 8 of 28 residents (2026-03) - check register record (transportation) and its recorded payment"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"96.42","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"84927249-cebb-4c5c-bcbd-e35cadf1ea67","n":"2026 bank coding batch B10 - census split #18: 6 of 28 residents (2026-03) - check register record (transportation) and its recorded payment"}]},
{"t":"88825a5f-0042-4751-a9a2-865d82836b9f","l":"LLC-0012","a":"250","p":[{"f":"9dc95263-0e93-4909-ac53-c881b802c542","a":"112.08","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"84927249-cebb-4c5c-bcbd-e35cadf1ea67","n":"2026 bank coding batch B10 - census split #23: 13 of 29 residents (2026-05) - check register record (transportation) and its recorded payment"},{"f":"383e4806-a2bf-4a24-8ec8-0742db9f2762","a":"86.20","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"84927249-cebb-4c5c-bcbd-e35cadf1ea67","n":"2026 bank coding batch B10 - census split #14: 10 of 29 residents (2026-05) - check register record (transportation) and its recorded payment"},{"f":"221e0f84-ad9f-4ed7-8a70-827f6d5a5ebc","a":"51.72","k":"b153747b-cf14-4004-9bcb-fbd950b669d1","s":"84927249-cebb-4c5c-bcbd-e35cadf1ea67","n":"2026 bank coding batch B10 - census split #18: 6 of 29 residents (2026-05) - check register record (transportation) and its recorded payment"}]},
{"t":"799e0815-6d61-4537-8218-b588fd6e42cb","l":"LLC-0007","a":"1000","p":[{"f":"4530c7c8-bda0-4245-aa5d-d2f5d448a8bf","a":"461.55","k":"6f40f46d-2dca-4552-bda5-29388fc47561","s":"b33041cf-aeed-4873-933d-60530080ab89","n":"2026 bank coding batch B10 - census split #27: 6 of 13 residents (2026-08) - check register record: loan advance, tracked in staff loans"},{"f":"2e08ac8e-735f-421e-a2ed-3ee02fe905a7","a":"307.69","k":"6f40f46d-2dca-4552-bda5-29388fc47561","s":"b33041cf-aeed-4873-933d-60530080ab89","n":"2026 bank coding batch B10 - census split #6: 4 of 13 residents (2026-08) - check register record: loan advance, tracked in staff loans"},{"f":"5244396a-034c-42e9-b09c-8fa7cb780dc8","a":"230.76","k":"6f40f46d-2dca-4552-bda5-29388fc47561","s":"b33041cf-aeed-4873-933d-60530080ab89","n":"2026 bank coding batch B10 - census split #26: 3 of 13 residents (2026-08) - check register record: loan advance, tracked in staff loans"}]}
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
  if n_lines <> 13 or v_total <> 12529 or n_parts <> 33 then
    raise warning 'coding batch B10: plan check failed (% lines, %, % parts), nothing changed', n_lines, v_total, n_parts;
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
        raise warning 'coding batch B10: skipped % (no longer an uncoded debit as planned)', r.txn;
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
      raise warning 'coding batch B10: skipped % (%)', r.txn, sqlerrm;
    end;
  end loop;

  select count(distinct a.bank_transaction_id), sum(a.amount)
    into v_done_lines, v_done_total
    from public.transaction_allocation a
   where a.notes like '2026 bank coding batch B10 -%';
  raise notice 'coding batch B10: coded % now, skipped %; lines carrying B10 notes % (%)', n_coded, n_skip, v_done_lines, v_done_total;
end
$mig$;

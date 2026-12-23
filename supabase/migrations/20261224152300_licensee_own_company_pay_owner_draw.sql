-- Licensee pay from the licensee's OWN company is an owner draw, not 1099 pay (owner decision 2026-12-23).
-- Sets taxable_1099 = false on exactly 71 payments (2026) paid by LLC-0005, LLC-0007 and LLC-0009
-- to that company's licensee ($106,477.78 before loan deductions). Pay from any OTHER company stays 1099.
-- Nothing else on the rows changes except a dated note. Guarded: if the rows differ in any way from what was
-- read on live 2026-12-23 (count, total, already-flipped, voided), it warns and changes nothing.
do $do$
declare
  v_ids uuid[] := array[
    '011a504c-d3ba-4b8c-8839-8a0869490cc4',
    '0b324db9-f68b-44b4-a20d-94f3bc5d7804',
    '0c129c9e-6d88-4add-a5b9-ca05d26f1996',
    '0c61f095-642e-46df-8c18-de7f62633c35',
    '0dd3e69d-2c40-41a7-abb7-c824e17a58e1',
    '14d9203b-1dca-4afe-bb9e-2de3db1d2e6f',
    '1c5fce17-af60-4346-8b51-231fc7065428',
    '1d140dcf-88c6-4efc-9a2a-87c2f76e1f5b',
    '234a7218-1b2e-4e64-9f20-032148d91403',
    '298d3705-adba-4b47-b822-6ab238008da8',
    '2a89336e-ad63-4c73-9db4-88d043e049bb',
    '2cf7ec17-12b8-454f-a2ea-a4b0bb337061',
    '2ecb9067-2108-45a3-944e-ceefb311d45a',
    '318dbe50-e393-4b42-be44-5105fbd6126a',
    '3dc966e1-c464-45a4-91d0-48b4bb4bee88',
    '406551b4-466d-4dce-b315-594c45d57fb6',
    '415d9921-7116-43e7-8b57-868246e5b5f2',
    '42df755e-e172-446e-b87f-490dcc6e4f27',
    '46e4896a-91bd-4ac2-93ce-f96cf5aa3171',
    '495bff2d-471d-47d9-a358-df098b6a286e',
    '4c2a5af8-96d2-41d4-bfb3-06bd0974674e',
    '4df3fdd6-e743-411d-b00f-894cdf88dbb5',
    '53e63573-7158-44e1-bff6-7ca33ddee2c5',
    '5841b09e-eb79-4600-849c-8d4c57b2dbad',
    '5ea83db1-bbaa-4590-a3db-fdf063371004',
    '5efe485a-4070-4436-acd8-2710b6a37e78',
    '60b5f71c-0752-4e93-8621-bf383e185734',
    '61d5fa1c-5f46-4914-a1b8-7dafd4127999',
    '61e37456-093f-4b83-8ba2-bc3d12d141e1',
    '62d45cc7-41ae-47c2-ba4f-3bc419f670ce',
    '66fba346-c3ef-4866-91ea-2cd45d025f54',
    '6b28a4c7-5bfc-4dfe-a560-ebdfe0dae427',
    '6b593bad-3a09-4743-8355-0bb8b3d95b35',
    '70b44fd8-26be-4c2f-ba30-da0d9cd31726',
    '71382d36-61eb-4997-8811-1ec8d643c05e',
    '7428d084-9131-47f6-b760-ac1250328acb',
    '7ad7adc1-4831-4e4d-8f66-438926d07935',
    '8936948c-bfc6-494b-becd-cf6e1ff1bb17',
    '8a7bcbfd-8b75-4092-8681-8a73d7e9df72',
    '8c79444a-4d4c-47a2-8df1-eca74d5538f4',
    '8d4ba611-66e0-48ef-b42a-e927a8817a9b',
    '8e13792d-a80e-4d7d-884d-a378da38629d',
    '8ec4998e-18ba-405f-92c4-5baa51b4a67b',
    '91a197ce-501b-49c8-9c7d-9229f7b1762a',
    '96bcaa41-593d-426a-82be-07cb582916ab',
    '9e8cb6e2-6efb-4a2a-ab8d-a46aa1bff56f',
    '9f67e305-b48b-4b75-a98f-05c2a1b1da5c',
    'a6140d20-bf3d-479d-b0fa-45e1972b6d77',
    'a7f5f285-de4e-4d55-aaa4-05de3472aff1',
    'a8f2d19c-31e8-4d08-94e6-b60aec9f7de5',
    'af0c89cb-723e-4432-96f8-e1318cb338e0',
    'b0869a0a-c1f7-4438-bcdd-46b09ace7a02',
    'c14c6fb5-5d4d-4a05-a668-9d0875fd3818',
    'c393b8dc-5792-47f7-9dc8-3e5fcaf80ab6',
    'c861f537-6ed3-4cf5-97af-49596ef2fb17',
    'ca3d0e84-28a7-424d-aa73-390f87df3aee',
    'd2f06f96-78e9-42a9-bfa4-59704df042d9',
    'd4964737-4740-4388-be59-52f4fab5c44a',
    'd7c4c2f8-25bf-43ff-a720-064ff55ad973',
    'd7f2bdd9-7743-4915-878b-116afda17844',
    'd9448645-5931-4c71-8ae0-ff4307565802',
    'ddc55798-cb15-4bfb-af26-c2347bc08b1b',
    'df4e2d11-8992-4a88-a336-047a61c4b947',
    'e125eac2-02db-4e41-a0d6-4f12ad8d6534',
    'e1a1ab61-3311-47b4-b274-4091f8782acd',
    'e4115b7b-a778-4e1d-9fc1-18df444edb32',
    'e4ceca01-32db-4f83-849b-ce04f8910226',
    'e632a4d8-3921-442f-8b00-09a0964b19be',
    'e6ec7cb6-00d1-4cf8-9fc0-ed7396d7aa35',
    'f5827bcb-a079-44e3-b938-1de46507913b',
    'f6d349b7-6167-4e63-a12f-33d0fc8e2884'
  ]::uuid[];
  v_n int; v_sum numeric; v_bad int;
begin
  select count(*), coalesce(sum(net_amount + coalesce(loan_deduction, 0)), 0),
         count(*) filter (where status = 'voided' or taxable_1099 is not true
                          or llc_id not in ('LLC-0005','LLC-0007','LLC-0009')
                          or transport_ride_ids is not null
                          or payment_type not in ('contractor_payout','rate_correction')
                          or pay_date < '2026-01-01' or pay_date >= '2027-01-01')
    into v_n, v_sum, v_bad
    from public.contractor_payment where id = any(v_ids);
  if v_n = 71 and v_bad = 71 then
    raise notice 'licensee owner-draw flip: already applied, nothing to do'; return;
  end if;
  if v_n <> 71 or v_bad <> 0 or v_sum <> 106477.78 then
    raise warning 'licensee owner-draw flip skipped: found % rows, % not eligible, total %', v_n, v_bad, v_sum;
    return;
  end if;
  update public.contractor_payment
     set taxable_1099 = false,
         notes = concat_ws(E'\n', nullif(notes, ''),
                 '[2026-12-23] Owner draw: licensee paid by their own company (leadership decision). Not 1099 pay.')
   where id = any(v_ids) and taxable_1099 is true;
  get diagnostics v_n = row_count;
  if v_n <> 71 then
    raise exception 'expected 71 rows updated, got %', v_n;
  end if;
  raise notice 'licensee owner-draw flip: 71 payments set to not-1099 ($106,477.78)';
exception when others then
  raise warning 'licensee owner-draw flip skipped: %', sqlerrm;
end
$do$;

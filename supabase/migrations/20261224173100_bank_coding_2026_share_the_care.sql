-- 2026 bank coding batch B1: Share The Care bed lease payouts (LLC-0013).
-- 29 bank debits Jan 21 - Aug 31 2026 to the receiving account ending 2367, $95,391.81.
-- They are the 29 bed_lease_payout_payment rows for the Share The Care home (same
-- amounts and dates), so they are bed lease facility payouts (260), not contract labor.
--   * 28 lines already coded 320 at company level: allocation moved to 260 + the home.
--   * 1 line still uncoded: one 260 allocation on the home, then code_transaction.
-- Each line is checked first and skipped with a warning if it changed. Never fails the deploy.
do $mig$
declare
  c_260 constant uuid := '2f698a59-9b2c-469e-b3a5-58a6da95437b';
  c_320 constant uuid := '5913f091-1612-4dd0-ba88-05e26c54a7da';
  c_home constant uuid := '500f6775-a60e-4241-92f5-d14d74cc06e5';
  c_note constant text := 'Bed lease payout - Share The Care - 2026 bank coding batch B1';
  r record; v jsonb; n_re int := 0; n_new int := 0; n_skip int := 0;
begin
  if not exists (select 1 from facility where id = c_home and llc_id = 'LLC-0013') then
    raise warning 'batch B1: home not found in LLC-0013, nothing done'; return;
  end if;
  for r in select * from (values
    ('d36c8ef3-ddcc-4438-899e-6262fdaf4254'::uuid, 3082.44::numeric, 'recode'),
    ('f4681209-3579-420a-9160-f6b0939ef3be', 3082.44, 'recode'),
    ('ef36e21f-fcce-433a-bd62-a8fda030db05', 3600.00, 'recode'),
    ('5af2af47-8e04-4e68-967d-d0e76d535a8a', 1500.00, 'recode'),
    ('29d250ed-6cbd-4a48-9fac-1ab503f872bc', 3082.44, 'recode'),
    ('450c301a-0175-4aed-a5c6-2c9290fd3589', 4500.00, 'recode'),
    ('efb6343d-da9e-4b7c-beb5-4421b13ecf3b', 3082.44, 'recode'),
    ('2abcffa7-e94b-4aa9-9c4e-b6cae825d6ee', 2467.74, 'recode'),
    ('57d66a9d-89d6-43ab-85ee-265b52a8440c', 1961.51, 'recode'),
    ('7577f26e-6636-4b76-894a-9c496dabadcb', 4343.60, 'recode'),
    ('856c7c35-6e7a-489a-8b9a-1f173ae0e718', 4500.00, 'new'),
    ('b3b5e6b4-3219-41b8-bf8b-19f46b23d207', 3082.44, 'recode'),
    ('3e051f38-3614-4ecb-878d-929c7924e3e4', 4343.36, 'recode'),
    ('575d423e-392c-457d-99b4-d715871c0713', 3082.44, 'recode'),
    ('72c493bc-424e-4af3-b983-ab2b781c0cc3', 4343.36, 'recode'),
    ('0b0df004-92b6-43c4-be6b-759a475683e9', 3193.55, 'recode'),
    ('743d7f95-c04a-47cf-bc42-d68d559b9589', 725.81, 'recode'),
    ('ffe73477-64f6-4995-b5c5-06abfdfc9d36', 4500.00, 'recode'),
    ('2a69633b-5c84-40c3-b770-a8ad609946ce', 632.00, 'recode'),
    ('76314b77-3f1f-416b-a55a-8cb60e4d4125', 397.73, 'recode'),
    ('d364a391-40a7-4c04-9276-17db31bc04f9', 4343.36, 'recode'),
    ('e114ede9-4f89-4031-b256-d0aa6b009d02', 4500.00, 'recode'),
    ('c6129735-6457-48b0-85f6-e195766bf80a', 4500.00, 'recode'),
    ('7014a799-b4a1-4886-b7dd-9f1a330dfbc1', 3082.44, 'recode'),
    ('8ace03ce-3d95-4090-8262-2a6623b38012', 4343.36, 'recode'),
    ('518f2914-471b-4275-b356-52a511a4bfed', 4500.00, 'recode'),
    ('f4c7d60e-06f6-4bb5-86d2-6aa4e0b0ed04', 4343.36, 'recode'),
    ('52c279e0-46a2-418a-bce9-01662815a241', 3082.44, 'recode'),
    ('00ccbdde-c4b2-4aca-890e-e47bb0b048b2', 3193.55, 'recode')
  ) t(txn, amt, mode) loop
    begin
      if r.mode = 'recode' then
        perform 1 from bank_transaction b
         where b.id = r.txn and b.status = 'coded' and b.direction = 'debit'
           and b.llc_id = 'LLC-0013' and abs(b.amount) = r.amt
           and not exists (select 1 from accounting_payment p where p.bank_transaction_id = b.id)
           and (select count(*) from transaction_allocation a where a.bank_transaction_id = b.id) = 1
           and exists (select 1 from transaction_allocation a where a.bank_transaction_id = b.id
                        and a.expense_category_id = c_320 and a.facility_id is null and a.amount = r.amt)
         for update;
        if not found then raise warning 'batch B1: % changed, skipped', r.txn; n_skip := n_skip + 1; continue; end if;
        update transaction_allocation
           set expense_category_id = c_260, facility_id = c_home,
               notes = coalesce(nullif(notes, '') || ' | ', '') || c_note
         where bank_transaction_id = r.txn and expense_category_id = c_320;
        n_re := n_re + 1;
      else
        perform 1 from bank_transaction b
         where b.id = r.txn and b.status = 'pending_coding' and b.direction = 'debit'
           and b.llc_id = 'LLC-0013' and abs(b.amount) = r.amt
           and not exists (select 1 from transaction_allocation a where a.bank_transaction_id = b.id)
           and not exists (select 1 from accounting_payment p where p.bank_transaction_id = b.id)
         for update;
        if not found then raise warning 'batch B1: % changed, skipped', r.txn; n_skip := n_skip + 1; continue; end if;
        insert into transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
        values (r.txn, c_home, c_260, r.amt, c_note);
        v := public.code_transaction(r.txn, null, null, null, false);
        if coalesce((v->>'success')::boolean, false) is not true then
          raise exception 'code_transaction refused: %', v;
        end if;
        n_new := n_new + 1;
      end if;
    exception when others then
      raise warning 'batch B1: % skipped: %', r.txn, sqlerrm; n_skip := n_skip + 1;
    end;
  end loop;
  raise notice 'batch B1: % recoded, % newly coded, % skipped', n_re, n_new, n_skip;
exception when others then
  raise warning 'batch B1 failed, nothing kept: %', sqlerrm;
end
$mig$;

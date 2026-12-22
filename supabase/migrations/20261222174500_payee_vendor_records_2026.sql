-- Vendor records for five service businesses paid from the bank in 2026
-- (pest control, carpet cleaning, HVAC) that have no CRM record, so their
-- payments can be coded and they can be asked for a W-9 before the 1099-NEC run.
-- Data only: no schema change. Each vendor is skipped (with a NOTICE) when a
-- vendor with the same name, or one of the same bank spellings, already exists.
-- A failure in one row is a WARNING and never fails the deploy.
do $$
declare
  r record;
  v_exists boolean;
begin
  for r in
    select * from (values
      ('6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7001'::uuid, 'Tru Solution Pest Control',
        '["TRU SOLUTION PEST CONTROL","Mark Trusolution Pest Control"]'::jsonb),
      ('6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7002'::uuid, 'Star Bright Carpet Care',
        '["STAR BRIGHT CARPETCARE","Starbright","Starlight Carpet Care"]'::jsonb),
      ('6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7003'::uuid, 'One and One Pest Control',
        '["ONE AND ONE PEST CONTROL","ONE ON ONEPEST CONTROL Accounts"]'::jsonb),
      ('6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7004'::uuid, 'CJ The Bug Guy',
        '["CJ THE BUG GUY"]'::jsonb),
      ('6b0f2a5e-5c1e-4d7a-9a11-2a6f0c1e7005'::uuid, 'Neng HVAC',
        '["NENG HVAC","NENG"]'::jsonb)
    ) t(id, name, aliases)
  loop
    begin
      select exists (
        select 1 from public.vendor v
        where v.id = r.id
           or lower(btrim(v.name)) = lower(r.name)
           or exists (select 1 from jsonb_array_elements_text(coalesce(v.payment_aliases, '[]'::jsonb)) a(x)
                      join jsonb_array_elements_text(r.aliases) b(y) on lower(btrim(a.x)) = lower(btrim(b.y)))
      ) into v_exists;
      if v_exists then
        raise notice 'payee vendor % already exists, skipped', r.name;
        continue;
      end if;
      insert into public.vendor (id, name, display_name, is_1099, form_1099_type, payee_type,
                                 w9_on_file, payment_aliases, active, is_active, notes)
      values (r.id, r.name, r.name, true, 'nec', '1099_contractor', false, r.aliases, true, true,
              'Added 2026-12-22 from 2026 bank payments (System). No W-9 on file yet: '
              || 'request one before the 1099-NEC run (a corporation is not reported).');
    exception when others then
      raise warning 'payee vendor % not added: %', r.name, sqlerrm;
    end;
  end loop;
end $$;

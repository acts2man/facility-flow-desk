-- Draft, pending owner confirmation (which Esther / which card). Adds Esther
-- Waqalala (user_profile id) as a second active receipt contact on card 1563.
-- The existing contact is left as is. Contact details are read from user_profile.
do $$
declare n int;
begin
  insert into public.cardholder_contact
        (cardholder_id, name, email, notification_email, notification_sms, active)
  select 'b8dc0f73-52f5-4590-9ebe-a3c3e12170f9'::uuid,
         trim(u.first_name || ' ' || u.last_name), u.email, true, false, true
    from public.user_profile u
   where u.id = '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de' and u.is_active
     and not exists (select 1 from public.cardholder_contact x
                      where x.cardholder_id = 'b8dc0f73-52f5-4590-9ebe-a3c3e12170f9'
                        and lower(x.email) = lower(u.email));
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'expected 1 new contact, inserted %', n; end if;
end $$;

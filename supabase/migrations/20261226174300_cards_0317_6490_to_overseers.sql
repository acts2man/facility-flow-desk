-- Owner decision 2026-12-24: cards 0317 and 6490 email both people who
-- already share card 9662, not the office. Contacts are copied from the two
-- active 9662 contacts (by id, so no names or addresses here); the office
-- contact on each card is switched off (kept, not deleted).
do $$
declare n int;
begin
  insert into public.cardholder_contact
        (cardholder_id, name, email, phone, notification_email, notification_sms, active)
  select ch.id, c.name, c.email, c.phone, true, false, true
    from public.cardholder_contact c
   cross join (values ('3033cc0a-d252-4ec6-a7a4-a237b3fcd728'::uuid),
                      ('f2189651-59c1-4274-af35-9da356024203'::uuid)) ch(id)
   where c.id in ('7138affe-739f-4a92-b4d7-cd3734bb22e0',
                  '4d6bbb9a-9fa1-4c63-898a-4da7f6c98971')
     and c.active
     and not exists (select 1 from public.cardholder_contact x
                      where x.cardholder_id = ch.id
                        and lower(x.email) = lower(c.email));
  get diagnostics n = row_count;
  if n <> 4 then raise exception 'expected 4 new contacts, inserted %', n; end if;

  update public.cardholder_contact set active = false, updated_at = now()
   where id in ('e340ab27-84dc-4b22-886b-bea4492c132f',
                '8b11b8c7-36bb-4ce1-8fd6-832173cae9a0');
  get diagnostics n = row_count;
  if n <> 2 then raise exception 'expected 2 office contacts, updated %', n; end if;
end $$;

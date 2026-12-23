-- Card holders: two LLC-0006 cards move from the office mailbox to the
-- Administrator Overseer who carries them (owner decision 2026-12-23).
-- Data only. The person's name and email are read from her staff row (by id);
-- nothing personal is typed into this file. Rows are named by exact id and only
-- change while the card's contact is still the generic 'Office' entry, so the
-- file does nothing if someone already edited them. Nothing is deleted.

do $$
declare
  v_name  text;
  v_email text;
begin
  select s.first_name || ' ' || s.last_name, s.contact_email
    into v_name, v_email
    from public.staff s
   where s.id = 'a5b3b94a-024c-4cd5-ae62-08cf0a5ae937'
     and s.role = 'administrator_overseer';

  if v_email is null or btrim(v_email) = '' or v_name is null then
    raise warning 'card_holders_to_overseers: staff row missing or has no email; nothing changed';
    return;
  end if;

  update public.card_holder ch
     set card_nickname = v_name, updated_at = now()
   where ch.id in ('46af387a-7f8a-4382-a737-678b6a6b329d', 'db4050a0-044b-427d-89ae-32934cfef780')
     and exists (select 1 from public.cardholder_contact c
                  where c.cardholder_id = ch.id and c.name = 'Office');

  update public.cardholder_contact
     set name = v_name, email = v_email, updated_at = now()
   where id in ('fb2d3927-31d0-4057-9083-7df375d83a96', 'e2bad6b6-af80-4449-a8f3-485cdbd0ec4b')
     and name = 'Office';
end $$;

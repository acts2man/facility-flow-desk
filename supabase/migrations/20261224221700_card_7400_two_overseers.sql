-- Card 7400 (Legacy Senior Care, LLC-0007) gets two contacts: the two
-- Administrator Overseers of that company's homes (owner decision 2026-12-23).
-- Each receipt email goes to both; whoever made the charge attaches the receipt.
-- Data only. Names and emails are read from the staff rows (by id); nothing
-- personal is typed here. Adds a contact only when that card has no contact
-- with that email yet, so a re-run or an earlier hand edit changes nothing.
-- Nothing is updated or deleted.
do $$
declare r record;
begin
  if not exists (select 1 from public.card_holder where id = 'ea9c0d56-da3a-4a8e-9e44-42806d46d11e') then
    raise warning 'card_7400_two_overseers: card row missing; nothing changed';
    return;
  end if;
  for r in
    select s.first_name || ' ' || s.last_name as nm, btrim(s.contact_email) as em
      from public.staff s
     where s.id in ('0482fc73-d219-4f2e-b7b2-02219ca3eecf', 'a9642f3c-7a9c-49a6-add8-3922296912b7')
       and s.role = 'administrator_overseer'
  loop
    if r.em is null or r.em = '' then
      raise warning 'card_7400_two_overseers: a staff row has no email; skipped';
      continue;
    end if;
    insert into public.cardholder_contact (cardholder_id, name, email, notification_email, active)
    select 'ea9c0d56-da3a-4a8e-9e44-42806d46d11e', r.nm, r.em, true, true
     where not exists (
       select 1 from public.cardholder_contact c
        where c.cardholder_id = 'ea9c0d56-da3a-4a8e-9e44-42806d46d11e'
          and lower(btrim(c.email)) = lower(r.em));
  end loop;
end $$;

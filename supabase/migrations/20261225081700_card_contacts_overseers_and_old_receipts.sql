-- Card receipt clean-up (owner decisions 2026-12-23). Data only.
--
-- 1. Four cards move from the shared office mailbox to the overseers who use
--    them. Names and emails are read from existing rows by id (staff rows, or
--    the person's contact row on another card); nothing personal is typed here.
--      card 4885 -> one overseer
--      card 8142 -> one overseer
--      card 8086 -> one overseer
--      card 9662 -> two overseers (both get each email)
--    A new contact is added only when the card has no contact with that email.
--    The office contact on that card is switched off (active = false, never
--    deleted) only after every new contact for that card is in place; if any
--    is missing, the office contact stays on so no email goes nowhere.
--
-- 2. Receipt requests still open from before 2026-12-22 are closed as
--    'cancelled' (the office no longer chases old receipts). The four ids are
--    listed so this can be undone. Bank rows, coding and any receipt already
--    uploaded are untouched. A cancelled request cannot be submitted
--    (receipt_submission_submit only accepts pending / submitted / rejected),
--    and the matcher never opens a second request for a charge that already
--    has one, so the backfill cannot bring them back.
do $$
declare
  v_card uuid;
  v_office uuid;
  v_src record;
  v_ok boolean;
  v_n int;
  plan jsonb := jsonb_build_array(
    jsonb_build_object('card','097df434-5cdf-4e9b-919c-9db199f8a704','office','c9339000-2001-4d3c-8871-3217bdcb5510',
      'staff', jsonb_build_array('a9642f3c-7a9c-49a6-add8-3922296912b7'), 'contacts', jsonb_build_array()),
    jsonb_build_object('card','3d7f4c7d-57f4-4d53-9f51-b3f70e7bd7e3','office','c4523b4e-6625-430b-8149-4a5d158649e5',
      'staff', jsonb_build_array('482e8009-9d8e-4ccf-bf34-5e3103b2359d'), 'contacts', jsonb_build_array()),
    jsonb_build_object('card','253fd2b2-04ce-48c9-9eb2-43fa17d57926','office','9c82d185-bc3c-4de9-8a92-89a6ccc73029',
      'staff', jsonb_build_array('0482fc73-d219-4f2e-b7b2-02219ca3eecf'), 'contacts', jsonb_build_array()),
    jsonb_build_object('card','e7302073-8a4a-42f3-b23b-e733e37bb69b','office','757ff69b-b948-4c25-bcba-f9ebfe7e2cbe',
      'staff', jsonb_build_array('a9642f3c-7a9c-49a6-add8-3922296912b7'),
      'contacts', jsonb_build_array('b091d4b3-aa95-4ac6-835f-23620c3827e6'))
  );
  p jsonb;
  x text;
begin
  for p in select * from jsonb_array_elements(plan) loop
    v_card := (p->>'card')::uuid;
    v_office := (p->>'office')::uuid;
    if not exists (select 1 from public.card_holder where id = v_card) then
      raise warning 'card_contacts_overseers: card % missing; skipped', v_card;
      continue;
    end if;
    v_ok := true;
    for v_src in
      select s.first_name || ' ' || s.last_name as nm, btrim(s.contact_email) as em
        from public.staff s
       where s.id in (select (jsonb_array_elements_text(p->'staff'))::uuid)
      union all
      select c.name, btrim(c.email)
        from public.cardholder_contact c
       where c.id in (select (jsonb_array_elements_text(p->'contacts'))::uuid)
    loop
      if v_src.em is null or v_src.em = '' then
        v_ok := false;
        raise warning 'card_contacts_overseers: a source row has no email (card %)', v_card;
        continue;
      end if;
      insert into public.cardholder_contact (cardholder_id, name, email, notification_email, active)
      select v_card, v_src.nm, v_src.em, true, true
       where not exists (select 1 from public.cardholder_contact c
                          where c.cardholder_id = v_card and lower(btrim(c.email)) = lower(v_src.em));
      update public.cardholder_contact set active = true, notification_email = true, updated_at = now()
       where cardholder_id = v_card and lower(btrim(email)) = lower(v_src.em) and (not active or not notification_email);
    end loop;
    -- every planned source must have produced an active contact on this card
    select count(*) into v_n
      from (select (jsonb_array_elements_text(p->'staff'))::uuid id) s0
      join public.staff s on s.id = s0.id
     where exists (select 1 from public.cardholder_contact c where c.cardholder_id = v_card and c.active
                    and lower(btrim(c.email)) = lower(btrim(s.contact_email)));
    if v_n <> jsonb_array_length(p->'staff') then v_ok := false; end if;
    select count(*) into v_n
      from (select (jsonb_array_elements_text(p->'contacts'))::uuid id) c0
      join public.cardholder_contact src on src.id = c0.id
     where exists (select 1 from public.cardholder_contact c where c.cardholder_id = v_card and c.active
                    and lower(btrim(c.email)) = lower(btrim(src.email)));
    if v_n <> jsonb_array_length(p->'contacts') then v_ok := false; end if;
    if v_ok then
      update public.cardholder_contact set active = false, updated_at = now()
       where id = v_office and cardholder_id = v_card and active;
    else
      raise warning 'card_contacts_overseers: card % kept its office contact (a new contact is missing)', v_card;
    end if;
  end loop;

  update public.receipt_pending
     set status = 'cancelled', updated_at = now()
   where status = 'pending'
     and created_at < timestamptz '2026-12-22 00:00 America/Los_Angeles'
     and id in ('d279da7e-11ce-4f11-ac35-52889fc9014f', '941f639e-3c94-4f55-8d76-49f747d158c6',
                '514fa87f-3bbe-4be4-be12-07c8e439e5e1', '25563105-f570-40db-90e0-8be96a88b64e');
  get diagnostics v_n = row_count;
  raise notice 'card_contacts_overseers: % old receipt requests cancelled', v_n;
end $$;

-- Owner decision 2026-12-29: receipts for card 1977 (Abundant Peace, #31) go to
-- Jackee, who already holds 4885. Her contact is copied from the active 4885
-- contact (by id, so no address here); the office contact on 1977 is switched
-- off (kept, not deleted).
do $$
declare n int;
begin
  insert into public.cardholder_contact
        (cardholder_id, name, email, phone, notification_email, notification_sms, active)
  select '351e8922-cab2-4a95-99da-3b78ba684c68'::uuid, c.name, c.email, c.phone, true, false, true
    from public.cardholder_contact c
   where c.id = 'ecb30829-4060-49bc-a3a1-82aad5f14f8c' and c.active
     and not exists (select 1 from public.cardholder_contact x
                      where x.cardholder_id = '351e8922-cab2-4a95-99da-3b78ba684c68'
                        and lower(x.email) = lower(c.email));
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'expected 1 new contact, inserted %', n; end if;

  update public.cardholder_contact set active = false, updated_at = now()
   where id = 'd1433166-ad53-402c-a92d-c4cdb4dcae37'
     and cardholder_id = '351e8922-cab2-4a95-99da-3b78ba684c68';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'expected 1 office contact, updated %', n; end if;
end $$;

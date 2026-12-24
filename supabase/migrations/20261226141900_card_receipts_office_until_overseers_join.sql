-- Card receipt emails: back to the office until two overseers join the CRM
-- (owner decision 2026-12-24). Data only.
--
-- Two overseers hold cards but will not start using the CRM until late
-- January 2027, and the receipt link needs a CRM login. Until then:
--   * the office contact on cards 253fd2b2 and 3d7f4c7d is switched back ON
--     (it was switched off by 20261225081700);
--   * the three overseer contacts below are switched OFF (active = false,
--     never deleted), so no receipt email goes to someone who cannot sign in.
--     Card ea9c0d56 keeps its other overseer, who is already in the CRM.
-- To undo when they join: flip the same five rows back (office off, overseers on).
-- Each update touches exactly the id listed; a missing row aborts the whole file.
do $$
declare v_n int;
begin
  update public.cardholder_contact set active = true, notification_email = true, updated_at = now()
   where id in ('9c82d185-bc3c-4de9-8a92-89a6ccc73029', 'c4523b4e-6625-430b-8149-4a5d158649e5');
  get diagnostics v_n = row_count;
  if v_n <> 2 then raise exception 'expected 2 office contacts, found %', v_n; end if;

  update public.cardholder_contact set active = false, updated_at = now()
   where id in ('32d646ff-94ba-4d02-a390-f4c4388c28d2', '7b010e81-1b1e-4deb-a49a-b3606d809ccd',
                'cf2e27e4-31a5-4a40-a9df-43e8cd90e6ab');
  get diagnostics v_n = row_count;
  if v_n <> 3 then raise exception 'expected 3 overseer contacts, found %', v_n; end if;

  -- every card still has at least one active emailed contact
  if exists (
    select 1 from (values ('253fd2b2-04ce-48c9-9eb2-43fa17d57926'::uuid), ('3d7f4c7d-57f4-4d53-9f51-b3f70e7bd7e3'),
                          ('ea9c0d56-da3a-4a8e-9e44-42806d46d11e')) c(id)
    where not exists (select 1 from public.cardholder_contact cc
                      where cc.cardholder_id = c.id and cc.active and cc.notification_email and cc.email is not null)
  ) then raise exception 'a card would be left with no one to email'; end if;
end $$;

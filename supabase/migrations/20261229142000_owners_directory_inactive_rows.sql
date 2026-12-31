-- Owners directory (formerly Administrative Personnel), owner decision 2026-12-29: only the two owners stay active.
-- The Operations executive row and the accounting / resident services coordinator row are set inactive, not deleted
-- (they hold encrypted tax and bank details). Idempotent. Nothing else on the rows is changed.
update public.admin_personnel
   set is_active = false
 where id in ('1d9b57ad-2c2c-4605-a90b-50c411d4db2d', '98a180a8-c713-41a0-9f76-87d6c84fe2c0')
   and is_active = true;

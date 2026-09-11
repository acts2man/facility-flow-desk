-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
update billing_flag
set is_derived = false, derived_rule_key = null,
    description = 'This account has a recorded payment arrangement. It is held out of the collections queue while the arrangement is kept, and no late fee applies. It returns to the queue only when a period is missed. Applied and removed automatically with the arrangement.'
where name = 'Payment Plan';

-- source must be 'manual' or 'derived'. 'derived' is right: it is computed from
-- the arrangement, not typed by a person, and using it means the UI's own
-- "remove flag" affordance will not offer to delete something the trigger will
-- put straight back.
create or replace function sync_payment_plan_billing_flag()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_flag record; v_resident uuid; v_still_active boolean;
begin
  select * into v_flag from billing_flag where name = 'Payment Plan' limit 1;
  if not found then return coalesce(new, old); end if;
  v_resident := coalesce(new.resident_id, old.resident_id);
  if v_resident is null then return coalesce(new, old); end if;

  select exists (select 1 from collection_payment_plan
                  where resident_id = v_resident and status = 'active') into v_still_active;

  if v_still_active then
    insert into resident_billing_flag
      (resident_id, billing_flag_id, billing_flag_name, group_key, source, note, created_by)
    select v_resident, v_flag.id, v_flag.name, v_flag.group_key, 'derived',
           'Active payment arrangement on file.', 'system'
    where not exists (select 1 from resident_billing_flag
                       where resident_id = v_resident and billing_flag_id = v_flag.id);
  else
    delete from resident_billing_flag
     where resident_id = v_resident and billing_flag_id = v_flag.id and source = 'derived';
  end if;

  return coalesce(new, old);
end $$;

drop trigger if exists trg_payment_plan_flag on collection_payment_plan;
create trigger trg_payment_plan_flag
  after insert or update or delete on collection_payment_plan
  for each row execute function sync_payment_plan_billing_flag();

insert into resident_billing_flag
  (resident_id, billing_flag_id, billing_flag_name, group_key, source, note, created_by)
select distinct pl.resident_id, bf.id, bf.name, bf.group_key, 'derived',
       'Active payment arrangement on file.', 'system'
from collection_payment_plan pl
cross join (select * from billing_flag where name='Payment Plan' limit 1) bf
where pl.status='active' and pl.resident_id is not null
  and not exists (select 1 from resident_billing_flag rbf
                   where rbf.resident_id = pl.resident_id and rbf.billing_flag_id = bf.id);

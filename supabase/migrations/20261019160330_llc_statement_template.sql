-- 1099 Payout Statements: one statement template per paying company.
--
-- Every company's payout statements must look and read differently, so each
-- llc row owns exactly one template from the registry in
-- src/lib/payoutStatementTemplates.js (STATEMENT_TEMPLATE_IDS).
--
--   * llc.statement_template_id   nullable text, UNIQUE (no two companies share
--                                 one), CHECKed against the registry list.
--   * public.payout_statement_template_ids()
--                                 the registry ids, in assignment order. The
--                                 ONLY SQL copy of the list;
--                                 payoutStatementTemplates.test.js fails if it
--                                 and STATEMENT_TEMPLATE_IDS drift. To add
--                                 templates, replace this function in a new
--                                 migration and add them to the registry.
--   * backfill                    every existing llc (active and inactive, by
--                                 llc_id) gets a different template.
--   * llc_assign_statement_template (BEFORE INSERT)
--                                 a new llc gets the first unused template.
--                                 None left = stays NULL, and the statements
--                                 screen refuses to generate for it ("Assign a
--                                 statement template to this company first.").
--
-- Display only: nothing here touches contractor_payment or any money table.
-- Known gap (unchanged): llc's RLS policy is authenticated_all, so any
-- signed-in login can change this column, as with every other llc column.

alter table public.llc add column if not exists statement_template_id text;

create or replace function public.payout_statement_template_ids()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array[
    'pst-01','pst-02','pst-03','pst-04','pst-05','pst-06',
    'pst-07','pst-08','pst-09','pst-10','pst-11','pst-12',
    'pst-13','pst-14','pst-15','pst-16','pst-17','pst-18',
    'pst-19','pst-20','pst-21','pst-22','pst-23','pst-24'
  ]::text[];
$$;

alter table public.llc
  add constraint llc_statement_template_id_key unique (statement_template_id);

alter table public.llc
  add constraint llc_statement_template_id_check
  check (statement_template_id is null
         or statement_template_id = any (public.payout_statement_template_ids()));

-- Backfill: one different template per existing company, in llc_id order.
with ids as (
  select t.id, t.ord
  from unnest(public.payout_statement_template_ids()) with ordinality as t(id, ord)
),
todo as (
  select l.id as llc_row_id, row_number() over (order by l.llc_id, l.id) as ord
  from public.llc l
  where l.statement_template_id is null
)
update public.llc l
set statement_template_id = ids.id
from todo
join ids on ids.ord = todo.ord
where l.id = todo.llc_row_id
  and not exists (
    select 1 from public.llc used where used.statement_template_id = ids.id
  );

create or replace function public.llc_assign_statement_template()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.statement_template_id is null then
    -- Serialise concurrent company creation so two inserts can't pick the
    -- same template and trip the UNIQUE constraint.
    perform pg_advisory_xact_lock(hashtext('llc_statement_template'));
    select t.id into new.statement_template_id
    from unnest(public.payout_statement_template_ids()) with ordinality as t(id, ord)
    where not exists (
      select 1 from public.llc l where l.statement_template_id = t.id
    )
    order by t.ord
    limit 1;
  end if;
  return new;
end;
$$;

drop trigger if exists llc_assign_statement_template on public.llc;
create trigger llc_assign_statement_template
  before insert on public.llc
  for each row execute function public.llc_assign_statement_template();

notify pgrst, 'reload schema';

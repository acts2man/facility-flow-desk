-- Give named logins the three side payout pages (Transportation, Placement, Maintenance Payouts) without the rest of
-- Payroll. Owner request 2026-12-30: the accountant (Desiree Morales) gets these three pages only, nothing else on
-- the Payroll tab yet.
--
-- * public.payout_page_grant: one row per login per page. RLS on, no policy, no client grant: it changes ONLY by a
--   migration (same pattern as weekly_insurance_spot_checkers). Never move it to app_config.
-- * public.can_use_payout_page(page) = can_run_payout() (the payroll tier, unchanged) OR an ACTIVE login holding a
--   grant row for that page. Reads the real auth.uid().
-- * public.my_payout_pages() tells the screen which of the three pages the caller was granted (screen only; every
--   database function checks for itself).
-- * The functions behind the three pages swap their one `public.can_run_payout()` test for
--   `public.can_use_payout_page('<page>')`. Each body is otherwise the live body, read at migration time; the block
--   refuses to run if a function does not contain exactly one such test, so a later change cannot be widened by
--   accident. Not widened: placement_payout_backfill, placement_report_summary, and every other payroll function.
--   The read-only transportation helpers already allowed has_finance_access() and are untouched.

set local lock_timeout = '3s';

create table if not exists public.payout_page_grant (
  user_id    uuid not null references public.user_profile(id) on delete cascade,
  page       text not null check (page in ('transportation', 'placement', 'maintenance')),
  granted_at timestamptz not null default now(),
  note       text,
  primary key (user_id, page)
);
alter table public.payout_page_grant enable row level security;
revoke all on table public.payout_page_grant from public, anon, authenticated;

insert into public.payout_page_grant (user_id, page, note)
select up.id, pg.page, 'Owner request 2026-12-30: side payout pages only'
  from public.user_profile up
 cross join (values ('transportation'), ('placement'), ('maintenance')) as pg(page)
 where up.id = '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0'
on conflict (user_id, page) do nothing;

create or replace function public.can_use_payout_page(p_page text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.can_run_payout(), false)
      or exists (
        select 1
          from public.payout_page_grant g
          join public.user_profile up on up.id = g.user_id
         where g.user_id = auth.uid()
           and g.page = p_page
           and up.is_active is true
      );
$$;
revoke all on function public.can_use_payout_page(text) from public, anon;
grant execute on function public.can_use_payout_page(text) to authenticated, service_role;

create or replace function public.my_payout_pages()
returns text[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(g.page order by g.page), '{}'::text[])
    from public.payout_page_grant g
    join public.user_profile up on up.id = g.user_id
   where g.user_id = auth.uid()
     and up.is_active is true;
$$;
revoke all on function public.my_payout_pages() from public, anon;
grant execute on function public.my_payout_pages() to authenticated, service_role;

do $do$
declare
  r record;
  v_def text;
  v_new text;
  v_n int;
  v_done int := 0;
begin
  for r in
    select p.oid, p.proname, t.page
      from (values
        ('record_transport_payout', 'transportation'),
        ('correct_transport_payout', 'transportation'),
        ('placement_company_item_set_state', 'placement'),
        ('placement_company_payment_method_remove', 'placement'),
        ('placement_company_payment_method_save', 'placement'),
        ('placement_company_payment_methods', 'placement'),
        ('placement_company_terms_save', 'placement'),
        ('placement_company_vendor_create', 'placement'),
        ('placement_company_vendor_set', 'placement'),
        ('placement_fee_mark_paid', 'placement'),
        ('placement_fee_reprice', 'placement'),
        ('placement_fee_unmark_paid', 'placement'),
        ('placement_payout_confirm_cancelled', 'placement'),
        ('placement_payout_overview', 'placement'),
        ('placement_payout_pay_options', 'placement'),
        ('placement_payout_recheck', 'placement'),
        ('placement_payout_restore', 'placement'),
        ('placement_vendor_search', 'placement'),
        ('record_placement_payout', 'placement'),
        ('maintenance_payout_can_use', 'maintenance')
      ) as t(proname, page)
      join pg_proc p on p.proname = t.proname
      join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
  loop
    v_def := pg_get_functiondef(r.oid);
    select count(*) into v_n from regexp_matches(v_def, 'public\.can_run_payout\(\)', 'g');
    if v_n <> 1 then
      raise exception 'payout_page_grants: % has % payout tests, expected exactly 1', r.proname, v_n;
    end if;
    v_new := replace(v_def, 'public.can_run_payout()', format('public.can_use_payout_page(%L)', r.page));
    execute v_new;
    if pg_get_functiondef(r.oid) ~ 'can_run_payout\(' then
      raise exception 'payout_page_grants: % still tests can_run_payout', r.proname;
    end if;
    v_done := v_done + 1;
  end loop;
  if v_done <> 20 then
    raise exception 'payout_page_grants: rewrote % functions, expected 20', v_done;
  end if;
end
$do$;

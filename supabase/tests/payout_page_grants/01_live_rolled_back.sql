begin;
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

do $t$
declare
  d uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';
  o uuid;
  nina uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  out text := '';
  ok boolean;
  procedure_res text;
begin
  select up.id into o from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and fa.assigned_role = 'placement_agent' and up.id <> d limit 1;

  -- Desiree
  perform set_config('request.jwt.claims', json_build_object('sub', d, 'role','authenticated')::text, true);
  set local role authenticated;
  out := out || ' D.transport=' || public.can_use_payout_page('transportation')
             || ' D.placement=' || public.can_use_payout_page('placement')
             || ' D.maint=' || public.maintenance_payout_can_use()
             || ' D.pages=' || public.my_payout_pages()::text
             || ' D.run_payout=' || coalesce(public.can_run_payout(), false);
  begin perform public.placement_payout_overview(); out := out || ' D.overview=ok';
  exception when others then out := out || ' D.overview=ERR:' || sqlerrm; end;
  begin perform public.maintenance_payout_queue(60); out := out || ' D.mqueue=ok';
  exception when others then out := out || ' D.mqueue=ERR:' || sqlerrm; end;
  begin perform public.transport_payout_history(5); out := out || ' D.thist=ok';
  exception when others then out := out || ' D.thist=ERR:' || sqlerrm; end;
  begin perform public.placement_payout_backfill(array[]::uuid[], true); out := out || ' D.backfill=ALLOWED(bad)';
  exception when others then out := out || ' D.backfill=refused'; end;
  reset role;

  -- placement agent (no grant)
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role','authenticated')::text, true);
  set local role authenticated;
  out := out || ' O.transport=' || public.can_use_payout_page('transportation') || ' O.maint=' || public.maintenance_payout_can_use() || ' O.pages=' || public.my_payout_pages()::text;
  begin perform public.placement_payout_overview(); out := out || ' O.overview=ALLOWED(bad)';
  exception when others then out := out || ' O.overview=refused'; end;
  reset role;

  -- executive director (payroll tier)
  perform set_config('request.jwt.claims', json_build_object('sub', nina, 'role','authenticated')::text, true);
  set local role authenticated;
  out := out || ' N.transport=' || public.can_use_payout_page('transportation') || ' N.maint=' || public.maintenance_payout_can_use();
  begin perform public.placement_payout_overview(); out := out || ' N.overview=ok';
  exception when others then out := out || ' N.overview=ERR:' || sqlerrm; end;
  reset role;

  -- anon
  begin set local role anon; perform public.can_use_payout_page('placement'); out := out || ' anon=ALLOWED(bad)';
  exception when others then out := out || ' anon=refused'; end;
  reset role;

  raise exception 'RESULT:%', out;
end
$t$;
rollback;

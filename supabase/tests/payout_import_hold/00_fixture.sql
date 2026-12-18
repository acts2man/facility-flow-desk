-- Minimal throwaway model of the tables the check reads. Not live data.
do $r$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $r$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.can_run_payout() returns boolean language sql stable as $$ select auth.uid() = '00000000-0000-0000-0000-0000000000a1'::uuid $$;
create table public.llc (llc_id text primary key, name text, dba_name text);
create table public.facility (id uuid primary key, llc_id text);
create table public.staff (id uuid primary key, first_name text, last_name text, pay_rate numeric, payment_method text, payout_llc_override text);
create table public.pay_period (period_start date, period_end date);
create table public.contractor_payment (id uuid primary key default gen_random_uuid(), gross numeric, net_amount numeric, status text);
create table public.timecard (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, work_date date, status text,
  contractor_payment_id uuid, is_time_off boolean, pay_code text, pay_days numeric, updated_at timestamptz default now());
create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  notify_roles text[], context_key text, title text, description text, action_url text, triggered_at timestamptz,
  source_entity_type text, source_entity_id text, llc_id text, escalation_status text, promotable boolean,
  resolved_at timestamptz, resolved_by text, resolved_notes text, updated_at timestamptz);
create unique index system_alert_open_key on public.system_alert (context_key) where resolved_at is null;
create view public.v_unbacked_paid_timecard as
 SELECT t.staff_id, btrim(((COALESCE(s.first_name, '') || ' ') || COALESCE(s.last_name, ''))) AS worker,
    COALESCE(s.payout_llc_override, f.llc_id) AS llc_id, COALESCE(l.dba_name, l.name) AS llc_name,
    COALESCE(p.period_start, t.work_date) AS period_start, COALESCE(p.period_end, t.work_date) AS period_end,
    t.id AS timecard_id, t.work_date, t.facility_id, COALESCE(t.pay_days, 0) AS pay_days, COALESCE(s.pay_rate, 0) AS rate,
    s.payment_method, t.updated_at
   FROM timecard t JOIN facility f ON f.id = t.facility_id JOIN staff s ON s.id = t.staff_id
     JOIN llc l ON l.llc_id = COALESCE(s.payout_llc_override, f.llc_id)
     LEFT JOIN LATERAL (SELECT pp.period_start, pp.period_end FROM pay_period pp
          WHERE t.work_date >= pp.period_start AND t.work_date <= pp.period_end ORDER BY pp.period_start LIMIT 1) p ON true
  WHERE t.status = 'paid' AND t.contractor_payment_id IS NULL AND COALESCE(t.is_time_off, false) = false
    AND COALESCE(t.pay_code, 'regular') = 'regular';
insert into public.llc values ('LLC-0001','Home Co',null);
insert into public.facility values ('00000000-0000-0000-0000-00000000f001','LLC-0001');
insert into public.staff values ('00000000-0000-0000-0000-00000000c001','Ann','A',150,'ach',null),
                                ('00000000-0000-0000-0000-00000000c002','Bob','B',150,'ach',null),
                                ('00000000-0000-0000-0000-00000000c003','Cy','C',150,'ach',null);
insert into public.pay_period values ('2026-06-27','2026-07-10');
-- 3 groups x 2 days each, all paid with no payment (estimate $300 each).
insert into public.timecard (staff_id, facility_id, work_date, status, pay_days)
select s, '00000000-0000-0000-0000-00000000f001', d, 'paid', 1
  from unnest(array['00000000-0000-0000-0000-00000000c001','00000000-0000-0000-0000-00000000c002','00000000-0000-0000-0000-00000000c003']::uuid[]) s,
       unnest(array[date '2026-06-29', date '2026-06-30']) d;
grant usage on schema public, auth to authenticated;

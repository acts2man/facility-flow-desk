-- Live dry run for 20261104162900_default_pay_rate.sql — PART 3 of 3.
-- Runs after 00_before.sql and the migration text, in the same call. ALWAYS
-- ends in RAISE EXCEPTION: everything is rolled back; the report is the error.
do $dry$
declare
  out text := '';
  r record;
  f1 uuid; f2 uuid; f1n text; f2n text;
  tb uuid := gen_random_uuid(); tc uuid := gen_random_uuid(); td uuid := gen_random_uuid();
  d1 date := date '2026-11-02';
  n int;
  v numeric; v2 numeric;
begin
  -- ── (a) Payout Preview before vs after, per worker row ───────────────────
  create temp table _pv_after on commit drop as
    select p.ps, p.pe, v.*
      from (values (date '2026-10-03', date '2026-10-16'),
                   (date '2026-10-17', date '2026-10-30'),
                   (date '2026-10-31', date '2026-11-13')) p(ps, pe)
      cross join lateral public.get_period_payout_preview(p.ps, p.pe) v;

  out := out || E'\nMD5 new fns: ' || (select string_agg(proname || '=' || md5(prosrc), ' ' order by proname) from pg_proc where proname in ('payout_prep_window','get_missing_pay_rates','get_timecard_overlaps'));
  out := out || E'\n(a) PREVIEW ROWS before/after: '
    || (select count(*) from _pv_before) || ' / ' || (select count(*) from _pv_after);
  for r in
    select b.ps, b.pe, b.out_staff_id, b.worker, b.paying_llc, b.supplemental,
           count(*) over () as n
      from _pv_before b
     group by 1,2,3,4,5,6 having count(*) > 1
  loop out := out || E'\n  NOTE duplicate key ' || r.worker; end loop;
  out := out || E'\n(a) per-period totals (rows | days | gross | net | rate_missing rows) before -> after:';
  for r in
    select x.ps, x.pe,
           count(*) filter (where x.k = 'b') rb, count(*) filter (where x.k = 'a') ra,
           sum(x.days) filter (where x.k = 'b') db, sum(x.days) filter (where x.k = 'a') da,
           sum(x.gross) filter (where x.k = 'b') gb, sum(x.gross) filter (where x.k = 'a') ga,
           sum(x.net_payout) filter (where x.k = 'b') nb, sum(x.net_payout) filter (where x.k = 'a') na,
           count(*) filter (where x.k = 'b' and x.rate_missing) mb, count(*) filter (where x.k = 'a' and x.rate_missing) ma
      from (select 'b' k, * from _pv_before union all select 'a', * from _pv_after) x
     group by x.ps, x.pe order by x.ps
  loop
    out := out || format(E'\n  %s..%s  %s->%s | %s->%s | %s->%s | %s->%s | %s->%s',
      r.ps, r.pe, r.rb, r.ra, r.db, r.da, r.gb, r.ga, r.nb, r.na, r.mb, r.ma);
  end loop;
  n := 0;
  out := out || E'\n(a) rows whose days/rate/gross/net/loan/adjustments/rate_missing changed:';
  for r in
    select coalesce(b.ps, a.ps) ps, coalesce(b.worker, a.worker) w, coalesce(b.paying_llc, a.paying_llc) llc,
           b.days bd, a.days ad, b.rate br, a.rate ar, b.gross bg, a.gross ag, b.net_payout bn, a.net_payout an,
           b.rate_missing bm, a.rate_missing am
      from _pv_before b
      full join _pv_after a
        on a.ps = b.ps and a.out_staff_id = b.out_staff_id
       and a.paying_llc is not distinct from b.paying_llc and a.supplemental = b.supplemental
     where b.out_staff_id is null or a.out_staff_id is null
        or (b.days, b.rate, b.gross, b.net_payout, b.loan_deduction, b.adjustments, b.rate_missing)
           is distinct from (a.days, a.rate, a.gross, a.net_payout, a.loan_deduction, a.adjustments, a.rate_missing)
     order by 1, 2
  loop
    n := n + 1;
    out := out || format(E'\n  %s %s [%s] days %s->%s rate %s->%s gross %s->%s net %s->%s missing %s->%s',
      r.ps, r.w, r.llc, r.bd, r.ad, r.br, r.ar, r.bg, r.ag, r.bn, r.an, r.bm, r.am);
  end loop;
  out := out || E'\n  changed rows: ' || n;

  -- ── Rate resolution: OLD helpers vs NEW, every (worker, home) ─────────────
  create temp table _new_rate on commit drop as
    select rh.staff_id, rh.facility_id, rh.pay_rate, th.pay_rate_type
      from public.payout_rate_at_home() rh
      join public.payout_rate_type_at_home() th using (staff_id, facility_id);
  out := out || E'\n\nRESOLVER pairs old/new: ' || (select count(*) from _old_rate) || ' / ' || (select count(*) from _new_rate)
    || E'\n  pairs that HAD a rate and changed rate or basis (daily=blank): '
    || (select count(*) from _old_rate o join _new_rate x using (staff_id, facility_id)
         where o.pay_rate is not null and (o.pay_rate is distinct from x.pay_rate
           or coalesce(o.pay_rate_type,'daily') <> coalesce(x.pay_rate_type,'daily')))
    || E'\n  pairs that had a basis change blank -> daily only: '
    || (select count(*) from _old_rate o join _new_rate x using (staff_id, facility_id)
         where o.pay_rate is not distinct from x.pay_rate and o.pay_rate_type is distinct from x.pay_rate_type)
    || E'\n  pairs with NO rate before that gain one (every home, worked or not): '
    || (select count(*) from _old_rate o join _new_rate x using (staff_id, facility_id)
         where o.pay_rate is null and x.pay_rate is not null);
  out := out || E'\n  ...of those, homes the person has a timecard or board day at, 2026-10-03..2026-11-27:';
  for r in
    select sb.worker, f.name home, x.pay_rate, x.pay_rate_type
      from _old_rate o join _new_rate x using (staff_id, facility_id)
      join _staff_before sb on sb.id = o.staff_id
      join facility f on f.id = o.facility_id
     where o.pay_rate is null and x.pay_rate is not null
       and (exists (select 1 from timecard t where t.staff_id = o.staff_id and t.facility_id = o.facility_id
                     and t.work_date between '2026-10-03' and '2026-11-27')
            or exists (select 1 from schedule_assignment sa where sa.staff_id = o.staff_id and sa.facility_id = o.facility_id
                     and sa.service_date between '2026-10-03' and '2026-11-27'))
     order by 1, 2
  loop out := out || format(E'\n    %s @ %s -> %s/%s', r.worker, r.home, r.pay_rate, r.pay_rate_type); end loop;

  -- ── Every staff row and role row the data step changed ────────────────────
  out := out || E'\n\nSTAFF DEFAULTS CHANGED:';
  for r in select b.worker, b.id, b.pay_rate br, b.pay_rate_type bt, s.pay_rate ar, s.pay_rate_type at
             from _staff_before b join staff s on s.id = b.id
            where (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type) order by 1
  loop out := out || format(E'\n  %s (%s): %s/%s -> %s/%s', r.worker, r.id,
         coalesce(r.br::text,'blank'), coalesce(r.bt,'blank'), r.ar, r.at); end loop;
  select count(*) into n from _sra_before b join staff_role_assignment s on s.id = b.id
   where (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type);
  out := out || E'\nHOME ROWS -> "uses default": ' || n
    || ' (non-caregiver rows changed: ' || (select count(*) from _sra_before b join staff_role_assignment s on s.id = b.id
         where b.staff_role <> 'caregiver' and (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type)) || ')';
  for r in select sb.worker, string_agg(f.name || ' ' || b.pay_rate || '/' || coalesce(b.pay_rate_type,'blank'), '; ' order by f.name) homes, count(*) c
             from _sra_before b join staff_role_assignment s on s.id = b.id
             join _staff_before sb on sb.id = b.staff_id join facility f on f.id = b.facility_id
            where (b.pay_rate, b.pay_rate_type) is distinct from (s.pay_rate, s.pay_rate_type)
            group by sb.worker order by 1
  loop out := out || format(E'\n  %s (%s): %s', r.worker, r.c, r.homes); end loop;
  out := out || E'\nHOME ROWS KEPT AS OVERRIDES (active caregiver, active staff, rate <> default):';
  for r in select sb.worker, f.name home, s.pay_rate, st.pay_rate def
             from staff_role_assignment s join staff st on st.id = s.staff_id and st.status = 'active'
             join _staff_before sb on sb.id = s.staff_id join facility f on f.id = s.facility_id
            where s.status = 'active' and s.staff_role = 'caregiver' and s.pay_rate is not null order by 1, 2
  loop out := out || format(E'\n  %s @ %s: %s (default %s)', r.worker, r.home, r.pay_rate, coalesce(r.def::text,'blank')); end loop;

  -- Named people.
  out := out || E'\n\nHope Brown default: ' || (select coalesce(pay_rate::text,'blank') || '/' || coalesce(pay_rate_type,'blank') from staff where id = '182f6a37-d093-4426-9232-abc7b7eea856')
    || ', home rows with a rate left: ' || (select count(*) from staff_role_assignment where staff_id = '182f6a37-d093-4426-9232-abc7b7eea856' and status = 'active' and pay_rate is not null);
  for r in select f.name, x.pay_rate from _new_rate x join facility f on f.id = x.facility_id
            where x.staff_id = '8afd0654-9209-43ff-bc49-9f058ef9187b' and (f.name like '#2 %' or f.name like '#23 %') order by 1
  loop out := out || format(E'\nAliti Tove @ %s: %s', r.name, coalesce(r.pay_rate::text,'NO RATE')); end loop;

  -- ── (b)(c)(d) fixtures: three test caregivers, two homes in different LLCs
  select id, name into f1, f1n from facility where name like '#2 Love and Serenity II%' limit 1;
  select id, name into f2, f2n from facility where name like '#23 %' and llc_id is distinct from (select llc_id from facility where id = f1) limit 1;
  out := out || format(E'\n\nFIXTURE homes: %s / %s (LLC %s / %s)', f1n, f2n,
    (select llc_id from facility where id = f1), (select llc_id from facility where id = f2));
  insert into staff (id, first_name, last_name, status, role, pay_rate, pay_rate_type) values
    (tb, 'ZZDRYRUN', 'DefaultOnly',  'active', 'caregiver', 175, 'daily'),
    (tc, 'ZZDRYRUN', 'NoRate',       'active', 'caregiver', null, null),
    (td, 'ZZDRYRUN', 'HomeOverride', 'active', 'caregiver', 160, 'daily');
  -- tb: a role row at f1 that uses the default, NO row at f2.
  insert into staff_role_assignment (staff_id, facility_id, staff_role, is_primary, status, pay_rate, pay_rate_type)
    values (tb, f1, 'caregiver', true, 'active', null, null),
           (td, f1, 'caregiver', true, 'active', 200, 'daily');
  -- Slots 8-10 (chk_slot is 1-10; (facility, date, slot) is unique; real shifts on 11/02 use 1-3).
  insert into schedule_assignment (staff_id, facility_id, service_date, slot, shift_start, shift_end, status)
    select x.sid, x.fid, d1, x.slot, (d1 + time '07:00') at time zone 'America/Los_Angeles',
           (d1 + 1 + time '06:59') at time zone 'America/Los_Angeles', 'scheduled'
      from (values (tb, f2, 8::smallint), (tc, f2, 9::smallint), (td, f1, 9::smallint), (td, f2, 10::smallint)) x(sid, fid, slot);

  select pay_rate into v from public.payout_rate_at_home() where staff_id = tb and facility_id = f2;
  out := out || E'\n(b) default 175, no row at ' || f2n || ': helper rate there = ' || coalesce(v::text,'NULL');
  for r in select paying_llc, days, rate, gross, rate_missing from public.get_period_payout_preview('2026-10-31','2026-11-13') where out_staff_id = tb
  loop out := out || format(E'\n    preview row [%s]: days %s rate %s gross %s rate_missing %s', r.paying_llc, r.days, r.rate, r.gross, r.rate_missing); end loop;

  select pay_rate into v from public.payout_rate_at_home() where staff_id = tc and facility_id = f2;
  out := out || E'\n(c) no default, no row: helper rate at ' || f2n || ' = ' || coalesce(v::text,'NULL');
  for r in select paying_llc, days, rate, gross, rate_missing from public.get_period_payout_preview('2026-10-31','2026-11-13') where out_staff_id = tc
  loop out := out || format(E'\n    preview row [%s]: days %s rate %s gross %s rate_missing %s', r.paying_llc, r.days, r.rate, r.gross, r.rate_missing); end loop;
  for r in select * from public.get_missing_pay_rates() where staff_id = tc
  loop out := out || format(E'\n    warning: "%s" (%s day(s), %s..%s)', r.message, r.days, r.first_date, r.last_date); end loop;

  select pay_rate into v from public.payout_rate_at_home() where staff_id = td and facility_id = f1;
  select pay_rate into v2 from public.payout_rate_at_home() where staff_id = td and facility_id = f2;
  out := out || format(E'\n(d) default 160, override 200 at %s: helper %s = %s, %s = %s', f1n, f1n, v, f2n, v2);
  for r in select paying_llc, worked_at, days, rate, gross, rate_missing from public.get_period_payout_preview('2026-10-31','2026-11-13') where out_staff_id = td order by 1
  loop out := out || format(E'\n    preview row [%s] %s: days %s rate %s gross %s rate_missing %s', r.paying_llc, r.worked_at, r.days, r.rate, r.gross, r.rate_missing); end loop;
  -- (d') raise td's default: the override must hold, the other home must follow.
  update staff set pay_rate = 170 where id = td;
  select pay_rate into v from public.payout_rate_at_home() where staff_id = td and facility_id = f1;
  select pay_rate into v2 from public.payout_rate_at_home() where staff_id = td and facility_id = f2;
  out := out || format(E'\n(d'') default raised to 170: %s = %s, %s = %s', f1n, v, f2n, v2);

  -- ── C. No-pay-rate warning, default window ────────────────────────────────
  out := out || E'\n\nC. get_missing_pay_rates() window ' || (select window_start || '..' || window_end from public.payout_prep_window()) || ':';
  for r in select * from public.get_missing_pay_rates() where staff_id not in (tb, tc, td)
  loop out := out || format(E'\n  %s (%s day(s): %s timecard, %s board; %s..%s)', r.message, r.days, r.timecard_days, r.scheduled_days, r.first_date, r.last_date); end loop;

  -- ── E. Overlaps ───────────────────────────────────────────────────────────
  out := out || E'\n\nE. get_timecard_overlaps() default window:';
  for r in select * from public.get_timecard_overlaps()
  loop out := out || format(E'\n  [%s %s / %s %s, %s min] %s', r.timecard_id, r.work_date, r.other_timecard_id, r.other_work_date, r.overlap_minutes, r.message); end loop;
  select count(*) into n from public.get_timecard_overlaps('2026-10-14','2026-10-20')
   where staff_id = '20d8a7d6-fc57-4409-8efc-cca5d5e77404'
     and '5b4683ad-3f3d-4a29-95c0-95dba9e295d7' in (timecard_id, other_timecard_id)
     and 'b1239712-be07-41e8-867f-96766d65b2c3' in (timecard_id, other_timecard_id);
  out := out || E'\nE test: Donnovan 10/17 #4 + #30 pair listed: ' || n;
  select count(*) into n from public.get_timecard_overlaps('2026-10-14','2026-10-20')
   where '594d56d6-dc55-45a8-9ecc-a8b01a610f19' in (timecard_id, other_timecard_id);
  out := out || E'\nE test: pairs involving Donnovan 10/16 #4 card: ' || n;
  select count(*) into n from public.get_timecard_overlaps('2026-10-14','2026-10-20') where staff_id = '20d8a7d6-fc57-4409-8efc-cca5d5e77404';
  out := out || E'\nE test: all Donnovan pairs 10/14..10/20: ' || n;

  -- ── D. Yellow-box lines, 10/17..10/30 and current ─────────────────────────
  out := out || E'\n\nD. unapproved lines:';
  for r in select p.worker, l
             from (select * from _pv_after where ps in ('2026-10-17','2026-10-31')) p,
                  jsonb_array_elements(p.unapproved_lines) l
            order by l->>'group', l->>'date'
  loop out := out || format(E'\n  [%s] %s %s %s %s · %s%s · tc %s', r.l->>'group', r.worker, r.l->>'date', r.l->>'home', r.l->>'status',
         r.l->>'reason', coalesce(' · note: ' || (r.l->>'rejection_note'), ''), r.l->>'timecard_id'); end loop;
  out := out || E'\nunapproved_days total 10/17 period before/after: '
    || (select sum(unapproved_days) from _pv_before where ps = '2026-10-17') || ' / '
    || (select sum(unapproved_days) from _pv_after where ps = '2026-10-17');

  -- ── Non-caregiver rows for the record (not touched) ───────────────────────
  out := out || E'\n\nNON-CAREGIVER active rows (active staff), untouched:';
  for r in select sra.staff_role, count(*) c, count(*) filter (where sra.pay_rate is null) nul,
                  count(*) filter (where sra.pay_rate is not null and sra.pay_rate is distinct from s.pay_rate) diff
             from staff_role_assignment sra join staff s on s.id = sra.staff_id and s.status = 'active'
            where sra.status = 'active' and sra.staff_role <> 'caregiver' group by 1 order by 1
  loop out := out || format(E'\n  %s: %s rows, %s blank, %s differ from the default', r.staff_role, r.c, r.nul, r.diff); end loop;

  raise exception 'DRY RUN (rolled back)%', out;
end $dry$;

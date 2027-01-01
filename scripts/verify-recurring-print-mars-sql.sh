#!/usr/bin/env bash
# "Print MARs" monthly cadence (migration 20270104160500) on a throwaway PostgreSQL cluster with stub work-day helpers.
# As root: runuser -u postgres -- bash scripts/verify-recurring-print-mars-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55444}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$REPO"
run >/dev/null <<'SQL'
create role anon; create role authenticated; create role service_role;
create table public.holidays (d date primary key);
insert into public.holidays values ('2027-05-31');
create table public.recurring_task_template (id uuid primary key default gen_random_uuid(), title text, instructions text, recipient_kind text, recipient_role text, include_backups boolean, mode text, cadence text not null, weekday int, month_day int, anchor_date date, non_work_day_rule text default 'next', create_work_days_before int not null default 0, due_work_days int, due_rule text, priority text, is_paused boolean not null default true, created_by uuid,
  constraint recurring_task_template_cadence_check check (cadence in ('work_day','weekly','every_other_week','monthly_first_work_day','monthly_day')),
  constraint recurring_task_template_cadence_fields_check check (case cadence when 'weekly' then weekday between 1 and 5 when 'monthly_day' then month_day between 1 and 31 else weekday is null and month_day is null and anchor_date is null end));
create function public.is_work_day(d date) returns boolean language sql stable as $$ select extract(isodow from d) < 6 and not exists (select 1 from public.holidays where holidays.d = $1) $$;
create function public.next_work_day_on_or_after(d date) returns date language sql stable as $$ select x::date from generate_series(d, d + 10, '1 day') x where public.is_work_day(x::date) order by x limit 1 $$;
create function public.prev_work_day_on_or_before(d date) returns date language sql stable as $$ select x::date from generate_series(d - 10, d, '1 day') x where public.is_work_day(x::date) order by x desc limit 1 $$;
create function public.add_work_days(d date, n int) returns date language plpgsql stable as $$ declare r date := d; begin while n > 0 loop r := r + 1; if public.is_work_day(r) then n := n - 1; end if; end loop; return r; end $$;
create function public.recurring_task_shift(d date, rule text) returns date language sql stable as $$ select case when rule = 'previous' then public.prev_work_day_on_or_before(d) else public.next_work_day_on_or_after(d) end $$;
create function public.recurring_task_every_other_week_on(a date, s date, r text) returns boolean language sql stable as $$ select false $$;
create function public.recurring_task_occurs_on(c text, w int, m int, d date, r text) returns boolean language sql stable as $$ select false $$;
create function public.recurring_task_platform_owner() returns uuid language sql as $$ select null::uuid $$;
SQL
M=supabase/migrations/20270104160500_recurring_print_mars_task.sql
echo "→ migration (twice)"; run -f $M >/dev/null; run -f $M >/dev/null
n="$(run -A -t -c "select count(*) from public.recurring_task_template where title = 'Print next month''s MARs' and is_paused")"
[ "$n" = "1" ] || { echo "FAILED (template count $n)"; exit 1; }
echo "→ behaviour"
out="$(run -A -t -F ' | ' -f supabase/tests/recurring_print_mars/01_behaviour.sql 2>&1 || true)"; echo "$out"
echo "$out" | grep -q 'FAIL\|ERROR' && { echo FAILED; exit 1; }
echo "$out" | grep -qE '^0 \| [0-9]+$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"
